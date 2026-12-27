/** A locked Docker container for the coding agent's shell: no network, no host files, no secrets. */
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";

export interface Sandbox {
  write(path: string, text: string): Promise<void>;
  /** A missing file reads as empty, so an agent that deletes its work fails that attempt, not the whole run. */
  read(path: string): Promise<string>;
  /** Runs a shell command. A failing command is a normal result, not an exception. */
  exec(command: string): Promise<{ ok: boolean; output: string }>;
  close(): Promise<void>;
}

const MAX_OUTPUT = 12_000;

function docker(args: string[], input?: string, timeout = 60_000): Promise<{ ok: boolean; out: string; err: string; code?: unknown }> {
  return new Promise((resolve) => {
    const p = execFile("docker", args, { encoding: "utf8", timeout, maxBuffer: 1_000_000 }, (e, out, err) => resolve({ ok: !e, out, err: err || (e && typeof e.code !== "number" ? e.message : ""), code: e?.code }));
    p.stdin?.on("error", () => { /* the command may exit before reading its input */ });
    p.stdin?.end(input ?? "");
  });
}

export async function startSandbox(image = "python:3.12-slim"): Promise<Sandbox> {
  const name = `invoice-coder-${randomUUID().slice(0, 8)}`;
  const started = await docker([
    "run", "-d", "--rm", "--init", "--name", name,
    "--network", "none", "--read-only", "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--user", "1000:1000",
    "--memory", "512m", "--cpus", "1", "--pids-limit", "64",
    // Files live in memory only. Nothing from this computer is mounted.
    "--tmpfs", "/work:size=16m,uid=1000,gid=1000,mode=700", "--tmpfs", "/tmp:size=16m,uid=1000,gid=1000,mode=700",
    "--workdir", "/work", "--env", "HOME=/work", image, "sleep", "3600",
  ], undefined, 300_000);
  if (!started.ok) throw new Error(`Could not start the Docker sandbox. Is Docker running? ${started.err.trim()}`);
  const must = async (args: string[], input?: string) => {
    const r = await docker(["exec", "-i", name, ...args], input);
    if (!r.ok) throw new Error(`Sandbox error: ${r.err.trim()}`);
    return r.out;
  };
  return {
    async write(path, text) { await must(["sh", "-c", 'cat > "$1"', "sh", path], text); },
    read: (path) => must(["sh", "-c", 'if [ -f "$1" ]; then head -c 50000 -- "$1"; fi', "sh", path]),
    async exec(command) {
      const r = await docker(["exec", "-i", name, "timeout", "-k", "2", "20", "sh", "-c", command], undefined, 30_000);
      const all = `${r.out}${r.ok ? "" : `${r.err}\n[failed, exit code ${r.code ?? "unknown"}${r.code === 124 ? ": over the 20 second limit" : ""}]`}`;
      return { ok: r.ok, output: all.length > MAX_OUTPUT ? `${all.slice(0, MAX_OUTPUT)}\n[cut: output was ${all.length} characters]` : all };
    },
    async close() { await docker(["rm", "-f", name]); },
  };
}
