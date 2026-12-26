/**
 * RS-D2 S2 위임/정책 집행 통합 시험 (세부 계획서 §7, RS-T03/L1·T07·T10·T11·T12).
 *
 * 실행 (compose 네트워크 안, repo 마운트):
 *   docker compose -p rs-dots-poc run --rm --env-file .env \
 *     -v "<저장소 경로>:/work" -w /work \
 *     -e RS_TEST_API_URL=http://api:8787 \
 *     -e RS_TEST_TOKEN_URL=http://keycloak:8080/realms/rs-d0/protocol/openid-connect/token \
 *     api node --test tests/integration/delegation.test.mjs
 *
 * 필요 환경 변수: RS_TEST_CLIENT_SECRET (auth.test.mjs와 동일 규칙)
 *
 * 한계 기록 (TEST-REPORT-D1 이관):
 * - 두 principal 간 격리는 rs-test-client 단일 서비스 계정(sub 동일)으로
 *   재현 불가 — 스코핑은 SQL WHERE(connection/principal) + 랜덤 UUID 404로 검증.
 *   이원화 검증은 D4(Portal, rs-owner 서비스 계정 활성화)에서 보강.
 * - 위임 만료 경계(expires_at==now→DENY)는 단위시험(core policy)으로 커버 —
 *   통합 대기(60초)는 시험 시간 부담으로 제외.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

const API = process.env.RS_TEST_API_URL ?? "http://api:8787";
const TOKEN_URL =
  process.env.RS_TEST_TOKEN_URL ??
  "http://keycloak:8080/realms/rs-d0/protocol/openid-connect/token";
const CLIENT_ID = process.env.RS_TEST_CLIENT_ID ?? "rs-test-client";
const CLIENT_SECRET = process.env.RS_TEST_CLIENT_SECRET;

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
  assert.ok(
    res.ok && typeof body.access_token === "string",
    `토큰 발급 실패 (scope=${scopes}): ${res.status}`
  );
  tokenCache.set(scopes, body.access_token);
  return body.access_token;
}

const AGENT_TOKEN = () => tokenFor("rs.tools.read rs.tools.write");
const OWNER_TOKEN = () => tokenFor("rs.owner");

async function api(method, path, { token, body } = {}) {
  return fetch(`${API}${path}`, {
    method,
    headers: {
      ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

/* 시험 상태 (순차 실행 전제 — node:test 기본 직렬) */
let connectionId;
let intentId;
let delegationId; // 테스트용 활성 위임 (전 용법)
const requestIds = {};

test.before(() => {
  assert.ok(CLIENT_SECRET, "RS_TEST_CLIENT_SECRET 이 필요합니다");
});

/* ---------- D-1/D-2: 연결 lazy 생성 + owner 연결 조회 ---------- */

test("D-1: agent 토큰 → GET /api/agent/delegations 200 + 배열 (연결 lazy 생성)", async () => {
  const res = await api("GET", "/api/agent/delegations", { token: await AGENT_TOKEN() });
  assert.equal(res.status, 200);
  const list = await res.json();
  assert.ok(Array.isArray(list), "배열 아님");
});

test("D-2: owner 토큰 → GET /api/owner/connections 200 + connection_id 확보", async () => {
  const res = await api("GET", "/api/owner/connections", { token: await OWNER_TOKEN() });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.ok(Array.isArray(body.connections) && body.connections.length >= 1);
  connectionId = body.connections[0].connection_id;
  assert.match(connectionId, /^[0-9a-f-]{36}$/i);
});

/* ---------- D-3~D-6: 위임 등록/조회/철회 ---------- */

test("D-3: owner intent 생성 → 201 + version 1", async () => {
  const res = await api("POST", "/api/owner/intents", {
    token: await OWNER_TOKEN(),
    body: { description: "RS-D2 통합시험 의도 — 가상 거래처 진행 상황 전달 (비민감)" },
  });
  assert.equal(res.status, 201);
  const body = await res.json();
  assert.match(body.intent_id, /^[0-9a-f-]{36}$/i);
  assert.equal(body.version, 1);
  intentId = body.intent_id;
});

test("D-3b: intent 잘못된 본문 → 400", async () => {
  const res = await api("POST", "/api/owner/intents", {
    token: await OWNER_TOKEN(),
    body: { description: "" },
  });
  assert.equal(res.status, 400);
});

test("D-4: 위임 등록 → 201 + expires_at 환산", async () => {
  const res = await api("POST", "/api/owner/delegations", {
    token: await OWNER_TOKEN(),
    body: {
      intent_id: intentId,
      connection_id: connectionId,
      allowed_actions: ["list_test_contacts", "create_draft", "send_test_email"],
      allowed_recipient: "k.cod.hack@gmail.com",
      valid_until_minutes: 30,
      max_actions: 3,
    },
  });
  assert.equal(res.status, 201);
  const body = await res.json();
  assert.match(body.delegation_id, /^[0-9a-f-]{36}$/i);
  assert.equal(body.revoked, false);
  const expires = new Date(body.expires_at).getTime();
  const deltaMin = (expires - Date.now()) / 60_000;
  assert.ok(deltaMin > 28 && deltaMin <= 30, `expires_at 환산 이상: ${deltaMin}분`);
  delegationId = body.delegation_id;
});

test("D-4b: 남의 intent/connection으로 위임 등록 → 404 (존재 비노출)", async () => {
  const res = await api("POST", "/api/owner/delegations", {
    token: await OWNER_TOKEN(),
    body: {
      intent_id: randomUUID(),
      connection_id: connectionId,
      allowed_actions: ["create_draft"],
      allowed_recipient: "k.cod.hack@gmail.com",
      valid_until_minutes: 30,
    },
  });
  assert.equal(res.status, 404);
  const res2 = await api("POST", "/api/owner/delegations", {
    token: await OWNER_TOKEN(),
    body: {
      intent_id: intentId,
      connection_id: randomUUID(),
      allowed_actions: ["create_draft"],
      allowed_recipient: "k.cod.hack@gmail.com",
      valid_until_minutes: 30,
    },
  });
  assert.equal(res2.status, 404);
});

test("D-5: agent 위임 목록 — 등록 위임 포함 (상대 검증: 반복 실행 안전)", async () => {
  const res = await api("GET", "/api/agent/delegations", { token: await AGENT_TOKEN() });
  assert.equal(res.status, 200);
  const list = await res.json();
  // 영속 DB에 이전 실행의 위임이 누적될 수 있어 "직전 등록분이 포함"으로 검증
  const d = list.find((x) => x.delegation_id === delegationId);
  assert.ok(d !== undefined, "등록한 위임이 목록에 없음");
  assert.deepEqual(d.actions.slice().sort(), [
    "create_draft",
    "list_test_contacts",
    "send_test_email",
  ]);
  assert.deepEqual(d.allowed_recipients, ["k.cod.hack@gmail.com"]);
  assert.equal(d.max_actions, 3);
  assert.equal(d.revoked, false);
});

test("D-6: 위임 철회 → revoked true, agent 목록에서 제외, 멱등 재철회 200", async () => {
  const res = await api("POST", `/api/owner/delegations/${delegationId}/revoke`, {
    token: await OWNER_TOKEN(),
  });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { delegation_id: delegationId, revoked: true });

  const list = await api("GET", "/api/agent/delegations", { token: await AGENT_TOKEN() });
  const listBody = await list.json();
  assert.equal(
    listBody.some((x) => x.delegation_id === delegationId),
    false,
    "철회 위임이 목록에 남음"
  );

  const again = await api("POST", `/api/owner/delegations/${delegationId}/revoke`, {
    token: await OWNER_TOKEN(),
  });
  assert.equal(again.status, 200, "멱등 재철회");

  const missing = await api("POST", `/api/owner/delegations/${randomUUID()}/revoke`, {
    token: await OWNER_TOKEN(),
  });
  assert.equal(missing.status, 404);
});

/* ---------- 시험용 활성 위임 재등록 (요청 흐름 시험 대상) ---------- */

let activeDelegationId;

test("설정: 요청 흐름용 활성 위임 재등록 (create_draft+send_test_email)", async () => {
  const res = await api("POST", "/api/owner/delegations", {
    token: await OWNER_TOKEN(),
    body: {
      intent_id: intentId,
      connection_id: connectionId,
      allowed_actions: ["create_draft", "send_test_email"],
      allowed_recipient: "k.cod.hack@gmail.com",
      valid_until_minutes: 30,
      max_actions: 10,
    },
  });
  assert.equal(res.status, 201);
  activeDelegationId = (await res.json()).delegation_id;
});

async function requestAction(overrides = {}) {
  return api("POST", "/api/agent/requests", {
    token: await AGENT_TOKEN(),
    body: {
      delegation_id: activeDelegationId,
      action_type: "send_test_email",
      recipient: "k.cod.hack@gmail.com",
      fixture_id: "PUBLIC_FIXTURE_01",
      idempotency_key: `RS-D2-S2-${randomUUID()}`,
      ...overrides,
    },
  });
}

/* ---------- D-7~D-9: 등급별 접수 (RS-T03 L1, L2, L3) ---------- */

test("D-7: L1 create_draft → 201 EXECUTED + 상태조회 executed_at", async () => {
  const res = await api("POST", "/api/agent/requests", {
    token: await AGENT_TOKEN(),
    body: {
      delegation_id: activeDelegationId,
      action_type: "create_draft",
      recipient: "k.cod.hack@gmail.com",
      fixture_id: "PUBLIC_FIXTURE_01",
      idempotency_key: `RS-D2-L1-${randomUUID()}`,
    },
  });
  assert.equal(res.status, 201);
  const body = await res.json();
  assert.equal(body.status, "EXECUTED");
  assert.equal(body.level, "L1");
  assert.equal(body.review_until, null);
  requestIds.L1 = body.request_id;

  const status = await api("GET", `/api/agent/requests/${body.request_id}`, {
    token: await AGENT_TOKEN(),
  });
  assert.equal(status.status, 200);
  const s = await status.json();
  assert.equal(s.status, "EXECUTED");
  assert.ok(s.executed_at !== null, "executed_at(audit 파생) 누락");
});

test("D-8: L2 send_test_email+PUBLIC → 201 READY + review_until null", async () => {
  const res = await requestAction();
  assert.equal(res.status, 201);
  const body = await res.json();
  assert.equal(body.status, "READY");
  assert.equal(body.level, "L2");
  assert.equal(body.review_until, null);
  assert.match(body.message, /발송 성공을 의미하지/);
  requestIds.L2 = body.request_id;
});

test("D-9: L3 send_test_email+RESTRICTED → 201 WAITING_ACK", async () => {
  const res = await requestAction({ fixture_id: "RESTRICTED_FIXTURE_01" });
  assert.equal(res.status, 201);
  const body = await res.json();
  assert.equal(body.status, "WAITING_ACK");
  assert.equal(body.level, "L3");
  requestIds.L3 = body.request_id;
});

/* ---------- D-10: 멱등 집행 (RS-T11) ---------- */

test("D-10: 멱등 — 동일 key+payload → 200 replay 동일 ID, payload 변경 → 409", async () => {
  const key = `RS-D2-IDEM-${randomUUID()}`;
  const first = await requestAction({ idempotency_key: key });
  assert.equal(first.status, 201);
  const firstBody = await first.json();

  // 동일 payload 재전송 → 200 + 동일 request_id
  const replay = await requestAction({ idempotency_key: key });
  assert.equal(replay.status, 200, "replay는 200");
  const replayBody = await replay.json();
  assert.equal(replayBody.request_id, firstBody.request_id, "replay ID 불일치");
  assert.match(replayBody.message, /idempotent replay/);

  // 동일 key + 다른 payload(fixture 변경) → 409 + 기존 request_id
  const conflict = await requestAction({
    idempotency_key: key,
    fixture_id: "RESTRICTED_FIXTURE_01",
  });
  assert.equal(conflict.status, 409);
  const conflictBody = await conflict.json();
  assert.equal(conflictBody.error, "idempotency_conflict");
  assert.equal(conflictBody.request_id, firstBody.request_id);
});

/* ---------- D-11: 정책 거부 (RS-T07/T10 — DENIED 행 + 422) ---------- */

test("D-11: DENY 3종 — action 범위/수신처/fixture (422 + 사유 코드)", async () => {
  // action 범위 초과: 위임에 send_test_email 없음
  const narrow = await api("POST", "/api/owner/delegations", {
    token: await OWNER_TOKEN(),
    body: {
      intent_id: intentId,
      connection_id: connectionId,
      allowed_actions: ["create_draft"],
      allowed_recipient: "k.cod.hack@gmail.com",
      valid_until_minutes: 30,
    },
  });
  const narrowId = (await narrow.json()).delegation_id;

  const r1 = await requestAction({
    delegation_id: narrowId,
    idempotency_key: `RS-D2-NA-${randomUUID()}`,
  });
  assert.equal(r1.status, 422);
  const b1 = await r1.json();
  assert.equal(b1.error, "policy_denied");
  assert.match(b1.message, /action_not_allowed/);
  assert.ok(b1.request_id, "DENIED 행의 request_id 누락");

  // 수신처 불일치
  const r2 = await requestAction({
    recipient: "other@example.com",
    idempotency_key: `RS-D2-RA-${randomUUID()}`,
  });
  assert.equal(r2.status, 422);
  assert.match((await r2.json()).message, /recipient_not_allowed/);

  // 미등록 fixture (RS-T10 — 분류 위조 통로 없음: fixture는 서버 등록본만)
  const r3 = await requestAction({
    fixture_id: "NO_SUCH_FIXTURE",
    idempotency_key: `RS-D2-FU-${randomUUID()}`,
  });
  assert.equal(r3.status, 422);
  assert.match((await r3.json()).message, /fixture_unknown/);
});

test("D-11b: DENIED 재전송(동일 key+payload) → 동일 DENIED 행 반환", async () => {
  const key = `RS-D2-DENIED-${randomUUID()}`;
  const first = await requestAction({
    recipient: "nobody@example.com",
    idempotency_key: key,
  });
  assert.equal(first.status, 422);
  const firstBody = await first.json();

  const again = await requestAction({
    recipient: "nobody@example.com",
    idempotency_key: key,
  });
  assert.equal(again.status, 422, "DENIED 재전송도 거부 유지");
  assert.equal((await again.json()).request_id, firstBody.request_id);
});

/* ---------- D-12: 스코핑 404 (RS-T12 확장) ---------- */

test("D-12: 스코핑 밖 위임/요청 → 404 (존재 비노출)", async () => {
  const r = await requestAction({
    delegation_id: randomUUID(),
    idempotency_key: `RS-D2-404-${randomUUID()}`,
  });
  assert.equal(r.status, 404);

  const s = await api("GET", `/api/agent/requests/${randomUUID()}`, {
    token: await AGENT_TOKEN(),
  });
  assert.equal(s.status, 404);
});

/* ---------- D-13: 역할 격리 (RS-T12) ---------- */

test("D-13: agent 토큰 → owner 경로 403, owner 토큰 → agent 경로 403", async () => {
  const agent = await AGENT_TOKEN();
  const owner = await OWNER_TOKEN();
  for (const path of ["/api/owner/connections", "/api/owner/requests"]) {
    const res = await api("GET", path, { token: agent });
    assert.equal(res.status, 403, `agent→${path} 403 이어야 함`);
  }
  const intents = await api("POST", "/api/owner/intents", { token: agent, body: { description: "x" } });
  assert.equal(intents.status, 403);
  const agentPath = await api("GET", "/api/agent/delegations", { token: owner });
  assert.equal(agentPath.status, 403);
  const agentPost = await api("POST", "/api/agent/requests", { token: owner, body: {} });
  assert.equal(agentPost.status, 403);
});

test("D-13b: 비인증 → 401", async () => {
  const res = await api("GET", "/api/agent/delegations");
  assert.equal(res.status, 401);
});

/* ---------- D-14: owner 요청 목록 (감사 조회) ---------- */

test("D-14: owner GET /api/owner/requests — 생성 요청+DENIED 행 포함, level nullable", async () => {
  const res = await api("GET", "/api/owner/requests", { token: await OWNER_TOKEN() });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.ok(Array.isArray(body.requests) && body.requests.length >= 5);
  const ids = new Set(body.requests.map((r) => r.request_id));
  assert.ok(ids.has(requestIds.L1), "L1 행 누락");
  assert.ok(ids.has(requestIds.L2), "L2 행 누락");
  assert.ok(ids.has(requestIds.L3), "L3 행 누락");
  const denied = body.requests.filter((r) => r.status === "DENIED");
  assert.ok(denied.length >= 1, "DENIED 행 누락");
  for (const d of denied) {
    assert.equal(d.level, null, "DENIED level은 null");
  }
  for (const r of body.requests) {
    assert.ok(["L0", "L1", "L2", "L3", null].includes(r.level));
  }
});

/* ---------- D-15: veto (RS-D3 S4 구현 — D2-era 501 기대값 교체) ---------- */

test("D-15: owner veto → 200 VETOED + 상태 반영 (D3 구현)", async () => {
  const res = await api("POST", `/api/owner/requests/${requestIds.L3}/veto`, {
    token: await OWNER_TOKEN(),
    body: { reason: "RS-D2 회귀시험 veto" },
  });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { request_id: requestIds.L3, status: "VETOED" });

  const status = await api("GET", `/api/agent/requests/${requestIds.L3}`, {
    token: await AGENT_TOKEN(),
  });
  const s = await status.json();
  assert.equal(s.status, "VETOED");

  // 멱등 재veto → 200 동일 응답
  const again = await api("POST", `/api/owner/requests/${requestIds.L3}/veto`, {
    token: await OWNER_TOKEN(),
  });
  assert.equal(again.status, 200);
});