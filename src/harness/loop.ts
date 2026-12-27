/**
 * npm run improve:loop -- --attempts 5 --patience 3 --target 0.995 --max-tokens 3000000
 *
 * Repeats: the coding agent proposes a prompt, then it is tested in stages, cheapest first. Every invoice result and every
 * attempt is saved under out/improve/, so running the same command again continues after a crash.
 * It never changes src/agent/prompt.md. It writes a report, and a person decides.
 */
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { SYSTEM } from "../agent/prompt.ts";
import { loadCases, loadErp } from "../data.ts";
import { regressions } from "../eval/gate.ts";
import { gradeFields, summarise, type Row } from "../eval/graders.ts";
import { getModel, type Model } from "../llm/model.ts";
import { connectErp, type Toolbox } from "../mcp/client.ts";
import { processDoc } from "../pipeline.ts";
import { Store } from "../store.ts";
import type { Erp, GoldCase } from "../types.ts";
import { runCoder, type Past, type Proposal } from "./coder.ts";
import { buildFeedback, groupCases, type Group } from "./feedback.ts";
import { startSandbox } from "./sandbox.ts";

export type Result = { row: Row; note?: string };
export type Limits = { attempts: number; patience: number; target: number; maxTokens: number };
export type Attempt = { n: number; prompt: string; summary: string; status: "REJECTED" | "NO_GAIN" | "NEW_BEST"; reason: string; check?: number };
export type State = { attempts: Attempt[]; tokens: number };
export type Outcome = { status: "READY_FOR_REVIEW" | "NOT_CONFIRMED" | "NO_IMPROVEMENT"; stop: string; best?: Attempt; notes: string[] };

const hash = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 12);
const pc = (x: number) => `${(x * 100).toFixed(1)}%`;

/** Free checks that run before any model call. */
export function promptProblems(next: string, tried: string[], erp: Erp): string[] {
  const bad: string[] = [];
  if (tried.includes(next)) bad.push("the prompt is the same as one already tested");
  if (next.length < 200) bad.push("the prompt is too short");
  if (next.length > 6000) bad.push("the prompt is longer than 6000 characters");
  const text = next.normalize("NFKC");
  // Copied answers would raise the learn score without making the agent better.
  if (/INV-\d+|PO-\d{3,}|\d{4}-\d{7}/i.test(text) || erp.vendors.some((v) => text.includes(v.name))) bad.push("the prompt contains data copied from the test invoices");
  return bad;
}

export async function improveLoop(d: {
  base: string; cases: GoldCase[]; erp: Erp; limits: Limits; state: State; save(s: State): void; log(m: string): void;
  propose(feedbackFrom: Result[], prompt: string, past: Past[]): Promise<Proposal>;
  /** Must reuse saved results. used counts only the tokens spent by this call. */
  evaluate(prompt: string, cases: GoldCase[], trial: number): Promise<{ results: Result[]; used: number }>;
}): Promise<Outcome> {
  const { state, limits, log } = d;
  const groups = groupCases(d.cases);
  const inGroup = (g: Group) => d.cases.filter((c) => groups.get(c.id) === g);
  const dev = d.cases.filter((c) => c.split === "dev"), check = inGroup("check");
  const smoke = [...new Map(inGroup("learn").map((c) => [c.scenario, c])).values()]; // one learn case per scenario
  const evaluate = async (p: string, cs: GoldCase[], trial = 0) => {
    const { results, used } = await d.evaluate(p, cs, trial);
    state.tokens += used; d.save(state);
    return results;
  };
  const rowsOf = (rs: Result[], g?: Group) => rs.map((r) => r.row).filter((r) => !g || groups.get(r.case_id) === g);
  const sum = (rs: Result[], g?: Group) => summarise(rowsOf(rs, g));

  log("Testing the current prompt on dev");
  const baseResults = await evaluate(d.base, dev);
  const baseCheck = sum(baseResults, "check").field_accuracy;
  log(`Current prompt: check field accuracy ${pc(baseCheck)}`);
  let best = state.attempts.findLast((a) => a.status === "NEW_BEST");
  let stop = "";
  for (;;) {
    const sinceBest = state.attempts.length - (best?.n ?? 0);
    if ((best?.check ?? baseCheck) >= limits.target) stop = "target reached";
    else if (state.attempts.length >= limits.attempts) stop = "attempt limit";
    else if (sinceBest >= limits.patience) stop = `no improvement in ${limits.patience} attempts`;
    else if (state.tokens >= limits.maxTokens) stop = "token limit";
    if (stop) break;

    const n = state.attempts.length + 1, from = best?.prompt ?? d.base;
    log(`Attempt ${n}: the coding agent is working`);
    const p = await d.propose(await evaluate(from, dev), from, state.attempts.map((a) => ({ attempt: a.n, summary: a.summary, outcome: `${a.status}, ${a.reason}` })));
    state.tokens += p.tokens;
    const done = (status: Attempt["status"], reason: string, checkScore?: number) => {
      const a: Attempt = { n, prompt: p.prompt, summary: p.summary, status, reason, check: checkScore };
      state.attempts.push(a); if (status === "NEW_BEST") best = a;
      d.save(state); log(`Attempt ${n}: ${status}, ${reason}`);
    };
    const problems = promptProblems(p.prompt, [d.base, ...state.attempts.map((a) => a.prompt)], d.erp);
    if (problems.length) { done("REJECTED", problems.join("; ")); continue; }

    const early = rowsOf(await evaluate(p.prompt, smoke)), ids = new Set(smoke.map((c) => c.id));
    const right = (rows: Row[]) => rows.filter((r) => r.decision_ok).length;
    const baseRight = right(rowsOf(baseResults).filter((r) => ids.has(r.case_id)));
    if (early.some((r) => r.false_approve)) { done("REJECTED", "false approval in the quick test"); continue; }
    if (right(early) < baseRight - 1) { done("REJECTED", `quick test: ${right(early)} right decisions, was ${baseRight}`); continue; }

    const full = await evaluate(p.prompt, dev);
    const worse = regressions(sum(full), sum(baseResults));
    if (worse.length) { done("REJECTED", worse.join("; ")); continue; }
    const score = sum(full, "check").field_accuracy, before = best?.check ?? baseCheck;
    done(score > before ? "NEW_BEST" : "NO_GAIN", `check field accuracy ${pc(before)} -> ${pc(score)}`, score);
  }
  log(`Stopped: ${stop}`);
  if (!best) return { status: "NO_IMPROVEMENT", stop, notes: [] };

  // The winner was picked on trial 0, which favours lucky prompts. Confirm on fresh trials, old against new.
  log("Confirming the best prompt on fresh trials");
  const fresh = async (p: string) => [...(await evaluate(p, check, 1)), ...(await evaluate(p, check, 2))];
  const [oldC, newC] = [sum(await fresh(d.base)), sum(await fresh(best.prompt))];
  const notes = [`Check, 2 fresh trials: field accuracy ${pc(oldC.field_accuracy)} -> ${pc(newC.field_accuracy)}, false approvals ${pc(oldC.false_approve_rate)} -> ${pc(newC.false_approve_rate)}, straight-through ${pc(oldC.straight_through_rate)} -> ${pc(newC.straight_through_rate)}`];
  const bad = regressions(newC, oldC);
  if (newC.field_accuracy <= oldC.field_accuracy) bad.push("the gain did not repeat on fresh trials");
  if (bad.length) return { status: "NOT_CONFIRMED", stop, best, notes: [...notes, ...bad] };

  log("Final exam on holdout");
  const holdout = inGroup("holdout");
  const [oldH, newH] = [sum(await evaluate(d.base, holdout)), sum(await evaluate(best.prompt, holdout))];
  notes.push(`Holdout: field accuracy ${pc(oldH.field_accuracy)} -> ${pc(newH.field_accuracy)}, decision accuracy ${pc(oldH.decision_accuracy)} -> ${pc(newH.decision_accuracy)}, false approvals ${pc(oldH.false_approve_rate)} -> ${pc(newH.false_approve_rate)}`);
  const failed = regressions(newH, oldH);
  return { status: failed.length ? "NOT_CONFIRMED" : "READY_FOR_REVIEW", stop, best, notes: [...notes, ...failed] };
}

/** Runs invoices with a candidate prompt. Each result is saved at once, so nothing is paid for twice. */
export function evaluator(o: { dir: string; model: Model; erp: Erp; tools: Toolbox; concurrency?: number }) {
  const store = new Store(":memory:");
  return async (prompt: string, cases: GoldCase[], trial: number) => {
    const file = `${o.dir}/results-${hash(prompt)}.jsonl`, key = (id: string, t: number) => `${id}#${t}`;
    const saved = new Map<string, Result>();
    for (const l of existsSync(file) ? readFileSync(file, "utf8").split("\n") : []) {
      try { const r: Result = JSON.parse(l); saved.set(key(r.row.case_id, r.row.trial), r); } catch { /* blank, or cut off by a crash */ }
    }
    let used = 0;
    const jobs = cases.filter((c) => !saved.has(key(c.id, trial)));
    await Promise.all(Array.from({ length: o.concurrency ?? 4 }, async () => {
      for (let c = jobs.shift(); c; c = jobs.shift()) {
        const r = await processDoc({ runId: `${hash(prompt)}-${key(c.id, trial)}`, doc: { id: c.id, text: c.text }, model: o.model, erp: o.erp, store, tools: o.tools, system: prompt });
        const reason = r.verdict.reasons[0] ?? "";
        // A quota or network error says nothing about the prompt, so stop instead of scoring it.
        if (reason.startsWith("AGENT_FAILED:") && !/^AGENT_FAILED:(step|token) limit/.test(reason)) { jobs.length = 0; throw new Error(`Stopped, progress is saved. ${reason}`); }
        const dec = r.verdict.decision, want = c.expected.decision;
        const row: Row = {
          case_id: c.id, scenario: c.scenario, trial, fields: gradeFields(r.agent?.result ?? null, c.expected), decision: dec, expected: want, decision_ok: dec === want,
          false_approve: dec === "AUTO_APPROVE" && want !== "AUTO_APPROVE", used_vendor_lookup: !!r.agent?.toolsUsed.includes("lookup_vendor"), blocked_calls: r.agent?.blocked.length ?? 0,
          steps: r.agent?.steps ?? 0, tokens_in: r.agent?.tokensIn ?? 0, tokens_out: r.agent?.tokensOut ?? 0, ms: r.ms, reasons: r.verdict.reasons,
        };
        const res: Result = { row, note: r.agent?.result?.review_note };
        used += row.tokens_in + row.tokens_out; saved.set(key(c.id, trial), res);
        appendFileSync(file, `\n${JSON.stringify(res)}`); // leading newline: a half-written line cannot damage the next one
      }
    }));
    return { results: cases.map((c) => saved.get(key(c.id, trial))!), used };
  };
}

export const loopDir = (model: string, base: string) => `out/improve/${hash(`${model}\n${base}`)}`;

if (process.argv[1]?.endsWith("loop.ts")) {
  const { values: a } = parseArgs({ options: {
    attempts: { type: "string", default: "5" }, patience: { type: "string", default: "3" }, target: { type: "string", default: "0.995" }, "max-tokens": { type: "string", default: "3000000" },
  } });
  const limits: Limits = { attempts: Number(a.attempts), patience: Number(a.patience), target: Number(a.target), maxTokens: Number(a["max-tokens"]) };
  if (Object.values(limits).some((n) => !(n > 0))) throw new Error("Limits must be positive numbers");
  const model = await getModel();
  if (model.name === "scripted") { console.error("The scripted model ignores the prompt. Set a real MODEL."); process.exit(1); }
  await (await startSandbox()).close(); // fail now, not after a long eval, if Docker is not running
  const cases = loadCases(), erp = loadErp(), tools = await connectErp();
  const dir = loopDir(model.name, SYSTEM), stateFile = `${dir}/state.json`;
  mkdirSync(dir, { recursive: true });
  const state: State = existsSync(stateFile) ? JSON.parse(readFileSync(stateFile, "utf8")) : { attempts: [], tokens: 0 };
  if (state.attempts.length) console.log(`Continuing after attempt ${state.attempts.length}`);
  try {
    const out = await improveLoop({
      base: SYSTEM, cases, erp, limits, state, log: (m) => console.log(new Date().toLocaleTimeString(), m),
      save: (s) => { writeFileSync(`${stateFile}.tmp`, JSON.stringify(s, null, 2)); renameSync(`${stateFile}.tmp`, stateFile); },
      evaluate: evaluator({ dir, model, erp, tools }),
      async propose(from, prompt, past) {
        const notes = Object.fromEntries(from.flatMap((r) => (r.note ? [[r.row.case_id, r.note]] : [])));
        const sandbox = await startSandbox();
        try { return await runCoder({ model, sandbox, prompt, past, feedback: buildFeedback({ model: model.name, split: "dev", rows: from.map((r) => r.row) }, cases, notes) }); }
        finally { await sandbox.close(); }
      },
    });
    if (out.best) writeFileSync(`${dir}/best-prompt.md`, `${out.best.prompt}\n`);
    const report = [
      `# Prompt improvement: ${out.status}`, "", `Model: ${model.name}. Stopped: ${out.stop}. Tokens used: ${state.tokens}.`, "",
      "| Attempt | Result | Why | What changed |", "| --- | --- | --- | --- |",
      ...state.attempts.map((x) => `| ${x.n} | ${x.status} | ${x.reason} | ${x.summary.replace(/\s+/g, " ").replaceAll("|", "\\|")} |`), "",
      ...out.notes.map((n) => `- ${n}`), "",
      ...(out.best ? [`Compare: \`git diff --no-index src/agent/prompt.md ${dir}/best-prompt.md\``, "", "Nothing was changed. To accept it, copy best-prompt.md over src/agent/prompt.md, then run npm run check, npm run eval and npm run gate."] : []),
    ].join("\n");
    writeFileSync(`${dir}/report.md`, `${report}\n`);
    console.log(`\n${report}\n\nSaved in ${dir}`);
  } finally { await tools.close(); }
}
