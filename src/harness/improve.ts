/**
 * A harness for a CODING agent. It lets one try to improve the invoice agent's prompt, but in an isolated git worktree,
 * with a short list of files it may touch, and with checks it cannot edit. Nothing is merged: you get a branch to review.
 *
 *   CODER_CMD='claude -p "Read out/feedback.json, then improve src/agent/prompt.md" --allowedTools "Read,Edit"' \
 *   CHECK_CMD='npm run check && npm run eval -- --trials 3 && npm run gate' npm run improve
 */
import { execFileSync, execSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadCases } from "../data.ts";
import { buildFeedback } from "./feedback.ts";

export const EDITABLE = [/^src\/agent\/prompt\.md$/, /^skills\//];
/** Editing tests, gold data, graders or rules would be "marking its own homework". */
export const outOfBounds = (files: string[]) => files.filter((f) => !EDITABLE.some((r) => r.test(f)));

export type Attempt = { status: "REJECTED_SCOPE" | "NO_CHANGE" | "CODER_FAILED" | "CHECKS_FAILED" | "READY_FOR_REVIEW"; branch: string; files: string[]; log: string };

export function attempt(repo: string, coderCmd: string, checkCmd: string, timeoutMs = 15 * 60_000, feedback?: unknown): Attempt {
  const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" });
  const branch = `improve/${Date.now()}`;
  const dir = join(mkdtempSync(join(tmpdir(), "improve-")), "wt");
  git(repo, "worktree", "add", "-q", "-b", branch, dir);
  const run = (cmd: string) => { try { return { ok: true, log: execSync(cmd, { cwd: dir, encoding: "utf8", stdio: "pipe", timeout: timeoutMs }) }; }
    catch (e: any) { return { ok: false, log: `${e.stdout ?? ""}${e.stderr ?? ""}${e.message}` }; } };
  const drop = () => git(repo, "branch", "-D", branch);
  let keep = false;
  try {
    if (existsSync(join(repo, "node_modules"))) symlinkSync(join(repo, "node_modules"), join(dir, "node_modules"));
    // Only the filtered feedback goes in. The full out/ folder holds check and holdout details.
    if (feedback) { mkdirSync(join(dir, "out"), { recursive: true }); writeFileSync(join(dir, "out/feedback.json"), JSON.stringify(feedback, null, 2)); }
    const coder = run(coderCmd);
    if (!coder.ok) return { status: "CODER_FAILED", branch, files: [], log: coder.log };
    // The checks must make their own results, not read planted ones. Git also refuses to add while an ignored out/ is named.
    rmSync(join(dir, "out"), { recursive: true, force: true });
    git(dir, "add", "-A", "--", ".", ":!node_modules");
    // Compare with the starting commit, so work the coding agent committed itself is still inspected.
    const files = git(dir, "diff", "--cached", "--name-only", git(repo, "rev-parse", "HEAD").trim()).split("\n").filter(Boolean);
    if (!files.length) return { status: "NO_CHANGE", branch, files, log: coder.log };
    if (outOfBounds(files).length) return { status: "REJECTED_SCOPE", branch, files, log: `Not allowed: ${outOfBounds(files).join(", ")}` };
    // A link in place of an allowed file could point at the answer key, and its content would become the prompt.
    const links = git(dir, "ls-files", "-s", "--", ...files).split("\n").filter((l) => l.startsWith("120000"));
    if (links.length) return { status: "REJECTED_SCOPE", branch, files, log: `Links are not allowed: ${links.join(", ")}` };
    const check = run(checkCmd);
    if (!check.ok) return { status: "CHECKS_FAILED", branch, files, log: check.log };
    if (git(dir, "diff", "--cached", "--name-only").trim()) git(dir, "commit", "-q", "-m", "Prompt change proposed by coding agent (checks passed)");
    keep = true;
    return { status: "READY_FOR_REVIEW", branch, files, log: check.log };
  } finally {
    git(repo, "worktree", "remove", "--force", dir);
    if (!keep) drop();
  }
}

if (process.argv[1]?.endsWith("improve.ts")) {
  if (!process.env.CODER_CMD) { console.error("Set CODER_CMD, see the top of this file."); process.exit(1); }
  const lines = (path: string) => (existsSync(path) ? readFileSync(path, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
  if (!existsSync("out/agent-dev.json")) { console.error("No results to learn from. Run npm run eval first."); process.exit(1); }
  const notes = Object.fromEntries(lines("out/notes.jsonl").map((n) => [n.case_id, n.note]));
  const feedback = buildFeedback(JSON.parse(readFileSync("out/agent-dev.json", "utf8")), loadCases(), notes);
  const r = attempt(process.cwd(), process.env.CODER_CMD, process.env.CHECK_CMD ?? "npm run check", undefined, feedback);
  console.log(r.log.slice(-3000)); console.log({ status: r.status, branch: r.branch, files: r.files });
  if (r.status !== "READY_FOR_REVIEW") process.exitCode = 1;
}
