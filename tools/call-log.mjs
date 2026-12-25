#!/usr/bin/env node
/**
 * 최근 MCP 호출 로그 조회 (읽기 전용, PostgreSQL).
 *
 * postgres는 호스트 포트를 노출하지 않으므로(설계 — 계획서 §5) 컨테이너 안에서 실행:
 *   docker compose -p rs-dots-poc exec -T api node /app/tools/call-log.mjs
 *   docker compose -p rs-dots-poc exec -T -e LIMIT=10 api node /app/tools/call-log.mjs
 *
 * 옵션: LIMIT (1~500, 기본 30)
 */

import { Pool } from "pg";

const databaseUrl = process.env.DATABASE_URL;
if (databaseUrl === undefined || databaseUrl === "") {
  console.error("DATABASE_URL 이 필요합니다 (컨테이너 exec로 실행하거나 환경 변수를 설정하세요).");
  process.exit(2);
}

const limit = Math.min(Math.max(Number(process.env.LIMIT ?? "30") || 30, 1), 500);

const pool = new Pool({ connectionString: databaseUrl });
try {
  const res = await pool.query(
    `SELECT id::int AS id, ts, session_id, tool_name, ok, error, record_id, duration_ms
     FROM mcp_call_log ORDER BY id DESC LIMIT $1`,
    [limit]
  );
  if (res.rows.length === 0) {
    console.log("(mcp_call_log 비어 있음)");
  }
  for (const row of res.rows) {
    console.log(
      [
        `#${row.id}`,
        row.ts.toISOString(),
        row.tool_name,
        row.ok ? "ok" : `fail(${row.error ?? "-"})`,
        row.session_id ? `session=${row.session_id}` : "session=-",
        row.record_id ? `record=${row.record_id}` : "",
        row.duration_ms !== null ? `${row.duration_ms}ms` : "",
      ]
        .filter(Boolean)
        .join(" | ")
    );
  }
  const count = await pool.query("SELECT COUNT(*)::int AS n FROM probe_records");
  console.log(`\n(probe_records: ${count.rows[0].n}건, 표시된 로그: ${res.rows.length}건)`);
} finally {
  await pool.end();
}