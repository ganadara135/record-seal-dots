#!/usr/bin/env node
/**
 * RS-D0 smoke test.
 *
 * 실행 중인 서버(로컬 또는 Docker)에 대해 다음을 검증한다.
 *  1. GET /healthz 동작
 *  2. MCP Streamable HTTP handshake (initialize)
 *  3. 도구 3종 노출 및 annotation
 *  4. rs_ping → rs_create_test_record(UUID/시간 발급) → rs_get_test_record 왕복
 *  5. 미존재 record_id, 잘못된 label, 잘못된 UUID 거부
 *  6. 세션 없는 POST 400, 알 수 없는 세션 404
 *
 * 사용법:
 *   node tests/smoke.mjs
 *   MCP_BASE_URL=http://127.0.0.1:8787/mcp node tests/smoke.mjs
 */

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const MCP_URL = new URL(process.env.MCP_BASE_URL ?? "http://127.0.0.1:8787/mcp");
const ORIGIN = MCP_URL.origin;

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

let passed = 0;
let failed = 0;

function check(name, condition, detail) {
  if (condition) {
    passed += 1;
    console.log(`  PASS  ${name}`);
  } else {
    failed += 1;
    console.log(`  FAIL  ${name}${detail === undefined ? "" : ` — ${detail}`}`);
  }
}

function payloadOf(result) {
  const text = result?.content?.[0]?.text;
  if (typeof text !== "string") {
    return null;
  }
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

async function callSafely(client, name, args) {
  try {
    return await client.callTool({ name, arguments: args });
  } catch (err) {
    return { __threw: true, message: String(err?.message ?? err) };
  }
}

async function main() {
  console.log(`RS-D0 smoke test → ${MCP_URL.toString()}\n`);

  // 1. healthz
  console.log("[healthz]");
  const healthRes = await fetch(`${ORIGIN}/healthz`);
  check("GET /healthz 200", healthRes.status === 200, `status=${healthRes.status}`);
  const health = await healthRes.json();
  check("healthz status=ok", health.status === "ok", JSON.stringify(health));
  check("healthz에 내부정보 미노출", health.database === undefined && health.dsn === undefined);

  // 2. MCP handshake + tool discovery
  console.log("\n[MCP handshake / tools]");
  const client = new Client({ name: "rs-d0-smoke", version: "0.1.0" });
  const transport = new StreamableHTTPClientTransport(MCP_URL);
  await client.connect(transport);
  check("initialize 성공", client.getServerVersion() !== undefined);

  const toolsResult = await client.listTools();
  const toolNames = toolsResult.tools.map((t) => t.name).sort();
  check(
    "도구 3종 노출",
    JSON.stringify(toolNames) ===
      JSON.stringify(["rs_create_test_record", "rs_get_test_record", "rs_ping"]),
    JSON.stringify(toolNames)
  );

  const byName = Object.fromEntries(toolsResult.tools.map((t) => [t.name, t]));
  check(
    "rs_ping readOnlyHint",
    byName.rs_ping?.annotations?.readOnlyHint === true
  );
  check(
    "rs_create_test_record 쓰기 annotation",
    byName.rs_create_test_record?.annotations?.readOnlyHint === false
  );
  check(
    "rs_get_test_record readOnlyHint",
    byName.rs_get_test_record?.annotations?.readOnlyHint === true
  );

  // 3. rs_ping
  console.log("\n[rs_ping]");
  const ping = await client.callTool({ name: "rs_ping" });
  const pingBody = payloadOf(ping);
  check("rs_ping isError 아님", ping.isError !== true);
  check("rs_ping status=ok", pingBody?.status === "ok", JSON.stringify(pingBody));
  check("rs_ping 서버시간 ISO-8601", typeof pingBody?.time === "string" && !Number.isNaN(Date.parse(pingBody.time)));

  // 4. create → get 왕복
  console.log("\n[rs_create_test_record → rs_get_test_record]");
  const created = await client.callTool({
    name: "rs_create_test_record",
    arguments: { label: "RS-D0 smoke record" },
  });
  const createdBody = payloadOf(created);
  check("생성 isError 아님", created.isError !== true, JSON.stringify(createdBody));
  check("생성 created=true", createdBody?.created === true);
  check("서버 발급 UUID record_id", typeof createdBody?.record_id === "string" && UUID_RE.test(createdBody.record_id), String(createdBody?.record_id));
  check("서버 발급 created_at(ISO)", typeof createdBody?.created_at === "string" && !Number.isNaN(Date.parse(createdBody.created_at)), String(createdBody?.created_at));

  const got = await client.callTool({
    name: "rs_get_test_record",
    arguments: { record_id: createdBody.record_id },
  });
  const gotBody = payloadOf(got);
  check("조회 isError 아님", got.isError !== true);
  check("조회 found=true", gotBody?.found === true);
  check("조회 record_id 일치", gotBody?.record?.record_id === createdBody.record_id);
  check("조회 label 일치", gotBody?.record?.label === "RS-D0 smoke record");
  check("조회 created_at 일치", gotBody?.record?.created_at === createdBody.created_at);

  // 5. 기본 label (생략 시) 및 trim 동작
  const createdDefault = await client.callTool({
    name: "rs_create_test_record",
    arguments: {},
  });
  const createdDefaultBody = payloadOf(createdDefault);
  check("label 생략 시 기본값 사용", createdDefaultBody?.label === "rs-d0-fixture", String(createdDefaultBody?.label));

  const createdSpaced = await client.callTool({
    name: "rs_create_test_record",
    arguments: { label: "  RS-D0 spaced label  " },
  });
  const createdSpacedBody = payloadOf(createdSpaced);
  check("label 앞뒤 공백 자동 제거", createdSpacedBody?.label === "RS-D0 spaced label", String(createdSpacedBody?.label));

  // 6. 거부 케이스
  console.log("\n[거부 케이스]");
  const missing = await callSafely(client, "rs_get_test_record", {
    record_id: "00000000-0000-4000-8000-000000000000",
  });
  check("미존재 record_id isError", missing.isError === true || missing.__threw === true, JSON.stringify(payloadOf(missing)));

  const badLabel = await callSafely(client, "rs_create_test_record", {
    label: "<script>alert(1)</script>",
  });
  check("잘못된 label 거부", badLabel.isError === true || badLabel.__threw === true);

  const badUuid = await callSafely(client, "rs_get_test_record", { record_id: "abc" });
  check("잘못된 UUID 형식 거부", badUuid.isError === true || badUuid.__threw === true);

  await client.close();

  // 7. HTTP 수준 세션 검증
  console.log("\n[HTTP 세션 검증]");
  const noSession = await fetch(MCP_URL, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  });
  check("세션 없는 POST 400", noSession.status === 400, `status=${noSession.status}`);

  const unknownSession = await fetch(MCP_URL, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-session-id": "deadbeef-0000-4000-8000-000000000000",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  });
  check("알 수 없는 세션 404", unknownSession.status === 404, `status=${unknownSession.status}`);

  console.log(`\n결과: ${passed} passed, ${failed} failed`);
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error("smoke test crashed:", err);
  process.exit(1);
});