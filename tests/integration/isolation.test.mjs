/**
 * RS-D4 S3 이원화 격리 통합 시험 (계획서 §4.6 — D2 이관 메모 이행).
 *
 * 실행 (compose 네트워크 안, repo 마운트):
 *   docker compose -p rs-dots-poc run --rm -v "<저장소 경로>:/work" -w /work \
 *     -e RS_TEST_API_URL=http://api:8787 \
 *     -e RS_TEST_TOKEN_URL=http://keycloak:8080/realms/rs-d0/protocol/openid-connect/token \
 *     api node --test tests/integration/isolation.test.mjs
 *
 * 전제: .env의 RS_SECOND_CLIENT_SECRET (rs-second-client 시크릿 — 사용자가 직접
 * 생성, OpenCode 열람 안 함). 스택 재시작(kc-bootstrap)으로 클라이언트 생성 필요.
 * 미설정 시 test.before에서 명확히 실패한다 (결정론적 게이트 — skip 아님).
 *
 * 이원 principal: A = rs-test-client, B = rs-second-client (서로 다른 sub →
 * 다른 principal/connection). D2 한계("단일 서비스 계정으로 이원 재현 불가")의
 * 결정론적 해소 — B가 A의 리소스에 404(존재 비노출) + 양수 통제(자기 데이터 200).
 *
 * 상대 검증(직전 등록분 포함)으로 반복 실행 안전 — idempotency_key 매 실행 고유.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

const API = process.env.RS_TEST_API_URL ?? "http://api:8787";
const TOKEN_URL =
  process.env.RS_TEST_TOKEN_URL ??
  "http://keycloak:8080/realms/rs-d0/protocol/openid-connect/token";
const CLIENT_A = process.env.RS_TEST_CLIENT_ID ?? "rs-test-client";
const SECRET_A = process.env.RS_TEST_CLIENT_SECRET;
const CLIENT_B = "rs-second-client";
const SECRET_B = process.env.RS_SECOND_CLIENT_SECRET;
const RECIPIENT = "k.cod.hack@gmail.com";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const tokenCache = new Map();

async function tokenFor(clientId, clientSecret, scopes) {
  const key = `${clientId}|${scopes}`;
  const cached = tokenCache.get(key);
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
      client_id: clientId,
      client_secret: clientSecret ?? "",
      scope: scopes,
    }),
  });
  const body = await res.json().catch(() => ({}));
  assert.ok(
    res.ok && typeof body.access_token === "string",
    `토큰 발급 실패 (${clientId}, scope=${scopes}): ${res.status}`
  );
  tokenCache.set(key, body.access_token);
  return body.access_token;
}

/** A = rs-test-client (기존 principal), B = rs-second-client (제2 principal). */
const A = {
  agent: () => tokenFor(CLIENT_A, SECRET_A, "rs.tools.read rs.tools.write"),
  owner: () => tokenFor(CLIENT_A, SECRET_A, "rs.owner"),
};
const B = {
  agent: () => tokenFor(CLIENT_B, SECRET_B, "rs.tools.read rs.tools.write"),
  owner: () => tokenFor(CLIENT_B, SECRET_B, "rs.owner"),
};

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

test.before(() => {
  assert.ok(SECRET_A, "RS_TEST_CLIENT_SECRET 이 필요합니다");
  assert.ok(
    SECRET_B,
    "RS_SECOND_CLIENT_SECRET 이 필요합니다 — .env에 추가(사용자 직접 생성) 후 스택 재시작(kc-bootstrap)으로 rs-second-client 생성"
  );
});

let connectionA;
let connectionB;
let intentA;
let delegationA;
let requestA;
let requestB;

/* ---------- ISO-1: 양 principal 연결 lazy 생성 + 분리 확인 ---------- */

test("ISO-1: A/B 연결 lazy 생성 — connection_id 서로 다름 (sub 분리)", async () => {
  for (const side of [A, B]) {
    const res = await api("GET", "/api/agent/delegations", { token: await side.agent() });
    assert.equal(res.status, 200, "agent delegations 200 아님 (연결 lazy 생성 실패)");
  }
  const connA = await api("GET", "/api/owner/connections", { token: await A.owner() });
  assert.equal(connA.status, 200);
  const connBodyA = await connA.json();
  assert.ok(connBodyA.connections.length >= 1);
  connectionA = connBodyA.connections[0].connection_id;

  const connB = await api("GET", "/api/owner/connections", { token: await B.owner() });
  assert.equal(connB.status, 200);
  const connBodyB = await connB.json();
  assert.ok(connBodyB.connections.length >= 1);
  connectionB = connBodyB.connections[0].connection_id;

  assert.match(connectionA, UUID_RE);
  assert.match(connectionB, UUID_RE);
  assert.notEqual(connectionA, connectionB, "양 principal의 연결이 동일 — sub 분리 실패");
});

/* ---------- ISO-2: A의 긍정 데이터 (위임 + L1 요청) ---------- */

test("ISO-2: A 위임 등록 + L1 요청 생성 (격리 시험용 긍정 데이터)", async () => {
  const intent = await api("POST", "/api/owner/intents", {
    token: await A.owner(),
    body: { description: "RS-D4 ISO 시험 의도 A (비민감 fixture)" },
  });
  assert.equal(intent.status, 201);
  intentA = (await intent.json()).intent_id;

  const del = await api("POST", "/api/owner/delegations", {
    token: await A.owner(),
    body: {
      intent_id: intentA,
      connection_id: connectionA,
      allowed_actions: ["create_draft", "send_test_email"],
      allowed_recipient: RECIPIENT,
      valid_until_minutes: 30,
      max_actions: 3,
    },
  });
  assert.equal(del.status, 201);
  delegationA = (await del.json()).delegation_id;

  const req = await api("POST", "/api/agent/requests", {
    token: await A.agent(),
    body: {
      delegation_id: delegationA,
      action_type: "create_draft",
      recipient: RECIPIENT,
      fixture_id: "PUBLIC_FIXTURE_01",
      idempotency_key: `RS-D4-ISO-A-${randomUUID()}`,
    },
  });
  assert.equal(req.status, 201);
  const reqBody = await req.json();
  requestA = reqBody.request_id;
  assert.equal(reqBody.status, "EXECUTED", "L1은 즉시 EXECUTED");
});

/* ---------- ISO-3: B 목록 — A 리소스 비노출 ---------- */

test("ISO-3: B 위임/요청 목록에 A의 리소스 없음 (principal 스코핑)", async () => {
  const del = await api("GET", "/api/owner/delegations", { token: await B.owner() });
  assert.equal(del.status, 200);
  const delBody = await del.json();
  const leakedDel = delBody.delegations.find((d) => d.delegation_id === delegationA);
  assert.equal(leakedDel, undefined, "B가 A의 위임을 조회 — 격리 실패");

  const req = await api("GET", "/api/owner/requests", { token: await B.owner() });
  assert.equal(req.status, 200);
  const reqBody = await req.json();
  const leakedReq = reqBody.requests.find((r) => r.request_id === requestA);
  assert.equal(leakedReq, undefined, "B가 A의 요청을 조회 — 격리 실패");
});

/* ---------- ISO-4~6: B의 A 리소스 직접 접근 전부 404 ---------- */

test("ISO-4: B가 A의 intent/connection으로 위임 등록 → 404", async () => {
  const res = await api("POST", "/api/owner/delegations", {
    token: await B.owner(),
    body: {
      intent_id: intentA,
      connection_id: connectionA,
      allowed_actions: ["create_draft"],
      allowed_recipient: RECIPIENT,
      valid_until_minutes: 30,
    },
  });
  assert.equal(res.status, 404, "존재 비노출 404 아님");
});

test("ISO-5: B의 A 요청 상세/receipt/veto 접근 → 전부 404 + A 데이터 온전", async () => {
  const ot = await B.owner();
  const detail = await api("GET", `/api/owner/requests/${requestA}`, { token: ot });
  assert.equal(detail.status, 404, "상세 404 아님");
  const receipt = await api("GET", `/api/owner/requests/${requestA}/receipt`, { token: ot });
  assert.equal(receipt.status, 404, "receipt 404 아님");
  const veto = await api("POST", `/api/owner/requests/${requestA}/veto`, {
    token: ot,
    body: { reason: "RS-D4 ISO-5 침입 시도" },
  });
  assert.equal(veto.status, 404, "veto 404 아님");

  // A 본인 접근은 계속 200 — B의 시도가 A 데이터에 영향 없음
  const own = await api("GET", `/api/owner/requests/${requestA}`, { token: await A.owner() });
  assert.equal(own.status, 200);
  const ownBody = await own.json();
  assert.equal(ownBody.status, "EXECUTED", "A 요청 상태 변경됨 (veto 유출?)");
});

test("ISO-6: B agent 토큰으로 A 요청 조회 → 404 (connection 스코핑)", async () => {
  const res = await api("GET", `/api/agent/requests/${requestA}`, { token: await B.agent() });
  assert.equal(res.status, 404);
});

/* ---------- ISO-7/8: 양수 통제 — 각자 자기 데이터 200 ---------- */

test("ISO-7: B 긍정 통제 — B 위임 등록 → B 요청 → B 상세 200", async () => {
  const intent = await api("POST", "/api/owner/intents", {
    token: await B.owner(),
    body: { description: "RS-D4 ISO 시험 의도 B (비민감 fixture)" },
  });
  assert.equal(intent.status, 201);
  const intentB = (await intent.json()).intent_id;

  const del = await api("POST", "/api/owner/delegations", {
    token: await B.owner(),
    body: {
      intent_id: intentB,
      connection_id: connectionB,
      allowed_actions: ["create_draft"],
      allowed_recipient: RECIPIENT,
      valid_until_minutes: 30,
    },
  });
  assert.equal(del.status, 201);
  const delegationB = (await del.json()).delegation_id;

  const req = await api("POST", "/api/agent/requests", {
    token: await B.agent(),
    body: {
      delegation_id: delegationB,
      action_type: "create_draft",
      recipient: RECIPIENT,
      fixture_id: "PUBLIC_FIXTURE_01",
      idempotency_key: `RS-D4-ISO-B-${randomUUID()}`,
    },
  });
  assert.equal(req.status, 201);
  requestB = (await req.json()).request_id;

  const detail = await api("GET", `/api/owner/requests/${requestB}`, { token: await B.owner() });
  assert.equal(detail.status, 200);
  const body = await detail.json();
  assert.equal(body.request_id, requestB);
  assert.equal(body.status, "EXECUTED");
});

test("ISO-8: A 긍정 통제 — A 자기 상세 200 (ISO-2 데이터 유지)", async () => {
  const res = await api("GET", `/api/owner/requests/${requestA}`, { token: await A.owner() });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.request_id, requestA);
  assert.equal(body.action_type, "create_draft");
  assert.equal(body.level, "L1");
});