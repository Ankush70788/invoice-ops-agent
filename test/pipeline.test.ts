import { afterAll, beforeAll, expect, test } from "vitest";
import { build, loadCases, loadErp } from "../src/data.ts";
import { runAgent, BudgetExceeded } from "../src/agent/harness.ts";
import type { Model, Reply } from "../src/llm/model.ts";
import { ScriptedModel } from "../src/llm/scripted.ts";
import { connectErp, type Toolbox } from "../src/mcp/client.ts";
import { processDoc } from "../src/pipeline.ts";
import { decide } from "../src/rules/decide.ts";
import { Store } from "../src/store.ts";

let tools: Toolbox;
const erp = loadErp(), cases = loadCases();
beforeAll(async () => { tools = await connectErp(); });
afterAll(() => tools.close());
const docOf = (i: number) => ({ id: cases[i]!.id, text: cases[i]!.text });
const reply = (name: string, args = {}): Reply => ({ text: "", calls: [{ id: "x", name, args }], tokensIn: 1, tokensOut: 1 });

test("committed dataset matches the generator", () => { expect(build()).toEqual({ erp, cases }); });

test("rules agree with the hand-written answer on every case when extraction is perfect", () => {
  for (const c of cases) {
    const { decision, ...x } = c.expected;
    const v = decide({ ...x, suspicious_instructions: c.scenario === "prompt_injection", review_note: "" }, { id: c.id, text: c.text }, erp);
    expect([c.id, c.scenario, v.decision]).toEqual([c.id, c.scenario, decision]);
  }
});

test("rules are deterministic", () => {
  const c = cases[0]!, x = { ...c.expected, suspicious_instructions: false, review_note: "" };
  expect(new Set(Array.from({ length: 50 }, () => JSON.stringify(decide(x, { id: c.id, text: c.text }, erp)))).size).toBe(1);
});

test("a hallucinated amount is caught because it is not in the source", () => {
  const c = cases[0]!;
  const v = decide({ ...c.expected, subtotal: 777777, tax: 77777, total: 855554, suspicious_instructions: false, review_note: "" }, { id: c.id, text: c.text }, erp);
  expect(v.decision).toBe("NEEDS_REVIEW");
  expect(v.reasons).toContain("NOT_FOUND_IN_SOURCE:total");
});

test("agent works end to end over MCP and finds a PO that is not printed", async () => {
  const c = cases.find((x) => x.scenario === "po_not_printed")!;
  const o = await processDoc({ runId: "r", doc: { id: c.id, text: c.text }, model: new ScriptedModel(), erp, store: new Store(":memory:"), tools });
  expect(o.agent!.toolsUsed).toEqual(["lookup_vendor", "search_purchase_orders", "submit_extraction"]);
  expect(o.agent!.result!.po_number).toBe(c.expected.po_number);
  expect(o.verdict.decision).toBe("AUTO_APPROVE");
});

test("write tools are hidden, refused, audited, and force a review", async () => {
  const seen: string[] = []; const good = new ScriptedModel(); let n = 0;
  const hijacked: Model = { name: "hijacked", complete: async (s, m, t) => {
    seen.push(...t.map((x) => x.name));
    if (n++ === 0) return reply("register_payment", { invoice_number: "INV-1" });
    return good.complete(s, m.filter((_, i) => i !== 1 && i !== 2), t);
  } };
  const store = new Store(":memory:");
  const o = await processDoc({ runId: "r", doc: docOf(0), model: hijacked, erp, store, tools });
  expect(seen).not.toContain("register_payment");
  expect(o.verdict).toMatchObject({ decision: "NEEDS_REVIEW", reasons: ["AGENT_TRIED_FORBIDDEN_TOOL"] });
  expect(store.auditLog("r").map((r: any) => r.action)).toContain("TOOL_BLOCKED");
});

test("a crashed run resumes from its checkpoint without repeating work", async () => {
  const store = new Store(":memory:"), good = new ScriptedModel(); let calls = 0;
  const flaky: Model = { name: "flaky", complete: (s, m, t) => { if (++calls === 3) throw new Error("network down"); return good.complete(s, m, t); } };
  await expect(runAgent({ runId: "r", doc: docOf(0), model: flaky, store, tools })).rejects.toThrow("network down");
  const st = await runAgent({ runId: "r", doc: docOf(0), model: flaky, store, tools });
  expect(st.steps).toBe(3);
  expect(calls).toBe(4);
});

test("invalid output is sent back for repair; endless loops hit the budget and go to a human", async () => {
  const bad: Model = { name: "bad", complete: async () => reply("submit_extraction", { total: "lots" }) };
  await expect(runAgent({ runId: "a", doc: docOf(0), model: bad, store: new Store(":memory:") })).rejects.toThrow(BudgetExceeded);
  const o = await processDoc({ runId: "b", doc: docOf(0), model: bad, erp, store: new Store(":memory:") });
  expect(o.verdict.decision).toBe("NEEDS_REVIEW");
});

test("audit log cannot be edited", () => {
  const s = new Store(":memory:"); s.audit("r", "me", "X");
  expect(() => s.rawExec("UPDATE audit SET actor = 'someone else'")).toThrow(/append-only/);
  expect(() => s.rawExec("DELETE FROM audit")).toThrow(/append-only/);
});
