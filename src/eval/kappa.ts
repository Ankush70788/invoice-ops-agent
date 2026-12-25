import { readFileSync } from "node:fs";

/** Cohen's kappa: agreement between two raters beyond what luck would give. 1 = perfect, 0 = chance. */
export function kappa(a: string[], b: string[]): number {
  const n = a.length, labels = new Set([...a, ...b]);
  const po = a.filter((x, i) => x === b[i]).length / n;
  let pe = 0;
  for (const l of labels) pe += (a.filter((x) => x === l).length / n) * (b.filter((x) => x === l).length / n);
  return pe === 1 ? NaN : (po - pe) / (1 - pe); // undefined when both raters only ever used one label
}

if (process.argv[1]?.endsWith("kappa.ts")) {
  const rows = readFileSync("out/notes.jsonl", "utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((r) => r.human && r.judge);
  if (!rows.length) { console.error('Nothing to compare. Fill "human" in out/notes.jsonl and run npm run judge.'); process.exit(1); }
  console.log({ compared: rows.length, kappa: kappa(rows.map((r) => r.human), rows.map((r) => r.judge)) });
  for (const r of rows.filter((r) => r.human !== r.judge)) console.log("DISAGREE", r.case_id, { human: r.human, judge: r.judge }, r.judge_reasoning);
}
