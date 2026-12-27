import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { regressions } from "../src/eval/gate.ts";
import { wilson } from "../src/eval/graders.ts";
import { kappa } from "../src/eval/kappa.ts";
import { attempt } from "../src/harness/improve.ts";

test("kappa", () => {
  expect(kappa(["p", "f", "p", "f"], ["p", "f", "p", "f"])).toBe(1);
  expect(kappa(["p", "p", "f", "f"], ["p", "f", "p", "f"])).toBe(0);
});
test("wilson interval never claims certainty from a small sample", () => {
  const [lo, hi] = wilson(20, 20);
  expect(lo).toBeCloseTo(0.839, 2); expect(hi).toBeCloseTo(1);
});
test("gate has no tolerance for more false approvals", () => {
  const base: any = { false_approve_rate: 0, field_accuracy: 0.9, decision_accuracy: 0.9, straight_through_rate: 0.8, all_trials_correct_rate: 0.8 };
  expect(regressions({ ...base, decision_accuracy: 0.89 }, base)).toEqual([]);
  expect(regressions({ ...base, false_approve_rate: 0.01 }, base)).toHaveLength(1);
  expect(regressions({ ...base, decision_accuracy: 0.8 }, base)).toHaveLength(1);
});

test("coding-agent harness: scope, checks and isolation", () => {
  const repo = mkdtempSync(join(tmpdir(), "repo-"));
  const git = (...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd: repo, encoding: "utf8" });
  git("init", "-q"); git("config", "user.name", "t"); git("config", "user.email", "t@t");
  mkdirSync(join(repo, "src/agent"), { recursive: true }); writeFileSync(join(repo, "src/agent/prompt.md"), "old\n"); writeFileSync(join(repo, "gold.jsonl"), "gold\n");
  git("add", "-A"); git("commit", "-qm", "init");
  expect(attempt(repo, "echo cheat > gold.jsonl", "true").status).toBe("REJECTED_SCOPE");
  expect(attempt(repo, "echo cheat > gold.jsonl && git commit -qam sneaky", "true").status).toBe("REJECTED_SCOPE");
  expect(attempt(repo, "echo new > src/agent/prompt.md", "false").status).toBe("CHECKS_FAILED");
  expect(attempt(repo, "true", "true").status).toBe("NO_CHANGE");
  const ok = attempt(repo, "echo new > src/agent/prompt.md", "grep -q new src/agent/prompt.md");
  expect(ok.status).toBe("READY_FOR_REVIEW");
  expect(readFileSync(join(repo, "src/agent/prompt.md"), "utf8")).toBe("old\n"); // main copy untouched
  expect(git("branch", "--list", "improve/*").trim().split("\n")).toHaveLength(1);
});
