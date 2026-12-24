#!/usr/bin/env node
/**
 * 최근 MCP 호출 로그 조회 (읽기 전용).
 *
 * 로컬:      node tools/call-log.mjs            (DB_PATH 기본값 사용)
 * 컨테이너:  docker compose -p rs-dots-poc exec mcp node /app/tools/call-log.mjs
 * 옵션:      LIMIT=20 node tools/call-log.mjs
 */

import { DatabaseSync } from "node:sqlite";

const dbPath = process.env.DB_PATH ?? "./data/record-seal-dots.db";
const limit = Math.min(Math.max(Number(process.env.LIMIT ?? "30") || 30, 1), 500);

const db = new DatabaseSync(dbPath, { readOnly: true });
try {
  const rows = db
    .prepare(
      `SELECT id, ts, session_id, tool_name, ok, error, record_id, duration_ms
       FROM mcp_call_log ORDER BY id DESC LIMIT ?`
    )
    .all(limit);
  if (rows.length === 0) {
    console.log("(mcp_call_log 비어 있음)");
  }
  for (const row of rows) {
    console.log(
      [
        `#${row.id}`,
        row.ts,
        row.tool_name,
        row.ok === 1 ? "ok" : `fail(${row.error ?? "-"})`,
        row.session_id ? `session=${row.session_id}` : "session=-",
        row.record_id ? `record=${row.record_id}` : "",
        row.duration_ms !== null ? `${row.duration_ms}ms` : "",
      ]
        .filter(Boolean)
        .join(" | ")
    );
  }
  const count = db.prepare("SELECT COUNT(*) AS n FROM test_records").get();
  console.log(`\n(test_records: ${count.n}건, 표시된 로그: ${rows.length}건)`);
} finally {
  db.close();
}