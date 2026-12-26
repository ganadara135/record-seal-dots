/**
 * RS-D4 S1 Owner 읽기 API 통합 시험 (세부 계획서 §6 — OP-1~OP-8).
 *
 * 실행 (compose 네트워크 안, repo 마운트):
 *   docker compose -p rs-dots-poc run --rm --env-file .env \
 *     -v "<저장소 경로>:/work" -w /work \
 *     -e RS_TEST_API_URL=http://api:8787 \
 *     -e RS_TEST_TOKEN_URL=http://keycloak:8080/realms/rs-d0/protocol/openid-connect/token \
 *     api node --test tests/integration/owner-portal.test.mjs
 *
 * 필요 환경 변수: RS_TEST_CLIENT_SECRET (delegation.test.mjs와 동일 규칙)
 *
 * 세분화(계획서 §6 대비): action_hash "DB 값 일치" 단정은 HTTP 전용 유지 —
 *  ① 형식(64 hex) ② receipt.action_hash == detail.action_hash 교차 대조(L3)
 *  ③ 독립 재계산은 tools/d2-verify.mjs(S4/E2E에서 request_id로 실행).
 *  하네스 pg 접근(l3-execution 결정 D-8)은 이 파일에서 불필요 — 의존 최소화.
 *
 * 상대 검증(직전 등록분 포함)으로 반복 실행 안전 — idempotency_key 매 실행 고유.
 * main api의 worker가 L2 실행/L3 ACK를 실제 처리(1s tick) — 폴링 수렴 대기.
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
const RECIPIENT = "k.cod.hack@gmail.com";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HEX64_RE = /^[0-9a-f]{64}$/i;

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

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Owner 상세 폴링 — worker tick(1s) 수렴 대기. */
async function waitDetail(requestId, allowed, timeoutMs = 25000) {
  const deadline = Date.now() + timeoutMs;
  let last = "(none)";
  const ot = await OWNER_TOKEN();
  while (Date.now() < deadline) {
    const res = await api("GET", `/api/owner/requests/${requestId}`, { token: ot });
    if (res.ok) {
      const detail = await res.json();
      last = detail.status;
      if (allowed.includes(last)) {
        return detail;
      }
    } else {
      last = `http${res.status}`;
    }
    await sleep(400);
  }
  throw new Error(`상태 수렴 시간 초과: 기대=${allowed.join("/")} 최종=${last}`);
}

/** 시험별 독립 위임 생성 (delegation.test.mjs 패턴 — 공용 위임 오염 방지). */
async function createDelegation(description) {
  const ot = await OWNER_TOKEN();
  const conns = await api("GET", "/api/owner/connections", { token: ot });
  assert.equal(conns.status, 200);
  const connBody = await conns.json();
  assert.ok(connBody.connections.length >= 1, "연결 없음 — agent 호출 먼저 필요");
  const intent = await api("POST", "/api/owner/intents", {
    token: ot,
    body: { description },
  });
  assert.equal(intent.status, 201);
  const intentBody = await intent.json();
  const del = await api("POST", "/api/owner/delegations", {
    token: ot,
    body: {
      intent_id: intentBody.intent_id,
      connection_id: connBody.connections[0].connection_id,
      allowed_actions: ["create_draft", "send_test_email"],
      allowed_recipient: RECIPIENT,
      valid_until_minutes: 30,
      max_actions: 3,
    },
  });
  assert.equal(del.status, 201);
  return (await del.json()).delegation_id;
}

/** Agent 토큰으로 요청 등록 (POST /api/agent/requests — MCP 도구와 동일 흐름). */
async function createRequest(delegationId, actionType, fixtureId) {
  const res = await api("POST", "/api/agent/requests", {
    token: await AGENT_TOKEN(),
    body: {
      delegation_id: delegationId,
      action_type: actionType,
      recipient: RECIPIENT,
      fixture_id: fixtureId,
      idempotency_key: `RS-D4-OP-${randomUUID()}`,
    },
  });
  assert.ok(res.status === 201 || res.status === 200, `요청 등록 실패: ${res.status}`);
  return (await res.json()).request_id;
}

let connectionId;

test.before(() => {
  assert.ok(CLIENT_SECRET, "RS_TEST_CLIENT_SECRET 이 필요합니다");
});

/* ---------- OP-1: 연결 확보 (상대 검증 기준) ---------- */

test("OP-1: owner 토큰 → GET /api/owner/connections 200 + connection_id 확보", async () => {
  const res = await api("GET", "/api/owner/connections", { token: await OWNER_TOKEN() });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.ok(Array.isArray(body.connections) && body.connections.length >= 1);
  connectionId = body.connections[0].connection_id;
  assert.match(connectionId, UUID_RE);
});

/* ---------- OP-2/3: 위임 목록 (intent 조인, 철회 포함) ---------- */

let activeDelegationId;

test("OP-2: 위임 등록 → GET /api/owner/delegations에 목록 행 (intent_description 조인)", async () => {
  activeDelegationId = await createDelegation("RS-D4 OP 시험 의도 — 가상 거래처 진행 상황 전달 (비민감)");
  const res = await api("GET", "/api/owner/delegations", { token: await OWNER_TOKEN() });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.ok(Array.isArray(body.delegations));
  const row = body.delegations.find((d) => d.delegation_id === activeDelegationId);
  assert.ok(row !== undefined, "등록한 위임이 목록에 없음");
  assert.match(row.intent_description, /RS-D4 OP 시험 의도/);
  assert.deepEqual(row.actions, ["create_draft", "send_test_email"]);
  assert.deepEqual(row.allowed_recipients, [RECIPIENT]);
  assert.equal(row.revoked, false);
  assert.equal(row.max_actions, 3);
  assert.ok(!Number.isNaN(Date.parse(row.valid_until)), "valid_until ISO 아님");
  assert.ok(!Number.isNaN(Date.parse(row.created_at)), "created_at ISO 아님");
});

test("OP-3: 철회한 위임도 목록에 포함 (revoked=true — 감사 열람, PLAN §7 화면 1)", async () => {
  const revokedId = await createDelegation("RS-D4 OP 철회 시험 의도 (비민감)");
  const revoke = await api("POST", `/api/owner/delegations/${revokedId}/revoke`, {
    token: await OWNER_TOKEN(),
  });
  assert.equal(revoke.status, 200);
  const res = await api("GET", "/api/owner/delegations", { token: await OWNER_TOKEN() });
  assert.equal(res.status, 200);
  const body = await res.json();
  const row = body.delegations.find((d) => d.delegation_id === revokedId);
  assert.ok(row !== undefined, "철회한 위임이 목록에서 사라짐 — 감사 열람 요건 위반");
  assert.equal(row.revoked, true);
});

/* ---------- OP-4: L1 상세 (감사 체인, executed_at, receipt 404) ---------- */

let l1RequestId;

test("OP-4: L1(create_draft) 상세 — action_hash 형식, 감사 체인, executed_at", async () => {
  const delegationId = await createDelegation("RS-D4 OP L1 초안 의도 (비민감)");
  l1RequestId = await createRequest(delegationId, "create_draft", "PUBLIC_FIXTURE_01");

  const res = await api("GET", `/api/owner/requests/${l1RequestId}`, { token: await OWNER_TOKEN() });
  assert.equal(res.status, 200);
  const d = await res.json();
  assert.equal(d.request_id, l1RequestId);
  assert.equal(d.action_type, "create_draft");
  assert.equal(d.target, RECIPIENT);
  assert.equal(d.fixture_id, "PUBLIC_FIXTURE_01");
  assert.equal(d.fixture_classification, "PUBLIC");
  assert.equal(d.level, "L1");
  assert.equal(d.status, "EXECUTED");
  assert.equal(d.policy_version, "rs-policy-v1");
  assert.match(d.action_hash, HEX64_RE, "action_hash 64hex 아님");
  assert.match(d.input_hash ?? "", HEX64_RE, "input_hash 64hex 아님");
  assert.ok(typeof d.executed_at === "string" && !Number.isNaN(Date.parse(d.executed_at)),
    "executed_at 파생 실패 (draft_executed)");
  // L1 감사 이벤트는 draft_executed 1건 (요청 생성 이벤트 없음 — createRequestFlow)
  assert.ok(Array.isArray(d.audit_events) && d.audit_events.length >= 1,
    "감사 이벤트 부족 (draft_executed)");
  // 체인 연결 — 첫 행 prev_digest null, 이후 행은 직전 digest와 일치
  assert.equal(d.audit_events[0].prev_digest, null);
  for (let i = 1; i < d.audit_events.length; i += 1) {
    assert.equal(d.audit_events[i].prev_digest, d.audit_events[i - 1].digest,
      `감사 체인 단절 at ${i}`);
  }
  const types = d.audit_events.map((e) => e.event_type);
  assert.ok(types.includes("draft_executed"), `draft_executed 없음: ${types}`);
  assert.equal(d.delivery, null, "L1은 delivery 없음");
  assert.equal(d.receipt, null, "L1은 receipt 없음");

  // receipt 없음 → 404
  const rc = await api("GET", `/api/owner/requests/${l1RequestId}/receipt`, { token: await OWNER_TOKEN() });
  assert.equal(rc.status, 404);
});

/* ---------- OP-5: L2 상세 (worker 실행 → delivery) ---------- */

let l2RequestId;

test("OP-5: L2(send+PUBLIC) 실행 수렴 → delivery(message_id/result/transport_mode)", async () => {
  const delegationId = await createDelegation("RS-D4 OP L2 발송 의도 (비민감 fixture)");
  l2RequestId = await createRequest(delegationId, "send_test_email", "PUBLIC_FIXTURE_01");

  const d = await waitDetail(l2RequestId, ["EXECUTED", "DELIVERY_UNKNOWN", "FAILED"]);
  assert.equal(d.status, "EXECUTED", `L2 실행 실패: ${d.status}`);
  assert.equal(d.level, "L2");
  assert.ok(d.delivery !== null, "delivery 행 없음");
  assert.match(d.delivery.message_id, /^<.+@record-seal\.test>$/, "Message-ID 형식");
  assert.equal(d.delivery.target, RECIPIENT);
  assert.equal(d.delivery.result, "accepted");
  assert.equal(d.delivery.transport_mode, "TEST_DOUBLE");
  assert.ok(typeof d.delivery.claimed_at === "string" && !Number.isNaN(Date.parse(d.delivery.claimed_at)));
  assert.ok(typeof d.delivery.accepted_at === "string" && !Number.isNaN(Date.parse(d.delivery.accepted_at)));
  assert.ok(typeof d.executed_at === "string" && !Number.isNaN(Date.parse(d.executed_at)),
    "executed_at 파생 실패 (send_accepted)");
  const types = d.audit_events.map((e) => e.event_type);
  assert.ok(types.includes("pre_recorded") && types.includes("send_accepted"),
    `audit 기대 이벤트 없음: ${types}`);
  assert.equal(d.receipt, null, "L2는 witness receipt 없음");
});

/* ---------- OP-6: L3 상세 (receipt) + veto ---------- */

let l3RequestId;

test("OP-6: L3(send+RESTRICTED) ACK 수렴 → receipt 대조 + veto → VETOED", async () => {
  const delegationId = await createDelegation("RS-D4 OP L3 검토 의도 (제한 fixture)");
  l3RequestId = await createRequest(delegationId, "send_test_email", "RESTRICTED_FIXTURE_01");

  // witness ACK 펌프(1s tick) → REVIEW_WINDOW 수렴 대기 — receipt 등록과
  // 동시 전이이므로 REVIEW_WINDOW만 허용하면 receipt 경로가 결정론적으로 검증된다.
  // (검토창 60초 내 veto 진행 — READY 경합 없음)
  const d = await waitDetail(l3RequestId, ["REVIEW_WINDOW"]);
  assert.equal(d.status, "REVIEW_WINDOW");
  assert.equal(d.level, "L3");
  assert.equal(d.fixture_classification, "RESTRICTED_FIXTURE");

  // receipt 대조 — witness가 서명한 action_hash == 요청 스냅샷 hash
  assert.ok(d.receipt !== null, "REVIEW_WINDOW인데 receipt 요약 없음");
  assert.ok(typeof d.receipt.witness_id === "string" && d.receipt.witness_id.length > 0);
  assert.equal(d.receipt.action_hash, d.action_hash, "receipt action_hash 불일치");
  assert.ok(!Number.isNaN(Date.parse(d.receipt.signed_at)));
  assert.ok(typeof d.review_until === "string" && !Number.isNaN(Date.parse(d.review_until)),
    "review_until 미설정");

  // receipt 다운로드 원본 — witness-verify CLI 입력 호환
  const rc = await api("GET", `/api/owner/requests/${l3RequestId}/receipt`, { token: await OWNER_TOKEN() });
  assert.equal(rc.status, 200);
  const receipt = await rc.json();
  assert.equal(receipt.request_id, l3RequestId);
  assert.equal(receipt.action_hash, d.action_hash);
  assert.equal(receipt.witness_id, d.receipt.witness_id);
  assert.ok(typeof receipt.signature === "string" && receipt.signature.length > 0,
    "signature 비어있음");

  // veto — 검토시간 중 거부 (PLAN §10.4 D5 시연 경로)
  const veto = await api("POST", `/api/owner/requests/${l3RequestId}/veto`, {
    token: await OWNER_TOKEN(),
    body: { reason: "RS-D4 OP 시험 veto" },
  });
  assert.equal(veto.status, 200, `veto 실패: ${veto.status}`);
  const vetoBody = await veto.json();
  assert.equal(vetoBody.status, "VETOED");

  const after = await api("GET", `/api/owner/requests/${l3RequestId}`, { token: await OWNER_TOKEN() });
  assert.equal(after.status, 200);
  const afterDetail = await after.json();
  assert.equal(afterDetail.status, "VETOED");
  const vetoEvent = afterDetail.audit_events.find((e) => e.event_type === "veto_committed");
  assert.ok(vetoEvent !== undefined, "veto_committed 감사 이벤트 없음");
  assert.ok(vetoEvent.details !== null && vetoEvent.details.includes("RS-D4 OP 시험 veto"),
    "veto reason.details 미보관");
  // receipt는 veto 후에도 증거로 보존 (발송권 미선점 — receipt 대조는 유효)
  assert.ok(afterDetail.receipt !== null, "veto 후 receipt 요약 소실");
});

/* ---------- OP-7: 스코핑/권한 ---------- */

test("OP-7: 랜덤 UUID 404, 잘못된 UUID 400, agent 토큰 403 (읽기 3종)", async () => {
  const ot = await OWNER_TOKEN();
  const at = await AGENT_TOKEN();
  const rand = randomUUID();

  // 존재 비노출 — 스코핑 밖/미존재는 404
  for (const path of [`/api/owner/requests/${rand}`, `/api/owner/requests/${rand}/receipt`]) {
    const res = await api("GET", path, { token: ot });
    assert.equal(res.status, 404, `${path} → ${res.status}`);
  }
  // 잘못된 UUID 형식 → 400
  for (const path of ["/api/owner/requests/not-a-uuid", "/api/owner/requests/not-a-uuid/receipt"]) {
    const res = await api("GET", path, { token: ot });
    assert.equal(res.status, 400, `${path} → ${res.status}`);
  }
  // Agent 토큰 거부 — Owner API는 rs.owner 전용 (ADR-003 불변식 2, I-3 확장)
  for (const path of [
    "/api/owner/delegations",
    `/api/owner/requests/${l1RequestId}`,
    `/api/owner/requests/${l1RequestId}/receipt`,
  ]) {
    const res = await api("GET", path, { token: at });
    assert.equal(res.status, 403, `${path} → ${res.status}`);
  }
});

/* ---------- OP-8: 기존 목록 엔드포인트 회귀 + 상대 검증 ---------- */

test("OP-8: GET /api/owner/requests — 신규 요청 3건 모두 포함 (회귀)", async () => {
  const res = await api("GET", "/api/owner/requests", { token: await OWNER_TOKEN() });
  assert.equal(res.status, 200);
  const body = await res.json();
  const ids = new Set(body.requests.map((r) => r.request_id));
  for (const [name, id] of [["L1", l1RequestId], ["L2", l2RequestId], ["L3", l3RequestId]]) {
    assert.ok(id !== undefined && ids.has(id), `${name} 요청이 목록에 없음`);
  }
});