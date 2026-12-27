import { runAgent, type AgentState, type Budget } from "./agent/harness.ts";
import type { Model } from "./llm/model.ts";
import type { Toolbox } from "./mcp/client.ts";
import { decide, RULES_VERSION } from "./rules/decide.ts";
import type { Store } from "./store.ts";
import { span } from "./trace.ts";
import type { Doc, Erp, Verdict } from "./types.ts";

export type Outcome = { runId: string; agent: AgentState | null; verdict: Verdict; ms: number };

/** document -> agent -> rules -> approve | human queue | reject. Any failure goes to a human, never to payment. */
export function processDoc(o: { runId: string; doc: Doc; model: Model; erp: Erp; store: Store; tools?: Toolbox; budget?: Budget; system?: string }): Promise<Outcome> {
  return span("invoice", { "run.id": o.runId, "doc.id": o.doc.id }, async (s) => {
    const t0 = performance.now();
    o.store.audit(o.runId, "system", "RECEIVED", { doc: o.doc.id, model: o.model.name });
    let agent: AgentState | null = null;
    let verdict: Verdict;
    try {
      agent = await runAgent(o);
      verdict = decide(agent.result!, o.doc, o.erp, agent.blocked.length);
    } catch (e) {
      verdict = { decision: "NEEDS_REVIEW", reasons: [`AGENT_FAILED:${e instanceof Error ? e.message : String(e)}`] };
    }
    s.setAttribute("decision", verdict.decision);
    o.store.saveRun({ run_id: o.runId, doc_id: o.doc.id, status: verdict.decision, extraction: agent?.result ?? null, verdict });
    o.store.audit(o.runId, `rules@${RULES_VERSION}`, verdict.decision, verdict.reasons);
    return { runId: o.runId, agent, verdict, ms: performance.now() - t0 };
  });
}
