/**
 * RecordStore — probe 기록과 MCP 호출 로그의 영속화 (PostgreSQL).
 *
 * D0의 node:sqlite 구현을 pg 기반 async 구현으로 교체한다(S2/D1-3).
 * 운영 스키마(principals/requests 등)의 접근기는 D2에서 추가한다 —
 * 이 저장소는 ADR-001에 따라 probe 데이터만 담당한다.
 */

import type { Pool, PoolClient } from "pg";

export interface TestRecord {
  record_id: string;
  label: string;
  created_at: string;
  source: string;
}

export interface McpCallLogEntry {
  ts: string;
  /** 세션 식별자 앞 8자리. 전체 세션 토큰은 저장하지 않는다(ADR-003 불변식 10). */
  session_id: string | null;
  tool_name: string;
  ok: boolean;
  error: string | null;
  record_id: string | null;
  duration_ms: number | null;
}

export interface McpCallLogRow extends McpCallLogEntry {
  id: number;
}

interface ProbeRecordRow {
  record_id: string;
  label: string;
  created_at: Date;
  source: string;
}

interface CallLogRow {
  id: number | string;
  ts: Date;
  session_id: string | null;
  tool_name: string;
  ok: boolean;
  error: string | null;
  record_id: string | null;
  duration_ms: number | string | null;
}

function mapRecord(row: ProbeRecordRow): TestRecord {
  return {
    record_id: row.record_id,
    label: row.label,
    created_at: row.created_at.toISOString(),
    source: row.source,
  };
}

export class RecordStore {
  private readonly pool: Pool;

  constructor(pool: Pool) {
    this.pool = pool;
  }

  async ping(): Promise<void> {
    await this.pool.query("SELECT 1");
  }

  async createTestRecord(input: {
    record_id: string;
    label: string;
    created_at: string;
    source: string;
  }): Promise<TestRecord> {
    const result = await this.pool.query<ProbeRecordRow>(
      `INSERT INTO probe_records (record_id, label, created_at, source)
       VALUES ($1, $2, $3, $4)
       RETURNING record_id, label, created_at, source`,
      [input.record_id, input.label, input.created_at, input.source]
    );
    const row = result.rows[0];
    if (row === undefined) {
      throw new Error("probe_records insert returned no row");
    }
    return mapRecord(row);
  }

  async getTestRecord(recordId: string): Promise<TestRecord | null> {
    const result = await this.pool.query<ProbeRecordRow>(
      "SELECT record_id, label, created_at, source FROM probe_records WHERE record_id = $1",
      [recordId]
    );
    const row = result.rows[0];
    return row === undefined ? null : mapRecord(row);
  }

  async countTestRecords(): Promise<number> {
    const result = await this.pool.query<{ n: number }>(
      "SELECT COUNT(*)::int AS n FROM probe_records"
    );
    return result.rows[0]?.n ?? 0;
  }

  async logMcpCall(entry: McpCallLogEntry): Promise<void> {
    await this.pool.query(
      `INSERT INTO mcp_call_log (ts, session_id, tool_name, ok, error, record_id, duration_ms)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        entry.ts,
        entry.session_id,
        entry.tool_name,
        entry.ok,
        entry.error,
        entry.record_id,
        entry.duration_ms,
      ]
    );
  }

  async recentMcpCalls(limit = 50): Promise<McpCallLogRow[]> {
    const result = await this.pool.query<CallLogRow>(
      `SELECT id::int AS id, ts, session_id, tool_name, ok, error, record_id, duration_ms
       FROM mcp_call_log ORDER BY id DESC LIMIT $1`,
      [limit]
    );
    return result.rows.map((row) => ({
      id: Number(row.id),
      ts: row.ts.toISOString(),
      session_id: row.session_id,
      tool_name: row.tool_name,
      ok: row.ok,
      error: row.error,
      record_id: row.record_id,
      duration_ms: row.duration_ms === null ? null : Number(row.duration_ms),
    }));
  }

  /** 트랜잭션이 필요한 후속 작업(D2)을 위한 client 대여 경로. */
  async withClient<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      return await fn(client);
    } finally {
      client.release();
    }
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}