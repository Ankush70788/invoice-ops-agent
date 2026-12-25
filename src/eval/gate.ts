/** Fails the build when quality drops. npm run gate -- --update accepts the current result as the new bar. */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import type { Summary } from "./graders.ts";

type File = { model: string; split: string; summary: Summary };
export function regressions(now: Summary, base: Summary, slack = 0.02): string[] {
  const bad: string[] = [];
  if (now.false_approve_rate > base.false_approve_rate) bad.push(`false_approve_rate rose: ${base.false_approve_rate} -> ${now.false_approve_rate}`); // zero slack
  for (const k of ["field_accuracy", "decision_accuracy", "straight_through_rate", "all_trials_correct_rate"] as const)
    if (now[k] < base[k] - slack) bad.push(`${k} fell: ${base[k]} -> ${now[k]}`);
  return bad;
}

if (process.argv[1]?.endsWith("gate.ts")) {
  const cur: File = JSON.parse(readFileSync("out/agent-dev.json", "utf8"));
  const path = `eval-bar.${cur.model}.json`; // one bar per model, so models are never compared by accident
  if (process.argv.includes("--update")) {
    writeFileSync(path, JSON.stringify({ model: cur.model, split: cur.split, summary: cur.summary }, null, 2) + "\n");
    console.log("Bar updated:", path);
  } else if (!existsSync(path)) { console.error(`No bar for ${cur.model}. Create it with: npm run gate -- --update`); process.exit(1); }
  else {
    const bad = regressions(cur.summary, (JSON.parse(readFileSync(path, "utf8")) as File).summary);
    if (bad.length) { console.error("GATE FAILED\n" + bad.join("\n")); process.exit(1); }
    console.log("Gate passed for", cur.model);
  }
}
