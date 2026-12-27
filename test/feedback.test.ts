import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { loadCases } from "../src/data.ts";
import { FIELDS, type Row } from "../src/eval/graders.ts";
import { buildFeedback, groupCases, type Group } from "../src/harness/feedback.ts";
import { attempt } from "../src/harness/improve.ts";

const cases = loadCases(), groups = groupCases(cases), dev = cases.filter((c) => c.split === "dev");
const inGroup = (g: Group) => cases.filter((c) => groups.get(c.id) === g);
const row = (c: (typeof cases)[number], over: Partial<Row> = {}): Row => ({
  case_id: c.id, scenario: c.scenario, trial: 0, fields: Object.fromEntries(FIELDS.map((f) => [f, true])), decision: c.expected.decision, expected: c.expected.decision,
  decision_ok: true, false_approve: false, used_vendor_lookup: true, blocked_calls: 0, steps: 1, tokens_in: 0, tokens_out: 0, ms: 1, reasons: [], ...over,
});
const layout = (t: string) => (t.startsWith("INVOICE") ? "form" : t.startsWith("請求書") ? "japanese" : "email");

test("learn and check are equal in size, scenarios and layouts; holdout is untouched", () => {
  const mix = (g: Group) => inGroup(g).map((c) => `${c.scenario}/${layout(c.text)}`).sort();
  expect(mix("learn")).toHaveLength(36);
  expect(mix("check")).toEqual(mix("learn"));
  expect(inGroup("holdout")).toEqual(cases.filter((c) => c.split === "holdout"));
});

test("feedback has full learn details, but only scores for check and nothing about holdout", () => {
  const miss = inGroup("learn")[5]!;
  const rows = dev.map((c) => row(c, c.id === miss.id ? { fields: { ...row(c).fields, po_number: false } } : {}));
  const f = buildFeedback({ model: "real", split: "dev", rows }, cases, Object.fromEntries(cases.map((c) => [c.id, `note for ${c.id}`])));
  expect(f.learn.cases).toHaveLength(36);
  expect(f.learn.cases[0]).toMatchObject({ case_id: miss.id, correct: false, wrong_fields: ["po_number"], document: miss.text, expected: miss.expected });
  expect(Object.keys(f.check)).toEqual(["scores"]);
  const json = JSON.stringify(f);
  for (const c of [...inGroup("check"), ...inGroup("holdout")]) { expect(json).not.toContain(c.id); expect(json).not.toContain(c.expected.invoice_number); }
});

test("feedback refuses holdout, scripted and partial results", () => {
  const rows = dev.map((c) => row(c));
  expect(() => buildFeedback({ model: "real", split: "holdout", rows }, cases)).toThrow(/dev split/);
  expect(() => buildFeedback({ model: "scripted", split: "dev", rows }, cases)).toThrow(/scripted/);
  expect(() => buildFeedback({ model: "real", split: "dev", rows: rows.slice(0, 3) }, cases)).toThrow(/does not match/);
  expect(() => buildFeedback({ model: "real", split: "dev", rows: [...rows, row(inGroup("holdout")[0]!)] }, cases)).toThrow(/does not match/);
});

test("the coding agent gets the feedback file, not the rest of out/, and cannot plant results for the checks", () => {
  const repo = mkdtempSync(join(tmpdir(), "repo-"));
  const git = (...a: string[]) => execFileSync("git", a, { cwd: repo });
  git("init", "-q"); git("config", "user.name", "t"); git("config", "user.email", "t@t");
  mkdirSync(join(repo, "src/agent"), { recursive: true }); mkdirSync(join(repo, "out"));
  writeFileSync(join(repo, "src/agent/prompt.md"), "old\n"); writeFileSync(join(repo, ".gitignore"), "out/\n"); writeFileSync(join(repo, "out/agent-holdout.json"), "secret");
  git("add", "-A"); git("commit", "-qm", "init");
  const coder = `test "$(ls out)" = feedback.json && grep -q hello out/feedback.json && echo fake > out/agent-dev.json && echo new > src/agent/prompt.md`;
  expect(attempt(repo, coder, "test ! -e out", undefined, { hello: 1 }).status).toBe("READY_FOR_REVIEW");
});
