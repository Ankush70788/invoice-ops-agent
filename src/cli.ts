import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { basename } from "node:path";
import { parseArgs } from "node:util";
import { loadCases, loadErp } from "./data.ts";
import { getModel } from "./llm/model.ts";
import { connectErp } from "./mcp/client.ts";
import { processDoc } from "./pipeline.ts";
import { Store } from "./store.ts";
import { startTracing, stopTracing } from "./trace.ts";
import { Extraction, type Doc } from "./types.ts";

const { positionals: [cmd, id], values } = parseArgs({
  allowPositionals: true,
  options: { decision: { type: "string" }, by: { type: "string" }, set: { type: "string", multiple: true } },
});
const store = new Store();

if (cmd === "run" && id) {
  const c = loadCases().find((x) => x.id === id);
  const doc: Doc = c ? { id: c.id, text: c.text } : id.endsWith(".pdf") ? { id: basename(id), pdfPath: id } : { id: basename(id), text: readFileSync(id, "utf8") };
  startTracing();
  const tools = await connectErp();
  const o = await processDoc({ runId: `${doc.id}-${Date.now()}`, doc, model: await getModel(), erp: loadErp(), store, tools });
  await tools.close(); await stopTracing();
  console.log(JSON.stringify({ run: o.runId, ...o.verdict, tools: o.agent?.toolsUsed, extraction: o.agent?.result }, null, 2));
} else if (cmd === "queue") {
  for (const r of store.queue()) console.log(r.run_id, r.verdict?.reasons.join(", "));
} else if (cmd === "review" && id) {
  // npm run review -- <run> --decision approve --by asha --set po_number=PO-50003
  const run = store.getRun(id);
  if (!run || run.status !== "NEEDS_REVIEW") throw new Error("No such run waiting for review");
  if (!values.by || !["approve", "reject"].includes(values.decision ?? "")) throw new Error("Need --by NAME and --decision approve|reject");
  const patch = Object.fromEntries((values.set ?? []).map((s) => {
    const i = s.indexOf("="); const k = s.slice(0, i), v = s.slice(i + 1);
    return [k, ["subtotal", "tax", "total"].includes(k) ? Number(v) : v === "null" ? null : v];
  }));
  const fixed = Extraction.parse({ ...run.extraction, ...patch });
  const status = values.decision === "approve" ? "HUMAN_APPROVED" : "HUMAN_REJECTED";
  store.saveRun({ ...run, status, extraction: fixed });
  store.audit(id, values.by, status, patch);
  // Every correction becomes a candidate eval case, so the same mistake is tested for from now on.
  if (Object.keys(patch).length) {
    mkdirSync("out", { recursive: true });
    appendFileSync("out/corrections.jsonl", JSON.stringify({ run_id: id, doc_id: run.doc_id, before: run.extraction, after: fixed }) + "\n");
  }
  console.log(id, status);
} else if (cmd === "audit" && id) console.table(store.auditLog(id));
else console.log("Usage: run <case-id | file.txt | file.pdf> | queue | review <run> --decision approve|reject --by NAME [--set field=value] | audit <run>");
