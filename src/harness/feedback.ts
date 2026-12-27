/**
 * What the coding agent may learn from an eval. Like school: "learn" is homework with solutions,
 * "check" is a practice test where only the score comes back, and "holdout" is the sealed final exam.
 */
import { summarise, type Row } from "../eval/graders.ts";
import type { GoldCase } from "../types.ts";

export type Group = "learn" | "check" | "holdout";
export type Report = { model: string; split: string; rows: Row[] };

/** Splits each scenario's dev cases in alternating blocks of three, so both groups get every scenario and every layout. */
export function groupCases(cases: GoldCase[]): Map<string, Group> {
  const seen = new Map<string, number>();
  return new Map(cases.map((c) => {
    if (c.split === "holdout") return [c.id, "holdout"];
    const n = seen.get(c.scenario) ?? 0;
    seen.set(c.scenario, n + 1);
    return [c.id, Math.floor(n / 3) % 2 === 0 ? "learn" : "check"];
  }));
}

export function buildFeedback(report: Report, cases: GoldCase[], notes: Record<string, string> = {}) {
  if (report.split !== "dev") throw new Error(`Feedback must come from the dev split, not ${report.split}`);
  if (report.model === "scripted") throw new Error("The scripted model ignores the prompt, so its results teach nothing. Run the eval with a real model.");
  const groups = groupCases(cases), byId = new Map(cases.map((c) => [c.id, c]));
  const rowsOf = (g: Group) => report.rows.filter((r) => groups.get(r.case_id) === g);
  const learn = rowsOf("learn"), check = rowsOf("check");
  if (!learn.length || !check.length || learn.length + check.length !== report.rows.length)
    throw new Error("The report does not match the dataset. Run the full dev eval again.");
  const scores = (rows: Row[]) => {
    const s = summarise(rows);
    return { cases: s.cases, field_accuracy: s.field_accuracy, decision_accuracy: s.decision_accuracy, false_approve_rate: s.false_approve_rate, straight_through_rate: s.straight_through_rate };
  };
  const details = learn.map((r) => {
    const c = byId.get(r.case_id)!;
    const wrong_fields = Object.keys(r.fields).filter((f) => !r.fields[f]);
    return {
      case_id: r.case_id, scenario: r.scenario, trial: r.trial, correct: r.decision_ok && !wrong_fields.length, wrong_fields,
      decision: r.decision, reasons: r.reasons, document: c.text, expected: c.expected,
      ...(r.trial === 0 && notes[r.case_id] ? { agent_note: notes[r.case_id] } : {}),
    };
  });
  return {
    learn: { scores: scores(learn), cases: details.sort((a, b) => +a.correct - +b.correct) }, // mistakes first
    check: { scores: scores(check) }, // scores only: details here would turn the practice test into homework
  };
}
