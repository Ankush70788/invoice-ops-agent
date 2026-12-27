import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";
import { loadCases, loadErp } from "../src/data.ts";
import { FIELDS } from "../src/eval/graders.ts";
import { runCoder } from "../src/harness/coder.ts";
import { buildFeedback, groupCases } from "../src/harness/feedback.ts";
import { evaluator, improveLoop, promptProblems, type Result, type State } from "../src/harness/loop.ts";
import type { Sandbox } from "../src/harness/sandbox.ts";
import type { Model, Reply } from "../src/llm/model.ts";
import { ScriptedModel } from "../src/llm/scripted.ts";
import { connectErp, type Toolbox } from "../src/mcp/client.ts";

const cases = loadCases(), erp = loadErp(), groups = groupCases(cases);
let tools: Toolbox;
beforeAll(async () => { tools = await connectErp(); });
afterAll(() => tools.close());

const pad = (s: string) => s.padEnd(250, ".");
const BASE = pad("base");
type Behaviour = { wrongField?: (i: number, trial: number) => boolean; falseApprove?: boolean };
/** Fakes both the coding agent and the evaluation, so only the loop's own decisions are tested. */
function setup(prompts: string[], behave: Record<string, Behaviour>, over: Partial<{ attempts: number; patience: number; target: number; maxTokens: number }> = {}, state: State = { attempts: [], tokens: 0 }) {
  const calls: string[] = [], pasts: number[] = [], seenHoldout: string[] = [];
  const run = improveLoop({
    base: BASE, cases, erp, state, save: () => {}, log: () => {}, limits: { attempts: 5, patience: 3, target: 1, maxTokens: 1e9, ...over },
    propose: async (from, _p, past) => {
      pasts.push(past.length);
      seenHoldout.push(...from.map((r) => r.row.case_id).filter((id) => groups.get(id) === "holdout"));
      return { prompt: prompts.shift()!, summary: "s", tokens: 10 };
    },
    evaluate: async (p, cs, trial) => {
      const b = behave[p] ?? {};
      calls.push(`${p.replace(/\.+$/, "")}:${cs.length}:${trial}`);
      return { used: 100, results: cs.map((c): Result => {
        const i = cases.indexOf(c), risky = c.expected.decision !== "AUTO_APPROVE", fa = !!b.falseApprove && risky;
        return { row: {
          case_id: c.id, scenario: c.scenario, trial, fields: Object.fromEntries(FIELDS.map((f) => [f, !(f === "po_number" && b.wrongField?.(i, trial))])),
          decision: fa ? "AUTO_APPROVE" : c.expected.decision, expected: c.expected.decision, decision_ok: !fa, false_approve: fa,
          used_vendor_lookup: true, blocked_calls: 0, steps: 1, tokens_in: 0, tokens_out: 0, ms: 1, reasons: [],
        } };
      }) };
    },
  });
  return { run, state, calls, pasts, seenHoldout };
}
const often = { wrongField: (i: number) => i % 2 === 0 }, rarely = { wrongField: (i: number) => i % 16 === 0 };

test("a better prompt is confirmed on fresh trials, then on holdout, and becomes ready for a person", async () => {
  const good = pad("good");
  const { run, calls, seenHoldout } = setup([good], { [BASE]: often }, {});
  const out = await run;
  expect(out).toMatchObject({ status: "READY_FOR_REVIEW", stop: "target reached", best: { n: 1, prompt: good } });
  expect(calls.slice(-6)).toEqual(["base:36:1", "base:36:2", "good:36:1", "good:36:2", "base:24:0", "good:24:0"]);
  expect(seenHoldout).toEqual([]);
});

test("a false approval stops the test after 12 invoices, and holdout is never used", async () => {
  const bad = pad("bad");
  const { run, state, calls } = setup([bad], { [BASE]: often, [bad]: { falseApprove: true } }, { attempts: 1 });
  expect((await run).status).toBe("NO_IMPROVEMENT");
  expect(state.attempts[0]).toMatchObject({ status: "REJECTED", reason: "false approval in the quick test" });
  expect(calls.filter((c) => c.startsWith("bad"))).toEqual(["bad:12:0"]);
  expect(calls.some((c) => c.includes(":24:"))).toBe(false);
});

test("a lucky prompt that does not repeat its gain is not confirmed and never reaches holdout", async () => {
  const lucky = pad("lucky");
  const { run, calls } = setup([lucky], { [BASE]: often, [lucky]: { wrongField: (i, t) => t > 0 && i % 2 === 0 } });
  expect(await run).toMatchObject({ status: "NOT_CONFIRMED", notes: [expect.any(String), "the gain did not repeat on fresh trials"] });
  expect(calls.some((c) => c.includes(":24:"))).toBe(false);
});

test("the loop stops for patience, attempts and tokens", async () => {
  const names = () => ["a", "b", "c", "d", "e", "f"].map(pad), same = Object.fromEntries([BASE, ...names()].map((p) => [p, often]));
  const patience = setup(names(), same);
  expect((await patience.run).stop).toBe("no improvement in 3 attempts"); expect(patience.pasts).toEqual([0, 1, 2]);
  expect((await setup(names(), same, { attempts: 2 }).run).stop).toBe("attempt limit");
  const tokens = setup(names(), same, { maxTokens: 150 });
  expect((await tokens.run).stop).toBe("token limit"); expect(tokens.state.attempts).toHaveLength(1);
});

test("a restarted loop continues from the saved attempts and best prompt", async () => {
  const good = pad("good"), better = pad("better");
  const state: State = { tokens: 5, attempts: [{ n: 1, prompt: good, summary: "s", status: "NEW_BEST", reason: "r", check: 0.95 }] };
  const { run, pasts } = setup([better], { [BASE]: often, [good]: rarely }, {}, state);
  expect((await run).best).toMatchObject({ n: 2, prompt: better });
  expect(pasts).toEqual([1]);
});

test("free checks reject copied answers, repeats and odd sizes", () => {
  expect(promptProblems(pad("Copy amounts as printed"), [BASE], erp)).toEqual([]);
  for (const leak of ["INV-10063", "use PO-50027", "account 1002-2000274", "Hoshi Print Works", "株式会社ホシ印刷", "ＰＯ－５００２７"]) expect(promptProblems(pad(leak), [BASE], erp)).toHaveLength(1);
  expect(promptProblems(BASE, [BASE], erp)).toHaveLength(1);
  expect(promptProblems("short", [], erp)).toHaveLength(1);
  expect(promptProblems("x".repeat(6001), [], erp)).toHaveLength(1);
});

test("saved results are reused, and an API failure stops the run instead of being scored", async () => {
  const dir = mkdtempSync(join(tmpdir(), "loop-")), some = cases.slice(0, 6), good = new ScriptedModel();
  let calls = 0, systems = new Set<string>();
  const flaky: Model = { name: "m", complete: (s, m, t) => { systems.add(s); if (++calls === 8) throw new Error("Gemini HTTP 429"); return good.complete(s, m, t); } };
  await expect(evaluator({ dir, model: flaky, erp, tools, concurrency: 1 })("candidate", some, 0)).rejects.toThrow(/progress is saved.*429/);
  const before = calls;
  const { results } = await evaluator({ dir, model: flaky, erp, tools, concurrency: 1 })("candidate", some, 0);
  expect(results.map((r) => [r.row.case_id, r.row.decision_ok])).toEqual(some.map((c) => [c.id, true]));
  const fresh = calls - before; calls = 100;
  await evaluator({ dir, model: flaky, erp, tools })("candidate", some, 0);
  expect(calls).toBe(100); // nothing left to pay for
  expect(fresh).toBeLessThan(6 * 3);
  expect([...systems]).toEqual(["candidate"]);
});

test("the coding agent works through the sandbox and sees tool errors", async () => {
  const files: Record<string, string> = {}; const heard: string[] = [];
  const sandbox: Sandbox = {
    write: async (p, t) => { files[p] = t; }, read: async (p) => files[p]!, close: async () => {},
    exec: async (c) => { if (c === "edit") { files["/work/prompt.md"] = "new prompt\n"; return { ok: true, output: "" }; } return { ok: false, output: "no such command" }; },
  };
  const call = (name: string, args: object): Reply => ({ text: "", calls: [{ id: "x", name, args: args as Record<string, unknown> }], tokensIn: 5, tokensOut: 1 });
  const replies = [call("bash", { command: "oops" }), call("bash", { command: "edit" }), call("finish", { summary: "done" })];
  const model: Model = { name: "m", complete: async (_s, m) => { heard.push(JSON.stringify(m.at(-1))); return replies.shift()!; } };
  const rows = cases.filter((c) => c.split === "dev").map((c) => ({ case_id: c.id, scenario: c.scenario, trial: 0, fields: { total: true }, decision: c.expected.decision, expected: c.expected.decision, decision_ok: true, false_approve: false, used_vendor_lookup: true, blocked_calls: 0, steps: 1, tokens_in: 0, tokens_out: 0, ms: 1, reasons: [] }));
  const p = await runCoder({ model, sandbox, prompt: "old prompt", feedback: buildFeedback({ model: "real", split: "dev", rows }, cases) });
  expect(p).toEqual({ prompt: "new prompt", summary: "done", tokens: 18 });
  expect(heard[1]).toContain("no such command");
  expect(files["/work/feedback.json"]).toContain('"check"');
});
