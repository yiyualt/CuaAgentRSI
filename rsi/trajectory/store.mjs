import { mkdirSync, lstatSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { analyze } from "./analysis.mjs";
import { abnormalStates, schemaVersion } from "./schema.mjs";

function privatePath(home, readOnly) {
  const dir = join(home, "rsi"),
    file = join(dir, "trajectory.sqlite");
  if (!readOnly) mkdirSync(dir, { recursive: true, mode: 0o700 });
  const safe = (s) => s.uid === process.getuid() && !(s.mode & 0o077);
  if (realpathSync(dir) !== dir || !safe(lstatSync(dir))) throw Error("Invalid trace directory");
  for (const suffix of ["", "-journal", "-wal", "-shm"]) {
    const stat = lstatSync(file + suffix, { throwIfNoEntry: false });
    if (stat && (!stat.isFile() || stat.nlink !== 1 || !safe(stat))) throw Error("Invalid trace file");
    if (!stat && !suffix && !readOnly) writeFileSync(file, "", { flag: "wx", mode: 0o600 });
  }
  return file;
}

export function openStore(home, { readOnly = false } = {}) {
  const db = new DatabaseSync(privatePath(home, readOnly), { readOnly, timeout: 250 });
  try {
    const version = db.prepare("PRAGMA user_version").get().user_version;
    if (!readOnly && version === 0 && !db.prepare("SELECT 1 FROM sqlite_master LIMIT 1").get()) {
      db.exec(`BEGIN;
        CREATE TABLE traces (
          id TEXT PRIMARY KEY, session TEXT NOT NULL, turn INTEGER NOT NULL,
          started INTEGER NOT NULL, status TEXT NOT NULL, summary TEXT NOT NULL,
          record TEXT NOT NULL, pending INTEGER NOT NULL, UNIQUE(session,turn)
        ) STRICT;
        CREATE INDEX trace_order ON traces(started DESC,id DESC);
        CREATE INDEX trace_recovery ON traces(pending) WHERE pending=1;
        PRAGMA user_version = ${schemaVersion};
        COMMIT`);
    } else if (version !== schemaVersion) throw Error("Unsupported trajectory format");
    db.prepare("SELECT id,session,turn,started,status,summary,record,pending FROM traces LIMIT 0").all();
  } catch (e) {
    db.close();
    throw e;
  }
  const find = db.prepare("SELECT record FROM traces WHERE session=? AND turn=?");
  const put =
    !readOnly &&
    db.prepare(`INSERT INTO traces VALUES(?,?,?,?,?,?,?,?)
    ON CONFLICT(session,turn) DO UPDATE SET status=excluded.status,summary=excluded.summary,record=excluded.record,pending=excluded.pending`);

  function write(batch) {
    if (!put) throw Error("Read-only store");
    const groups = new Map();
    for (const item of batch) {
      const key = JSON.stringify([item.sessionId, item.turn]);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(item);
    }
    db.exec("BEGIN IMMEDIATE");
    try {
      for (const items of groups.values()) {
        const { sessionId, turn } = items[0];
        const prior = find.get(sessionId, turn);
        const first = items.find((x) => x.fact?.kind === "start" && x.version);
        if (!prior && !first) continue;
        const row = prior
          ? JSON.parse(prior.record)
          : { sessionId, turn, traceId: randomUUID(), version: first.version, facts: [] };
        const facts = new Map(row.facts.map((f) => [f.key, f]));
        for (const { fact, gap, recovered } of items) {
          if (recovered) {
            row.gap = false;
            for (const [key, f] of facts) if (f.kind === "gap") facts.delete(key);
          }
          if (gap) row.gap = true;
          if (fact && (!facts.has(fact.key) || (fact.kind === "timing" && fact.end != null)))
            facts.set(fact.key, fact);
        }
        row.facts = [...facts.values()];
        const { summary } = analyze(row);
        const pending = summary.status === "running" || row.gap || row.facts.some((f) => f.kind === "gap");
        put.run(
          row.traceId,
          sessionId,
          turn,
          summary.startedAt,
          summary.status,
          JSON.stringify(summary),
          JSON.stringify(row),
          Number(pending),
        );
      }
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  }
  function listTraces({ sessionId = null, status = null, cursor = null, limit = 25, allowed = null } = {}) {
    const clauses = [],
      args = [];
    if (allowed !== null) {
      clauses.push("session IN (SELECT value FROM json_each(?))");
      args.push(JSON.stringify(allowed));
    }
    if (sessionId) {
      clauses.push("session=?");
      args.push(sessionId);
    }
    if (status === "abnormal") {
      clauses.push("status IN (SELECT value FROM json_each(?))");
      args.push(JSON.stringify(abnormalStates));
    } else if (status) {
      clauses.push("status=?");
      args.push(status);
    }
    if (cursor) {
      clauses.push("(started,id)<(?,?)");
      args.push(...cursor);
    }
    const where = clauses.length ? " WHERE " + clauses.join(" AND ") : "";
    const rows = db
      .prepare("SELECT summary FROM traces" + where + " ORDER BY started DESC,id DESC LIMIT ?")
      .all(...args, limit + 1)
      .map((r) => JSON.parse(r.summary));
    const next = rows.length > limit ? [rows[limit - 1].startedAt, rows[limit - 1].traceId] : null;
    const sessionIds = db
      .prepare("SELECT session FROM traces GROUP BY session ORDER BY MAX(started) DESC")
      .all()
      .map((r) => r.session)
      .filter((id) => allowed === null || allowed.includes(id));
    return { items: rows.slice(0, limit), next, sessionIds };
  }
  function readTrace(traceId, allowed = null) {
    const value = db.prepare("SELECT session,record FROM traces WHERE id=?").get(traceId);
    if (!value || (allowed !== null && !allowed.includes(value.session))) return null;
    return analyze(JSON.parse(value.record));
  }
  function unfinished() {
    return db.prepare("SELECT session AS sessionId,turn FROM traces WHERE pending=1").all();
  }
  return { write, listTraces, readTrace, unfinished, close: () => db.close() };
}
