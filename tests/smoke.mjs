#!/usr/bin/env node
/**
 * RS-D1/D2 smoke test.
 *
 * 두 모드:
 * - 인증 모드(전체 suite): RS_TEST_TOKEN_URL + RS_TEST_CLIENT_SECRET 설정 시.
 *   client_credentials로 머신 토큰을 발급받아 전체 검증을 수행한다(S3부터 /mcp는 OAuth 필수).
 *   RS-D2 S4부터 [RS-D2 flow] 섹션 추가 — 위임 등록→요청 접수(L1/L2/L3)→멱등→
 *   DENIED→상태 조회→철회 종단 검증(owner+agent 토큰).
 *   실행 예(compose 네트워크 내):
 *     docker compose -p rs-dots-poc run --rm --env-file .env \
 *       -v "<저장소 경로>:/work" -w /work \
 *       -e MCP_BASE_URL=http://api:8787/mcp \
 *       -e RS_TEST_TOKEN_URL=http://keycloak:8080/realms/rs-d0/protocol/openid-connect/token \
 *       api node tests/smoke.mjs
 * - 비인증 모드(부분): healthz 공개 + /mcp 401 + metadata 라우트 200만 검증.
 *
 * 환경 변수:
 *   MCP_BASE_URL (기본 http://127.0.0.1:8787/mcp)
 *   RS_TEST_TOKEN_URL / RS_TEST_CLIENT_ID(기본 rs-test-client) / RS_TEST_CLIENT_SECRET
 *   RS_TEST_SCOPE (기본 "rs.tools.read rs.tools.write")
 */

import { randomUUID } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const MCP_URL = new URL(process.env.MCP_BASE_URL ?? "http://127.0.0.1:8787/mcp");
const ORIGIN = MCP_URL.origin;
const TOKEN_URL = process.env.RS_TEST_TOKEN_URL ?? "";
const CLIENT_ID = process.env.RS_TEST_CLIENT_ID ?? "rs-test-client";
const CLIENT_SECRET = process.env.RS_TEST_CLIENT_SECRET ?? "";
const SCOPES = process.env.RS_TEST_SCOPE ?? "rs.tools.read rs.tools.write";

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

async function fetchTestToken(scopes = SCOPES) {
  const res = await fetch(TOKEN_URL, {
    method: "POST",
    // x-forwarded-proto: Keycloak이 xforwarded 모드에서 issuer scheme을 이 헤더로
    // 결정한다(S5 공개 issuer = https). 내부 시험도 공개 issuer와 동일하게 발급받기 위해 필수.
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      "x-forwarded-proto": "https",
    },
    body: new URLSearchParams({
      grant_type: "client_credentials",
      client_id: CLIENT_ID,
      client_secret: CLIENT_SECRET,
      scope: scopes,
    }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || typeof body.access_token !== "string") {
    throw new Error(
      `토큰 발급 실패 (${res.status}): ${JSON.stringify(body).slice(0, 200)}`
    );
  }
  return body.access_token;
}

async function main() {
  console.log(`RS-D1 smoke test → ${MCP_URL.toString()}`);
  const authEnabled = TOKEN_URL !== "" && CLIENT_SECRET !== "";
  console.log(
    authEnabled
      ? "(인증 모드 — 전체 suite)\n"
      : "(비인증 모드 — 부분 검사만. 전체 suite는 RS_TEST_TOKEN_URL/RS_TEST_CLIENT_SECRET 필요)\n"
  );

  // 1. healthz (항상 공개)
  console.log("[healthz]");
  const healthRes = await fetch(`${ORIGIN}/healthz`);
  check("GET /healthz 200", healthRes.status === 200, `status=${healthRes.status}`);
  const health = await healthRes.json();
  check("healthz status=ok", health.status === "ok", JSON.stringify(health));
  check("healthz에 내부정보 미노출", health.database === undefined && health.dsn === undefined);

  // 1b. RS-D6 — demo-info 공개 엔드포인트 (게이트 off: demo null / on: {user,password})
  const demoRes = await fetch(`${ORIGIN}/api/demo-info`);
  check("GET /api/demo-info 200", demoRes.status === 200, `status=${demoRes.status}`);
  if (demoRes.status === 200) {
    const demoJson = await demoRes.json();
    check(
      "demo-info shape (null 또는 {user,password})",
      demoJson.demo === null ||
        (typeof demoJson.demo.user === "string" &&
          typeof demoJson.demo.password === "string"),
      demoJson.demo === null ? "demo=null" : "demo=present"
    );
  }

  // 2. OAuth Protected Resource Metadata (공개)
  const metaRes = await fetch(`${ORIGIN}/.well-known/oauth-protected-resource`);
  check("GET metadata 200", metaRes.status === 200, `status=${metaRes.status}`);

  // 3. 비인증 /mcp → 401 (권한 차단 I-1)
  const initBody = JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "rs-smoke", version: "0.0.0" },
    },
  });
  const unauthRes = await fetch(MCP_URL, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: initBody,
  });
  check("비인증 /mcp POST 401", unauthRes.status === 401, `status=${unauthRes.status}`);
  check(
    "401에 WWW-Authenticate 포함",
    unauthRes.headers.get("www-authenticate") !== null
  );

  if (!authEnabled) {
    console.log(`\n결과(부분): ${passed} passed, ${failed} failed`);
    process.exit(failed > 0 ? 1 : 0);
  }

  // 4. 인증 모드 — 전체 suite
  const token = await fetchTestToken();
  const authHeaders = { authorization: `Bearer ${token}` };

  console.log("\n[MCP handshake / tools]");
  const client = new Client({ name: "rs-d1-smoke", version: "0.2.0" });
  const transport = new StreamableHTTPClientTransport(MCP_URL, {
    requestInit: { headers: authHeaders },
  });
  await client.connect(transport);
  check("initialize 성공", client.getServerVersion() !== undefined);

  const toolsResult = await client.listTools();
  const toolNames = toolsResult.tools.map((t) => t.name).sort();
  check(
    "도구 7종 노출 (probe 3 + RS-D2 정책 4)",
    JSON.stringify(toolNames) ===
      JSON.stringify([
        "rs_create_test_record",
        "rs_get_request_status",
        "rs_get_scope",
        "rs_get_test_record",
        "rs_list_test_contacts",
        "rs_ping",
        "rs_request_action",
      ]),
    JSON.stringify(toolNames)
  );

  const byName = Object.fromEntries(toolsResult.tools.map((t) => [t.name, t]));
  check("rs_ping readOnlyHint", byName.rs_ping?.annotations?.readOnlyHint === true);
  check(
    "rs_create_test_record 쓰기 annotation",
    byName.rs_create_test_record?.annotations?.readOnlyHint === false
  );
  check(
    "rs_get_test_record readOnlyHint",
    byName.rs_get_test_record?.annotations?.readOnlyHint === true
  );
  check("rs_get_scope readOnlyHint", byName.rs_get_scope?.annotations?.readOnlyHint === true);
  check(
    "rs_list_test_contacts readOnlyHint",
    byName.rs_list_test_contacts?.annotations?.readOnlyHint === true
  );
  check(
    "rs_request_action 쓰기 annotation",
    byName.rs_request_action?.annotations?.readOnlyHint === false
  );
  check(
    "rs_request_action idempotentHint",
    byName.rs_request_action?.annotations?.idempotentHint === true
  );
  check(
    "rs_request_action description Gmail SMTP 문구 (PLAN §6.1)",
    typeof byName.rs_request_action?.description === "string" &&
      byName.rs_request_action.description.includes("Gmail SMTP"),
    byName.rs_request_action?.description?.slice(0, 80)
  );
  check(
    "rs_get_request_status readOnlyHint",
    byName.rs_get_request_status?.annotations?.readOnlyHint === true
  );

  console.log("\n[rs_ping]");
  const ping = await client.callTool({ name: "rs_ping" });
  const pingBody = payloadOf(ping);
  check("rs_ping isError 아님", ping.isError !== true);
  check("rs_ping status=ok", pingBody?.status === "ok", JSON.stringify(pingBody));
  check("rs_ping 서버시간 ISO-8601", typeof pingBody?.time === "string" && !Number.isNaN(Date.parse(pingBody.time)));

  console.log("\n[rs_create_test_record → rs_get_test_record]");
  const created = await client.callTool({
    name: "rs_create_test_record",
    arguments: { label: "RS-D1 smoke record" },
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
  check("조회 label 일치", gotBody?.record?.label === "RS-D1 smoke record");
  check("조회 created_at 일치", gotBody?.record?.created_at === createdBody.created_at);

  const createdDefault = await client.callTool({
    name: "rs_create_test_record",
    arguments: {},
  });
  const createdDefaultBody = payloadOf(createdDefault);
  check("label 생략 시 기본값 사용", createdDefaultBody?.label === "rs-d0-fixture", String(createdDefaultBody?.label));

  const createdSpaced = await client.callTool({
    name: "rs_create_test_record",
    arguments: { label: "  RS-D1 spaced label  " },
  });
  const createdSpacedBody = payloadOf(createdSpaced);
  check("label 앞뒤 공백 자동 제거", createdSpacedBody?.label === "RS-D1 spaced label", String(createdSpacedBody?.label));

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

  console.log("\n[HTTP 세션 검증 (인증됨)]");
  const noSession = await fetch(MCP_URL, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...authHeaders,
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
      ...authHeaders,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  });
  check("알 수 없는 세션 404", unknownSession.status === 404, `status=${unknownSession.status}`);

  console.log("\n[RS-D2 flow — 위임 등록→요청 접수→상태 조회 종단]");
  const ownerToken = await fetchTestToken("rs.owner");

  async function restFlow(method, path, { token, body } = {}) {
    const res = await fetch(`${ORIGIN}${path}`, {
      method,
      headers: {
        ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const json = await res.json().catch(() => null);
    return { status: res.status, json };
  }

  const intentRes = await restFlow("POST", "/api/owner/intents", {
    token: ownerToken,
    body: { description: "RS-D2 smoke flow 의도 (비민감)" },
  });
  check("owner intent 생성 201", intentRes.status === 201);

  const connsRes = await restFlow("GET", "/api/owner/connections", { token: ownerToken });
  const flowConnectionId = connsRes.json?.connections?.[0]?.connection_id;
  check(
    "owner 연결 조회 + connection_id 확보",
    connsRes.status === 200 && typeof flowConnectionId === "string" && UUID_RE.test(flowConnectionId)
  );

  const delRes = await restFlow("POST", "/api/owner/delegations", {
    token: ownerToken,
    body: {
      intent_id: intentRes.json?.intent_id,
      connection_id: flowConnectionId,
      allowed_actions: ["list_test_contacts", "create_draft", "send_test_email"],
      allowed_recipient: "k.cod.hack@gmail.com",
      valid_until_minutes: 30,
      max_actions: 5,
    },
  });
  check("위임 등록 201", delRes.status === 201);
  const flowDelegationId = delRes.json?.delegation_id;

  const scopeRes = payloadOf(await client.callTool({ name: "rs_get_scope", arguments: {} }));
  check(
    "rs_get_scope에 새 위임 포함",
    scopeRes?.delegations?.some((d) => d.delegation_id === flowDelegationId) === true
  );

  const contactsRes = payloadOf(
    await client.callTool({
      name: "rs_list_test_contacts",
      arguments: { delegation_id: flowDelegationId },
    })
  );
  check("rs_list_test_contacts → 허용 수신처", contactsRes?.recipients?.[0] === "k.cod.hack@gmail.com");

  const l1Res = payloadOf(
    await client.callTool({
      name: "rs_request_action",
      arguments: {
        delegation_id: flowDelegationId,
        action_type: "create_draft",
        recipient: "k.cod.hack@gmail.com",
        fixture_id: "PUBLIC_FIXTURE_01",
        idempotency_key: `RS-SMOKE-L1-${randomUUID()}`,
      },
    })
  );
  check("L1 초안 → EXECUTED", l1Res?.status === "EXECUTED" && l1Res?.level === "L1", JSON.stringify(l1Res));

  const l2Args = {
    delegation_id: flowDelegationId,
    action_type: "send_test_email",
    recipient: "k.cod.hack@gmail.com",
    fixture_id: "PUBLIC_FIXTURE_01",
    idempotency_key: `RS-SMOKE-L2-${randomUUID()}`,
  };
  const l2Res = payloadOf(await client.callTool({ name: "rs_request_action", arguments: l2Args }));
  check("L2 → READY (발송 성공 아님)", l2Res?.status === "READY" && l2Res?.level === "L2", JSON.stringify(l2Res));

  const l2Replay = payloadOf(await client.callTool({ name: "rs_request_action", arguments: l2Args }));
  check("멱등 replay 동일 request_id", l2Replay?.request_id === l2Res?.request_id);

  const l3Res = payloadOf(
    await client.callTool({
      name: "rs_request_action",
      arguments: { ...l2Args, fixture_id: "RESTRICTED_FIXTURE_01", idempotency_key: `RS-SMOKE-L3-${randomUUID()}` },
    })
  );
  check("L3 → WAITING_ACK", l3Res?.status === "WAITING_ACK" && l3Res?.level === "L3", JSON.stringify(l3Res));

  const denyRes = await client.callTool({
    name: "rs_request_action",
    arguments: { ...l2Args, recipient: "nobody@example.com", idempotency_key: `RS-SMOKE-DENY-${randomUUID()}` },
  });
  check(
    "DENIED isError + 사유 코드",
    denyRes.isError === true && payloadOf(denyRes)?.deny_reason === "recipient_not_allowed",
    JSON.stringify(payloadOf(denyRes))
  );

  const statusRes = payloadOf(
    await client.callTool({
      name: "rs_get_request_status",
      arguments: { request_id: l2Res?.request_id },
    })
  );
  // worker(RS-D3) 선점 타이밍에 따라 READY~EXECUTED 사이 어디든 가능
  check(
    "상태 조회 READY~EXECUTED + review_until null",
    ["READY", "SENDING", "EXECUTED"].includes(statusRes?.status) &&
      statusRes?.review_until === null,
    JSON.stringify(statusRes)
  );

  console.log("\n[RS-D3 실행 경로 — worker 선점/전송 수렴]");
  const pollStatus = async (requestId, want, tries = 30) => {
    for (let i = 0; i < tries; i += 1) {
      const st = payloadOf(
        await client.callTool({
          name: "rs_get_request_status",
          arguments: { request_id: requestId },
        })
      );
      if (want.includes(st?.status)) {
        return st;
      }
      await new Promise((r) => setTimeout(r, 400));
    }
    return null;
  };

  // L2: worker가 1~2s 내 선점→TEST_DOUBLE accepted→EXECUTED
  const l2Final = await pollStatus(l2Res?.request_id, ["EXECUTED"]);
  check(
    "L2 worker 실행 → EXECUTED (TEST_DOUBLE 접수)",
    l2Final !== null && l2Final.status === "EXECUTED",
    JSON.stringify(l2Final)
  );

  // L3: witness ACK → REVIEW_WINDOW + review_until 기록(≈60s — 권위 실측은
  // l3-execution T05-slow(RS_TEST_SLOW=1)에서 수행)
  const l3Final = await pollStatus(l3Res?.request_id, ["REVIEW_WINDOW", "READY", "REVOKED"]);
  check(
    "L3 witness ACK → REVIEW_WINDOW",
    l3Final !== null && ["REVIEW_WINDOW", "READY"].includes(l3Final.status),
    JSON.stringify(l3Final)
  );
  check(
    "review_until 기록(ISO)",
    typeof l3Final?.review_until === "string" && !Number.isNaN(Date.parse(l3Final.review_until)),
    String(l3Final?.review_until)
  );

  const revokeRes = await restFlow("POST", `/api/owner/delegations/${flowDelegationId}/revoke`, {
    token: ownerToken,
  });
  check("위임 철회 200", revokeRes.status === 200);
  const scopeAfter = payloadOf(await client.callTool({ name: "rs_get_scope", arguments: {} }));
  check(
    "철회 위임 목록 제외",
    scopeAfter?.delegations?.some((d) => d.delegation_id === flowDelegationId) === false
  );

  // 감사 체인 독립 검증 대상 (tools/d2-verify.mjs) — 식별자 출력
  console.log(`  (flow id — d2-verify 대상: L2=${l2Res?.request_id} L3=${l3Res?.request_id} DENY=${payloadOf(denyRes)?.request_id})`);

  await client.close();

  console.log(`\n결과: ${passed} passed, ${failed} failed`);
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error("smoke test crashed:", err);
  process.exit(1);
});