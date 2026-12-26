/**
 * RS-D2 S3 MCP 도구 4종 통합 시험 (계획서 §7 — 도구 등록·annotation·집행).
 *
 * 실행 (compose 네트워크 안, repo 마운트):
 *   docker compose -p rs-dots-poc run --rm --env-file .env \
 *     -v "<저장소 경로>:/work" -w /work \
 *     -e RS_TEST_API_URL=http://api:8787 \
 *     -e RS_TEST_TOKEN_URL=http://keycloak:8080/realms/rs-d0/protocol/openid-connect/token \
 *     api node --test tests/integration/mcp-tools.test.mjs
 *
 * SDK 클라이언트(StreamableHTTPClientTransport)로 실제 세션 흐름을 사용한다 —
 * ChatGPT 커넥터와 동일한 경로(initialize → tools/list → tools/call).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const API = process.env.RS_TEST_API_URL ?? "http://api:8787";
const MCP = `${API}/mcp`;
const TOKEN_URL =
  process.env.RS_TEST_TOKEN_URL ??
  "http://keycloak:8080/realms/rs-d0/protocol/openid-connect/token";
const CLIENT_ID = process.env.RS_TEST_CLIENT_ID ?? "rs-test-client";
const CLIENT_SECRET = process.env.RS_TEST_CLIENT_SECRET;
const RECIPIENT = "k.cod.hack@gmail.com";

const tokenCache = new Map();
async function tokenFor(scopes) {
  const cached = tokenCache.get(scopes);
  if (cached !== undefined) {
    return cached;
  }
  const res = await fetch(TOKEN_URL, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      "x-forwarded-proto": "https",
    },
    body: new URLSearchParams({
      grant_type: "client_credentials",
      client_id: CLIENT_ID,
      client_secret: CLIENT_SECRET ?? "",
      scope: scopes,
    }),
  });
  const body = await res.json().catch(() => ({}));
  assert.ok(res.ok && typeof body.access_token === "string", `토큰 발급 실패: ${res.status}`);
  tokenCache.set(scopes, body.access_token);
  return body.access_token;
}

const agentToken = () => tokenFor("rs.tools.read rs.tools.write");
const readOnlyToken = () => tokenFor("rs.tools.read");
const ownerToken = () => tokenFor("rs.owner");

async function rest(method, path, { token, body } = {}) {
  return fetch(`${API}${path}`, {
    method,
    headers: {
      ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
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

async function connect(token) {
  const client = new Client({ name: "d2-mcp-test", version: "0.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(MCP), {
    requestInit: { headers: { authorization: `Bearer ${token}` } },
  });
  await client.connect(transport);
  return client;
}

/* ---------- 시험 상태 ---------- */

let client; // agent(read+write) 세션 — 전 시험 공용
let readOnlyClient; // read 전용 세션 (스코프 격리 시험)
let delegationId; // 공용 활성 위임
let gateDelegationId; // L0 게이트 시험용 (send_test_email만)
const requestIds = {};

test.before(async () => {
  assert.ok(CLIENT_SECRET, "RS_TEST_CLIENT_SECRET 이 필요합니다");
  // 연결 lazy 생성 (agent REST 조회)
  await rest("GET", "/api/agent/delegations", { token: await agentToken() });
  const conns = await (
    await rest("GET", "/api/owner/connections", { token: await ownerToken() })
  ).json();
  const connectionId = conns.connections[0].connection_id;

  // intent 1개
  const intent = await (
    await rest("POST", "/api/owner/intents", {
      token: await ownerToken(),
      body: { description: "RS-D2 S3 MCP 도구 시험 의도 (비민감)" },
    })
  ).json();

  // 공용 위임 (전 행위)
  const del = await (
    await rest("POST", "/api/owner/delegations", {
      token: await ownerToken(),
      body: {
        intent_id: intent.intent_id,
        connection_id: connectionId,
        allowed_actions: ["list_test_contacts", "create_draft", "send_test_email"],
        allowed_recipient: RECIPIENT,
        valid_until_minutes: 30,
        max_actions: 10,
      },
    })
  ).json();
  delegationId = del.delegation_id;

  // L0 게이트 위임 (list_test_contacts 없음)
  const gate = await (
    await rest("POST", "/api/owner/delegations", {
      token: await ownerToken(),
      body: {
        intent_id: intent.intent_id,
        connection_id: connectionId,
        allowed_actions: ["send_test_email"],
        allowed_recipient: RECIPIENT,
        valid_until_minutes: 30,
      },
    })
  ).json();
  gateDelegationId = gate.delegation_id;

  client = await connect(await agentToken());
  readOnlyClient = await connect(await readOnlyToken());
});

test.after(async () => {
  if (client !== undefined) await client.close();
  if (readOnlyClient !== undefined) await readOnlyClient.close();
});

/* ---------- M-1: tools/list ---------- */

test("M-1: tools/list — 도구 7종 + annotation", async () => {
  const res = await client.listTools();
  const names = res.tools.map((t) => t.name).sort();
  assert.deepEqual(names, [
    "rs_create_test_record",
    "rs_get_request_status",
    "rs_get_scope",
    "rs_get_test_record",
    "rs_list_test_contacts",
    "rs_ping",
    "rs_request_action",
  ]);
  const byName = Object.fromEntries(res.tools.map((t) => [t.name, t]));
  assert.equal(byName.rs_request_action.annotations.readOnlyHint, false);
  assert.equal(byName.rs_request_action.annotations.idempotentHint, true);
  for (const n of ["rs_get_scope", "rs_list_test_contacts", "rs_get_request_status"]) {
    assert.equal(byName[n].annotations.readOnlyHint, true, `${n} readOnlyHint`);
  }
});

test("M-1b: probe 도구 회귀 — rs_ping ok", async () => {
  const res = await client.callTool({ name: "rs_ping" });
  assert.notEqual(res.isError, true);
  assert.equal(payloadOf(res).status, "ok");
});

/* ---------- M-2: rs_get_scope ---------- */

test("M-2: rs_get_scope — 활성 위임 2건 포함 (상대 검증)", async () => {
  const res = await client.callTool({ name: "rs_get_scope", arguments: {} });
  assert.notEqual(res.isError, true);
  const body = payloadOf(res);
  const ids = body.delegations.map((d) => d.delegation_id);
  assert.ok(ids.includes(delegationId), "공용 위임 누락");
  assert.ok(ids.includes(gateDelegationId), "게이트 위임 누락");
  const d = body.delegations.find((x) => x.delegation_id === delegationId);
  assert.deepEqual(d.allowed_recipients, [RECIPIENT]);
  assert.equal(d.revoked, false);
});

/* ---------- M-3: rs_list_test_contacts (L0) ---------- */

test("M-3: rs_list_test_contacts — 허용 수신처 반환 + 게이트/오류 케이스", async () => {
  const ok = await client.callTool({
    name: "rs_list_test_contacts",
    arguments: { delegation_id: delegationId },
  });
  assert.notEqual(ok.isError, true);
  assert.deepEqual(payloadOf(ok).recipients, [RECIPIENT]);

  // action_set에 list_test_contacts 없음 → action_not_allowed
  const gate = await client.callTool({
    name: "rs_list_test_contacts",
    arguments: { delegation_id: gateDelegationId },
  });
  assert.equal(gate.isError, true);
  assert.equal(payloadOf(gate).error, "action_not_allowed");

  // 스코핑 밖 → not_found
  const missing = await client.callTool({
    name: "rs_list_test_contacts",
    arguments: { delegation_id: randomUUID() },
  });
  assert.equal(missing.isError, true);
  assert.equal(payloadOf(missing).error, "not_found");

  // 잘못된 UUID 형식 → invalid_request
  const bad = await client.callTool({
    name: "rs_list_test_contacts",
    arguments: { delegation_id: "abc" },
  });
  assert.equal(bad.isError, true);
  assert.equal(payloadOf(bad).error, "invalid_request");
});

/* ---------- M-4: rs_request_action 등급별 접수 ---------- */

function requestArgs(overrides = {}) {
  return {
    delegation_id: delegationId,
    action_type: "send_test_email",
    recipient: RECIPIENT,
    fixture_id: "PUBLIC_FIXTURE_01",
    idempotency_key: `RS-D2-M-${randomUUID()}`,
    ...overrides,
  };
}

test("M-4: L1 create_draft → EXECUTED (drafts 저장)", async () => {
  const res = await client.callTool({
    name: "rs_request_action",
    arguments: requestArgs({
      action_type: "create_draft",
      idempotency_key: `RS-D2-M-L1-${randomUUID()}`,
    }),
  });
  assert.notEqual(res.isError, true, JSON.stringify(payloadOf(res)));
  const body = payloadOf(res);
  assert.equal(body.status, "EXECUTED");
  assert.equal(body.level, "L1");
  requestIds.L1 = body.request_id;
});

test("M-4b: L2 send+PUBLIC → READY / L3 send+RESTRICTED → WAITING_ACK", async () => {
  const l2 = payloadOf(
    await client.callTool({ name: "rs_request_action", arguments: requestArgs() })
  );
  assert.equal(l2.status, "READY");
  assert.equal(l2.level, "L2");
  assert.match(l2.message, /발송 성공을 의미하지/);
  requestIds.L2 = l2.request_id;

  const l3 = payloadOf(
    await client.callTool({
      name: "rs_request_action",
      arguments: requestArgs({ fixture_id: "RESTRICTED_FIXTURE_01" }),
    })
  );
  assert.equal(l3.status, "WAITING_ACK");
  assert.equal(l3.level, "L3");
  requestIds.L3 = l3.request_id;
});

/* ---------- M-5: 멱등 (RS-T11 도구 경로) ---------- */

test("M-5: 멱등 — replay 동일 ID / payload 변경 conflict", async () => {
  const key = `RS-D2-M-IDEM-${randomUUID()}`;
  const first = payloadOf(await client.callTool({ name: "rs_request_action", arguments: requestArgs({ idempotency_key: key }) }));
  assert.equal(first.status, "READY");

  const replay = await client.callTool({ name: "rs_request_action", arguments: requestArgs({ idempotency_key: key }) });
  assert.notEqual(replay.isError, true);
  const replayBody = payloadOf(replay);
  assert.equal(replayBody.request_id, first.request_id, "replay ID 불일치");
  assert.match(replayBody.message, /idempotent replay/);

  const conflict = await client.callTool({
    name: "rs_request_action",
    arguments: requestArgs({ idempotency_key: key, fixture_id: "RESTRICTED_FIXTURE_01" }),
  });
  assert.equal(conflict.isError, true);
  const cBody = payloadOf(conflict);
  assert.equal(cBody.error, "idempotency_conflict");
  assert.equal(cBody.request_id, first.request_id);
});

/* ---------- M-6: 거부 + 스코프 격리 (RS-T12 도구 경로) ---------- */

test("M-6: DENIED — 수신처 불일치 isError + deny_reason", async () => {
  const res = await client.callTool({
    name: "rs_request_action",
    arguments: requestArgs({ recipient: "other@example.com" }),
  });
  assert.equal(res.isError, true);
  const body = payloadOf(res);
  assert.equal(body.status, "DENIED");
  assert.equal(body.deny_reason, "recipient_not_allowed");
  assert.ok(body.request_id, "DENIED 행 request_id 누락");
});

test("M-6b: read 전용 토큰 → rs_request_action insufficient_scope, 읽기 도구는 통과", async () => {
  const denied = await readOnlyClient.callTool({
    name: "rs_request_action",
    arguments: requestArgs(),
  });
  assert.equal(denied.isError, true);
  assert.equal(payloadOf(denied).error, "insufficient_scope");

  const scope = await readOnlyClient.callTool({ name: "rs_get_scope", arguments: {} });
  assert.notEqual(scope.isError, true, "read 전용 토큰의 읽기 도구 막히면 안 됨");
});

/* ---------- M-7: rs_get_request_status ---------- */

test("M-7: 상태 조회 — L2(진행 허용) + L1 executed_at + 미존재 not_found", async () => {
  const l2 = payloadOf(
    await client.callTool({
      name: "rs_get_request_status",
      arguments: { request_id: requestIds.L2 },
    })
  );
  // worker(RS-D3) 선점 타이밍에 따라 READY~EXECUTED 사이 어디든 가능
  assert.ok(
    ["READY", "SENDING", "EXECUTED"].includes(l2.status),
    `L2 상태 이상: ${l2.status}`
  );
  assert.equal(l2.level, "L2");
  assert.equal(l2.executed_at, null, "L2 executed_at은 draft 이벤트가 없어 null");

  const l1 = payloadOf(
    await client.callTool({
      name: "rs_get_request_status",
      arguments: { request_id: requestIds.L1 },
    })
  );
  assert.equal(l1.status, "EXECUTED");
  assert.ok(l1.executed_at !== null, "L1 executed_at(audit 파생) 누락");

  const missing = await client.callTool({
    name: "rs_get_request_status",
    arguments: { request_id: randomUUID() },
  });
  assert.equal(missing.isError, true);
  assert.equal(payloadOf(missing).error, "not_found");
});