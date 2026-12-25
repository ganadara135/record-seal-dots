/**
 * 테스트 기록 및 MCP 호출 로그 영속화.
 *
 * Node.js 내장 node:sqlite(DatabaseSync)를 사용한다.
 * 네이티브 컴파일이 필요 없어 Windows 개발 환경과 Docker 이미지 모두에서
 * 동일한 빌드 산출물로 동작한다.
 *
 * 주의: 이 저장소는 D0 fixture 전용이다. 인증/소유권 격리는 D1 이후 도입한다.
 */

import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

export interface TestRecord {
  record_id: string;
  label: string;
  created_at: string;
  source: string;
}

export interface McpCallLogEntry {
  ts: string;
  /** 세션 식별자 앞 8자리. 전체 세션 토큰은 저장하지 않는다. */
  session_id: string | null;
  tool_name: string;
  ok: boolean;
  error: string | null;
  record_id: string | null;
  duration_ms: number | null;
}

interface TestRecordRow {
  record_id: string;
  label: string;
  created_at: string;
  source: string;
}

interface McpCallLogRow {
  id: number;
  ts: string;
  session_id: string | null;
  tool_name: string;
  ok: number;
  error: string | null;
  record_id: string | null;
  duration_ms: number | null;
}

export class RecordStore {
  private readonly db: DatabaseSync;

  constructor(dbPath: string) {
    const target = dbPath === ":memory:" ? dbPath : resolve(dbPath);
    if (target !== ":memory:") {
      mkdirSync(dirname(target), { recursive: true });
    }
    this.db = new DatabaseSync(target);
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec("PRAGMA synchronous = NORMAL;");
    this.migrate();
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS test_records (
        record_id  TEXT PRIMARY KEY,
        label      TEXT NOT NULL,
        created_at TEXT NOT NULL,
        source     TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS mcp_call_log (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        ts          TEXT NOT NULL,
        session_id  TEXT,
        tool_name   TEXT NOT NULL,
        ok          INTEGER NOT NULL,
        error       TEXT,
        record_id   TEXT,
        duration_ms INTEGER
      );
      CREATE INDEX IF NOT EXISTS idx_mcp_call_log_ts ON mcp_call_log (ts);
      CREATE INDEX IF NOT EXISTS idx_test_records_created_at ON test_records (created_at);
    `);
  }

  ping(): void {
    this.db.prepare("SELECT 1 AS ok").get();
  }

  createTestRecord(input: {
    record_id: string;
    label: string;
    created_at: string;
    source: string;
  }): TestRecord {
    this.db
      .prepare(
        "INSERT INTO test_records (record_id, label, created_at, source) VALUES (?, ?, ?, ?)"
      )
      .run(input.record_id, input.label, input.created_at, input.source);
    return { ...input };
  }

  getTestRecord(recordId: string): TestRecord | null {
    const row = this.db
      .prepare(
        "SELECT record_id, label, created_at, source FROM test_records WHERE record_id = ?"
      )
      .get(recordId) as TestRecordRow | undefined;
    return row ?? null;
  }

  countTestRecords(): number {
    const row = this.db
      .prepare("SELECT COUNT(*) AS n FROM test_records")
      .get() as { n: number | bigint } | undefined;
    return row === undefined ? 0 : Number(row.n);
  }

  logMcpCall(entry: McpCallLogEntry): void {
    this.db
      .prepare(
        `INSERT INTO mcp_call_log (ts, session_id, tool_name, ok, error, record_id, duration_ms)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        entry.ts,
        entry.session_id,
        entry.tool_name,
        entry.ok ? 1 : 0,
        entry.error,
        entry.record_id,
        entry.duration_ms
      );
  }

  recentMcpCalls(limit = 50): Array<Omit<McpCallLogEntry, "ok"> & { id: number; ok: boolean }> {
    const rows = this.db
      .prepare(
        `SELECT id, ts, session_id, tool_name, ok, error, record_id, duration_ms
         FROM mcp_call_log ORDER BY id DESC LIMIT ?`
      )
      .all(limit) as unknown as McpCallLogRow[];
    return rows.map((row) => ({
      id: row.id,
      ts: row.ts,
      session_id: row.session_id,
      tool_name: row.tool_name,
      ok: row.ok === 1,
      error: row.error,
      record_id: row.record_id,
      duration_ms: row.duration_ms,
    }));
  }

  close(): void {
    this.db.close();
  }
}