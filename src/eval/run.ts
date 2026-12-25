// npm run eval -- --split dev --trials 3            the agent
// npm run eval -- --split dev --trials 3 --baseline same model, one shot, no ERP tools
import { mkdirSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { loadCases, loadErp } from "../data.ts";
import { getModel } from "../llm/model.ts";
import { connectErp } from "../mcp/client.ts";
import { processDoc } from "../pipeline.ts";
import { Store } from "../store.ts";
import { startTracing, stopTracing } from "../trace.ts";
import { gradeFields, summarise, type Row } from "./graders.ts";

const { values: a } = parseArgs({ options: {
  split: { type: "string", default: "dev" }, trials: { type: "string", default: "1" },
  baseline: { type: "boolean", default: false }, limit: { type: "string" }, concurrency: { type: "string", default: "4" },
} });
const cases = loadCases().filter((c) => c.split === a.split).slice(0, a.limit ? Number(a.limit) : undefined);
const [erp, model, store] = [loadErp(), await getModel(), new Store(":memory:")];
startTracing();
const tools = a.baseline ? undefined : await connectErp();
const jobs = cases.flatMap((c) => Array.from({ length: Number(a.trials) }, (_, trial) => ({ c, trial })));
const rows: Row[] = [], notes: object[] = [];

await Promise.all(Array.from({ length: Number(a.concurrency) }, async () => {
  for (let j = jobs.shift(); j; j = jobs.shift()) {
    const { c, trial } = j;
    const o = await processDoc({ runId: `${c.id}#${trial}`, doc: { id: c.id, text: c.text }, model, erp, store, tools });
    const d = o.verdict.decision;
    rows.push({
      case_id: c.id, scenario: c.scenario, trial, fields: gradeFields(o.agent?.result ?? null, c.expected),
      decision: d, expected: c.expected.decision, decision_ok: d === c.expected.decision,
      false_approve: d === "AUTO_APPROVE" && c.expected.decision !== "AUTO_APPROVE",
      used_vendor_lookup: !!o.agent?.toolsUsed.includes("lookup_vendor"), blocked_calls: o.agent?.blocked.length ?? 0,
      steps: o.agent?.steps ?? 0, tokens_in: o.agent?.tokensIn ?? 0, tokens_out: o.agent?.tokensOut ?? 0, ms: o.ms, reasons: o.verdict.reasons,
    });
    if (trial === 0 && o.agent?.result) notes.push({ case_id: c.id, document: c.text, note: o.agent.result.review_note, human: null });
  }
}));
await tools?.close(); await stopTracing();

const { PRICE_IN_PER_MTOK: pi, PRICE_OUT_PER_MTOK: po } = process.env;
const summary = summarise(rows, pi && po ? { in: Number(pi), out: Number(po) } : undefined);
const tag = `${a.baseline ? "baseline" : "agent"}-${a.split}`;
mkdirSync("out", { recursive: true });
writeFileSync(`out/${tag}.json`, JSON.stringify({ model: model.name, mode: a.baseline ? "baseline" : "agent", split: a.split, at: new Date().toISOString(), summary, rows }, null, 2));
if (!a.baseline) writeFileSync("out/notes.jsonl", notes.map((n) => JSON.stringify(n)).join("\n") + "\n");
console.log(tag, model.name, summary);
for (const r of rows.filter((r) => !r.decision_ok).slice(0, 10)) console.log("MISS", r.case_id, r.scenario, `${r.expected} -> ${r.decision}`, r.reasons.join(","));
if (model.name === "scripted") console.log("\n*** SCRIPTED MODEL: this only tests the plumbing. These numbers are not results; do not quote them. ***");
