/** SQLite: checkpoints (so a crashed run resumes), the review queue, and an append-only audit log. */
import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { Extraction, Verdict } from "./types.ts";

export type RunRow = { run_id: string; doc_id: string; status: string; extraction: Extraction | null; verdict: Verdict | null };

export class Store {
  private db: DatabaseSync;
  constructor(path = "out/state.db") {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS checkpoints (run_id TEXT PRIMARY KEY, state TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS runs (run_id TEXT PRIMARY KEY, doc_id TEXT, status TEXT, extraction TEXT, verdict TEXT);
      CREATE TABLE IF NOT EXISTS audit (seq INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT, run_id TEXT, actor TEXT, action TEXT, detail TEXT);
      CREATE TRIGGER IF NOT EXISTS audit_no_update BEFORE UPDATE ON audit BEGIN SELECT RAISE(ABORT, 'audit log is append-only'); END;
      CREATE TRIGGER IF NOT EXISTS audit_no_delete BEFORE DELETE ON audit BEGIN SELECT RAISE(ABORT, 'audit log is append-only'); END;`);
  }
  saveCheckpoint(runId: string, state: unknown) {
    this.db.prepare("INSERT INTO checkpoints VALUES (?, ?) ON CONFLICT(run_id) DO UPDATE SET state = excluded.state").run(runId, JSON.stringify(state));
  }
  loadCheckpoint<T>(runId: string): T | undefined {
    const r = this.db.prepare("SELECT state FROM checkpoints WHERE run_id = ?").get(runId) as { state: string } | undefined;
    return r ? (JSON.parse(r.state) as T) : undefined;
  }
  saveRun(r: RunRow) {
    this.db.prepare("INSERT OR REPLACE INTO runs VALUES (?, ?, ?, ?, ?)").run(r.run_id, r.doc_id, r.status, JSON.stringify(r.extraction), JSON.stringify(r.verdict));
  }
  private parse = (r: any): RunRow => ({ ...r, extraction: JSON.parse(r.extraction), verdict: JSON.parse(r.verdict) });
  getRun(id: string): RunRow | undefined { const r = this.db.prepare("SELECT * FROM runs WHERE run_id = ?").get(id); return r ? this.parse(r) : undefined; }
  queue(): RunRow[] { return this.db.prepare("SELECT * FROM runs WHERE status = 'NEEDS_REVIEW'").all().map(this.parse); }
  audit(runId: string, actor: string, action: string, detail: unknown = {}) {
    this.db.prepare("INSERT INTO audit (at, run_id, actor, action, detail) VALUES (?, ?, ?, ?, ?)").run(new Date().toISOString(), runId, actor, action, JSON.stringify(detail));
  }
  auditLog(runId: string) { return this.db.prepare("SELECT * FROM audit WHERE run_id = ? ORDER BY seq").all(runId); }
  /** For tests: proves the triggers work. */
  rawExec(sql: string) { this.db.exec(sql); }
}
