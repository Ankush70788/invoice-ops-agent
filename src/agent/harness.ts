/** The harness: everything around the model. Loop, tool permissions, validation, budgets, checkpoints, traces. */
import * as z from "zod";
import type { Model, Msg, ToolSpec } from "../llm/model.ts";
import type { Toolbox } from "../mcp/client.ts";
import { Store } from "../store.ts";
import { span } from "../trace.ts";
import { Extraction, type Doc } from "../types.ts";
import { SYSTEM, userTurn } from "./prompt.ts";

export type Budget = { maxSteps: number; maxTokens: number };
export type AgentState = { messages: Msg[]; steps: number; tokensIn: number; tokensOut: number; toolsUsed: string[]; blocked: string[]; result: Extraction | null };
export class BudgetExceeded extends Error {}

const SUBMIT: ToolSpec = {
  name: "submit_extraction", description: "Submit the final structured result. Call once, when finished.",
  schema: z.toJSONSchema(Extraction) as Record<string, unknown>, readOnly: true,
};

export async function runAgent(opts: {
  runId: string; doc: Doc; model: Model; store: Store; budget?: Budget;
  /** Omit to run the single-shot baseline: same model and prompt, no ERP tools. */
  tools?: Toolbox;
  /** Omit to use prompt.md. The improvement loop passes candidate prompts here. */
  system?: string;
}): Promise<AgentState> {
  const { runId, doc, model, store, tools } = opts;
  const budget = opts.budget ?? { maxSteps: 10, maxTokens: 60_000 };
  // Least privilege: write tools are never shown to the model, and are refused if it asks anyway.
  const allowed = (tools?.specs ?? []).filter((t) => t.readOnly);
  const offered = [...allowed, SUBMIT];

  const st: AgentState = store.loadCheckpoint<AgentState>(runId) ?? {
    messages: [{ role: "user", text: userTurn(doc.text), doc }], steps: 0, tokensIn: 0, tokensOut: 0, toolsUsed: [], blocked: [], result: null,
  };

  while (!st.result) {
    if (st.steps >= budget.maxSteps) throw new BudgetExceeded(`step limit ${budget.maxSteps}`);
    if (st.tokensIn + st.tokensOut >= budget.maxTokens) throw new BudgetExceeded(`token limit ${budget.maxTokens}`);

    const reply = await span("chat", { "gen_ai.operation.name": "chat", "gen_ai.request.model": model.name, "run.id": runId }, async (s) => {
      const r = await model.complete(opts.system ?? SYSTEM, st.messages, offered);
      s.setAttributes({ "gen_ai.usage.input_tokens": r.tokensIn, "gen_ai.usage.output_tokens": r.tokensOut });
      return r;
    });
    st.steps++; st.tokensIn += reply.tokensIn; st.tokensOut += reply.tokensOut;
    st.messages.push({ role: "assistant", text: reply.text, calls: reply.calls });

    if (!reply.calls.length) st.messages.push({ role: "user", text: "Continue. Finish by calling submit_extraction." });
    else {
      const results: { id: string; text: string; isError: boolean }[] = [];
      for (const c of reply.calls) {
        const out = await span("execute_tool", { "gen_ai.operation.name": "execute_tool", "gen_ai.tool.name": c.name, "run.id": runId }, async () => {
          st.toolsUsed.push(c.name);
          if (c.name === SUBMIT.name) {
            const p = Extraction.safeParse(c.args);
            if (!p.success) return { text: `Invalid. Fix and resubmit:\n${z.prettifyError(p.error)}`, isError: true };
            st.result = p.data;
            return { text: "Accepted.", isError: false };
          }
          if (!tools || !allowed.some((t) => t.name === c.name)) {
            st.blocked.push(c.name);
            store.audit(runId, "harness", "TOOL_BLOCKED", { tool: c.name });
            return { text: `Permission denied: ${c.name}`, isError: true };
          }
          try { const text = await tools.call(c.name, c.args); return { text, isError: text.startsWith("ERROR") }; }
          catch (e) { return { text: `Tool failed: ${String(e)}`, isError: true }; }
        });
        results.push({ id: c.id, ...out });
      }
      st.messages.push({ role: "tool", results });
    }
    store.saveCheckpoint(runId, st); // a crash after this line loses nothing
  }
  return st;
}
