/**
 * RS-D3 S2 Witness 서비스 통합 시험 (계획서 §6 S2 게이트).
 *
 * 실행 (compose 네트워크 안, api 이미지의 env 상속 — WITNESS_INTERNAL_URL/SECRET):
 *   docker compose -p rs-dots-poc run --rm \
 *     -v "<저장소 경로>:/work" \
 *     --entrypoint sh api -c \
 *     "mkdir -p /tmp/wtests && cp /work/tests/integration/witness.test.mjs /tmp/wtests/ && ln -sfn /app/node_modules /tmp/node_modules && node --test /tmp/wtests/witness.test.mjs"
 *
 * ⚠️ 실행 위치 주의: 이 시험만 @rs-dots/core를 import한다. 호스트 마운트
 *   (/work)의 node_modules는 Windows 워크스페이스 junction이 컨테이너에서
 *   해석되지 않으므로, 이미지의 /app 심링크를 /tmp/node_modules로 링크해
 *   /tmp에서 실행한다 (/app은 node 사용자 쓰기 불가).
 *   다른 통합시험(db/auth/delegation/mcp-tools)은 node 내장 모듈만 사용해
 *   기존 방식(/work에서 직접 실행)을 유지한다.
 *
 * 검증: healthz/공개키, 내부 인증(401), ACK 멱등(동일 receipt 재반환),
 * 불변식(같은 request_id 다른 action_hash → 409), 본문 검증(400),
 * records 조회(인증/404), receipt 서명 검증(core 동일 스키마).
 *
 * 주석: witness는 api DB와 무관하게 독립 동작한다(독립 기록 보관소 —
 * PLAN §5.2). request_id는 실행마다 randomUUID로 생성해 영속 볼륨의
 * 이전 기록과 충돌하지 않는다.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

/**
 * core import는 선택 사항 — /work 직접 실행(Windows junction 해석 실패)에서는
 * 모듈해상이 불가하므로 서명 검증 2건만 skip된다(문서화한 /tmp 실행 방식에서는
 * 정상 검증). 나머지 시험은 node 내장 모듈만 사용한다.
 */
let verifyReceiptSignature;
try {
  ({ verifyReceiptSignature } = await import("@rs-dots/core"));
} catch {
  verifyReceiptSignature = undefined;
}
const SKIP_NO_CORE = verifyReceiptSignature === undefined
  ? "@rs-dots/core 해석 불가 — 문서화된 /tmp 실행 방식으로 재실행 필요"
  : false;

const WITNESS = process.env.WITNESS_INTERNAL_URL ?? "http://witness:8090";
const SECRET = process.env.WITNESS_INTERNAL_SECRET ?? "";
const AUTH = { authorization: `Bearer ${SECRET}` };

const FAKE_HASH = "a".repeat(64);
const OTHER_HASH = "b".repeat(64);

function preRecord(overrides = {}) {
  return {
    request_id: randomUUID(),
    action_type: "send_test_email",
    target: "k.cod.hack@gmail.com",
    fixture_id: "PUBLIC_FIXTURE_01",
    fixture_digest: FAKE_HASH,
    action_hash: FAKE_HASH,
    policy_version: "rs-policy-v1",
    delegation_id: randomUUID(),
    ...overrides,
  };
}

test.before(() => {
  assert.ok(SECRET !== "", "WITNESS_INTERNAL_SECRET 이 필요합니다 (.env — 계획서 §4.9)");
});

/* ---------- W-1: 공개 엔드포인트 ---------- */

test("W-1: /healthz 공개 200 — 상태만 (내부정보 미노출)", async () => {
  const res = await fetch(`${WITNESS}/healthz`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.status, "ok");
  assert.equal(body.service, "record-seal-witness");
  assert.equal(body.public_key, undefined);
  assert.equal(body.private_key, undefined);
});

test("W-1b: /public-key 공개 — ed25519 PEM spki", async () => {
  const res = await fetch(`${WITNESS}/public-key`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.algorithm, "ed25519");
  assert.match(body.public_key, /-----BEGIN PUBLIC KEY-----/);
  assert.match(body.witness_id, /^[0-9a-f-]{36}$/i);
});

/* ---------- W-2: 내부 인증 ---------- */

test("W-2: 시크릿 없이 /ack·/records → 401", async () => {
  const ack = await fetch(`${WITNESS}/ack`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(preRecord()),
  });
  assert.equal(ack.status, 401);
  const rec = await fetch(`${WITNESS}/records/${randomUUID()}`);
  assert.equal(rec.status, 401);
  const wrong = await fetch(`${WITNESS}/ack`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer wrong-secret" },
    body: JSON.stringify(preRecord()),
  });
  assert.equal(wrong.status, 401);
});

/* ---------- W-3: ACK + 서명 검증 + 멱등 ---------- */

test("W-3: /ack → 201 receipt + Ed25519 서명 검증 (core 동일 스키마)", { skip: SKIP_NO_CORE }, async () => {
  const record = preRecord();
  const res = await fetch(`${WITNESS}/ack`, {
    method: "POST",
    headers: { "content-type": "application/json", ...AUTH },
    body: JSON.stringify(record),
  });
  assert.equal(res.status, 201);
  const { receipt } = await res.json();
  assert.equal(receipt.request_id, record.request_id);
  assert.equal(receipt.action_hash, record.action_hash);
  assert.equal(typeof receipt.witness_id, "string");
  assert.ok(!Number.isNaN(Date.parse(receipt.signed_at)));
  assert.match(receipt.signature, /^[A-Za-z0-9+/=]+$/);

  const pk = await (await fetch(`${WITNESS}/public-key`)).json();
  assert.equal(
    verifyReceiptSignature(pk.public_key, receipt),
    true,
    "서명 검증 실패"
  );
  // 위조 확인: action_hash 변조 → false
  assert.equal(
    verifyReceiptSignature(pk.public_key, { ...receipt, action_hash: OTHER_HASH }),
    false
  );
});

test("W-3b: 멱등 재전송 — 동일 receipt 바이트 재반환 (200)", async () => {
  const record = preRecord();
  const first = await (
    await fetch(`${WITNESS}/ack`, {
      method: "POST",
      headers: { "content-type": "application/json", ...AUTH },
      body: JSON.stringify(record),
    })
  ).json();
  const res2 = await fetch(`${WITNESS}/ack`, {
    method: "POST",
    headers: { "content-type": "application/json", ...AUTH },
    body: JSON.stringify(record),
  });
  assert.equal(res2.status, 200, "멱등 재전송은 200");
  const second = await res2.json();
  assert.deepEqual(second.receipt, first.receipt, "receipt 불일치 (signed_at/서명 안정성)");
});

/* ---------- W-4: 불변식 + 본문 검증 ---------- */

test("W-4: 같은 request_id 다른 action_hash → 409 (스냅샷 교체 거부)", async () => {
  const record = preRecord();
  await fetch(`${WITNESS}/ack`, {
    method: "POST",
    headers: { "content-type": "application/json", ...AUTH },
    body: JSON.stringify(record),
  });
  const conflict = await fetch(`${WITNESS}/ack`, {
    method: "POST",
    headers: { "content-type": "application/json", ...AUTH },
    body: JSON.stringify({ ...record, action_hash: OTHER_HASH }),
  });
  assert.equal(conflict.status, 409);
  const body = await conflict.json();
  assert.equal(body.error, "record_conflict");
});

test("W-4b: 잘못된 본문 → 400 invalid_record", async () => {
  const cases = [
    { ...preRecord(), request_id: "not-a-uuid" },
    { ...preRecord(), action_hash: "zz" },
    { ...preRecord(), fixture_digest: "nothex" },
    { ...preRecord(), delegation_id: "" },
    (() => { const r = preRecord(); delete r.target; return r; })(),
  ];
  for (const bad of cases) {
    const res = await fetch(`${WITNESS}/ack`, {
      method: "POST",
      headers: { "content-type": "application/json", ...AUTH },
      body: JSON.stringify(bad),
    });
    assert.equal(res.status, 400, `400 이어야 함: ${JSON.stringify(bad).slice(0, 80)}`);
  }
});

/* ---------- W-5: records 조회 ---------- */

test("W-5: /records/:id — 인증 시 원본, 미존재 404", async () => {
  const record = preRecord();
  await fetch(`${WITNESS}/ack`, {
    method: "POST",
    headers: { "content-type": "application/json", ...AUTH },
    body: JSON.stringify(record),
  });
  const res = await fetch(`${WITNESS}/records/${record.request_id}`, { headers: AUTH });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.request_id, record.request_id);
  assert.equal(body.action_hash, record.action_hash);
  assert.equal(body.target, record.target);
  assert.equal(body.policy_version, record.policy_version);

  const missing = await fetch(`${WITNESS}/records/${randomUUID()}`, { headers: AUTH });
  assert.equal(missing.status, 404);
});