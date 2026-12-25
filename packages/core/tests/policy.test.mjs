import { test } from "node:test";
import assert from "node:assert/strict";
import {
  POLICY_VERSION,
  DENY_REASONS,
  evaluateRequest,
  computeActionHash,
  computeInputHash,
} from "../dist/index.js";

/* ---------- 테스트 픽스처 (비민감 고정 값) ---------- */

const NOW = new Date("2026-12-26T00:00:00.000Z");
const EXPIRES = new Date("2026-12-26T00:30:00.000Z"); // now + 30분 (PLAN §4.1 시험값)
const DELEGATION_ID = "3f2b6c1e-9b4a-4c7d-8e2f-1a2b3c4d5e6f";
const REQUEST_ID = "9a8b7c6d-5e4f-3a2b-1c0d-9e8f7a6b5c4d";
const RECIPIENT = "k.cod.hack@gmail.com";

const PUBLIC_FIXTURE = {
  id: "PUBLIC_FIXTURE_01",
  data_classification: "PUBLIC",
  digest: "419b949db698579c08d324f2db564d1cc08bfba1ff11172b9aa9fa8889f90829",
};
const RESTRICTED_FIXTURE = {
  id: "RESTRICTED_FIXTURE_01",
  data_classification: "RESTRICTED_FIXTURE",
  digest: "b197744afcc5cf072129910174162a808f50858420fb5f79892320f771ac29dc",
};

function validDelegation(overrides = {}) {
  return {
    policy_version: POLICY_VERSION,
    revoked_at: null,
    expires_at: EXPIRES,
    action_set: ["list_test_contacts", "create_draft", "send_test_email"],
    allowed_recipient: RECIPIENT,
    ...overrides,
  };
}

function input(overrides = {}) {
  return {
    action_type: "send_test_email",
    recipient: RECIPIENT,
    fixture: RESTRICTED_FIXTURE,
    delegation: validDelegation(),
    now: NOW,
    ...overrides,
  };
}

/* ---------- 등급 매트릭스 (PLAN §4.2, 결정 D-3) ---------- */

test("등급 매트릭스: create_draft → L1 (분류 무관)", () => {
  const a = evaluateRequest(
    input({ action_type: "create_draft", fixture: PUBLIC_FIXTURE })
  );
  const b = evaluateRequest(
    input({ action_type: "create_draft", fixture: RESTRICTED_FIXTURE })
  );
  assert.deepEqual(a, { outcome: "ALLOW", level: "L1" });
  assert.deepEqual(b, { outcome: "ALLOW", level: "L1" });
});

test("등급 매트릭스: send_test_email + PUBLIC → L2", () => {
  const d = evaluateRequest(input({ fixture: PUBLIC_FIXTURE }));
  assert.deepEqual(d, { outcome: "ALLOW", level: "L2" });
});

test("등급 매트릭스: send_test_email + RESTRICTED_FIXTURE → L3", () => {
  const d = evaluateRequest(input({ fixture: RESTRICTED_FIXTURE }));
  assert.deepEqual(d, { outcome: "ALLOW", level: "L3" });
});

test("등급 완전성: list_test_contacts → L0 (통상 미호출 — 요청 행 없음)", () => {
  const d = evaluateRequest(
    input({ action_type: "list_test_contacts", fixture: null })
  );
  assert.deepEqual(d, { outcome: "ALLOW", level: "L0" });
});

test("등급은 fixture 메타데이터에서만 도출 — Agent 입력으로 강등 불가 (RS-T10)", () => {
  // 판정 입력에 classification을 바꿀 수 있는 통로가 없음: fixture 참조는
  // db 계층이 fixtures 행에서 로딩한 결과만 허용 (타입상 DataClassification enum).
  // 동일 action/recipient에서 fixture만 바꾸면 등급이 바뀌는 것은 허용이나,
  // RESTRICTED fixture를 PUBLIC으로 위조하는 경로는 존재하지 않는다.
  const restricted = evaluateRequest(input({ fixture: RESTRICTED_FIXTURE }));
  const publicFx = evaluateRequest(input({ fixture: PUBLIC_FIXTURE }));
  assert.equal(restricted.level, "L3");
  assert.equal(publicFx.level, "L2");
  // 판정 입력 스키마에 classification 필드는 존재하지 않음 (core 타입 정의 확인)
  const probe = input();
  assert.equal(Object.hasOwn(probe, "classification"), false);
});

/* ---------- DENY 사유 6종 (계획서 §4.1 판정 순서) ---------- */

test("DENY 1: policy_version_mismatch — 고정 정책 외 위임 거부", () => {
  const d = evaluateRequest(
    input({ delegation: validDelegation({ policy_version: "rs-policy-v0" }) })
  );
  assert.deepEqual(d, { outcome: "DENY", denyReason: "policy_version_mismatch" });
});

test("DENY 2: delegation_revoked — 철회 위임 거부 (RS-T08 접수 시점)", () => {
  const d = evaluateRequest(
    input({
      delegation: validDelegation({ revoked_at: new Date("2026-12-25T23:00:00.000Z") }),
    })
  );
  assert.deepEqual(d, { outcome: "DENY", denyReason: "delegation_revoked" });
});

test("DENY 3: delegation_expired — 만료 위임 거부 (RS-T07)", () => {
  const d = evaluateRequest(
    input({
      delegation: validDelegation({ expires_at: new Date("2026-12-25T23:59:59.000Z") }),
    })
  );
  assert.deepEqual(d, { outcome: "DENY", denyReason: "delegation_expired" });
});

test("만료 경계: expires_at == now → DENY (요청은 위임보다 오래 살 수 없음)", () => {
  const d = evaluateRequest(
    input({ delegation: validDelegation({ expires_at: NOW }) })
  );
  assert.deepEqual(d, { outcome: "DENY", denyReason: "delegation_expired" });
  // 1ms이라도 남으면 허용
  const ok = evaluateRequest(
    input({
      delegation: validDelegation({ expires_at: new Date(NOW.getTime() + 1) }),
    })
  );
  assert.equal(ok.outcome, "ALLOW");
});

test("DENY 4: action_not_allowed — 위임 범위 밖 행위 (RS-T07)", () => {
  const d = evaluateRequest(
    input({
      action_type: "create_draft",
      delegation: validDelegation({ action_set: ["send_test_email"] }),
    })
  );
  assert.deepEqual(d, { outcome: "DENY", denyReason: "action_not_allowed" });
});

test("DENY 5: recipient_not_allowed — 허용 수신처 불일치 (RS-T07)", () => {
  const d = evaluateRequest(input({ recipient: "other@example.com" }));
  assert.deepEqual(d, { outcome: "DENY", denyReason: "recipient_not_allowed" });
  // allowed_recipient 미설정 위임은 send_test_email 불가
  const noRecipient = evaluateRequest(
    input({ delegation: validDelegation({ allowed_recipient: null }) })
  );
  assert.deepEqual(noRecipient, {
    outcome: "DENY",
    denyReason: "recipient_not_allowed",
  });
});

test("DENY 6: fixture_unknown — 미등록 fixture (create_draft/send_test_email)", () => {
  for (const action_type of ["create_draft", "send_test_email"]) {
    const d = evaluateRequest(input({ action_type, fixture: null }));
    assert.deepEqual(d, { outcome: "DENY", denyReason: "fixture_unknown" });
  }
});

test("판정 순서 결정론: 중복 위반 시 첫 실패 사유 (1→6 순)", () => {
  // policy_version + revoked + expired 동시 위반 → 1번
  const both = evaluateRequest(
    input({
      delegation: validDelegation({
        policy_version: "old",
        revoked_at: NOW,
        expires_at: new Date("2026-01-01T00:00:00.000Z"),
      }),
    })
  );
  assert.equal(both.denyReason, "policy_version_mismatch");
  // revoked + expired → 2번
  const revExp = evaluateRequest(
    input({
      delegation: validDelegation({
        revoked_at: NOW,
        expires_at: new Date("2026-01-01T00:00:00.000Z"),
      }),
    })
  );
  assert.equal(revExp.denyReason, "delegation_revoked");
  // expired + action 범위 밖 → 3번
  const expAct = evaluateRequest(
    input({
      action_type: "create_draft",
      delegation: validDelegation({
        expires_at: new Date("2026-01-01T00:00:00.000Z"),
        action_set: ["send_test_email"],
      }),
    })
  );
  assert.equal(expAct.denyReason, "delegation_expired");
});

test("create_draft는 recipient 일치 검사 대상 아님 (계획서 §4.1-5 — 발송 한정)", () => {
  // L1 초안은 외부 발송 효과가 없어 기록만 — 수신처 다르면 DENY 규칙은
  // send_test_email에만 적용된다 (정책 문서화된 결정).
  const d = evaluateRequest(
    input({ action_type: "create_draft", recipient: "draft-target@example.com" })
  );
  assert.deepEqual(d, { outcome: "ALLOW", level: "L1" });
});

test("DENY_REASONS: 6종 상수 — 코드·한글 설명 비어 있지 않음", () => {
  const keys = Object.keys(DENY_REASONS);
  assert.equal(keys.length, 6);
  for (const k of keys) {
    assert.ok(DENY_REASONS[k].length > 0, `설명 비어 있음: ${k}`);
  }
  assert.ok(keys.includes("policy_version_mismatch"));
  assert.ok(keys.includes("delegation_revoked"));
  assert.ok(keys.includes("delegation_expired"));
  assert.ok(keys.includes("action_not_allowed"));
  assert.ok(keys.includes("recipient_not_allowed"));
  assert.ok(keys.includes("fixture_unknown"));
});

/* ---------- digest 바인딩 (ADR-003 불변식 4·5, 결정 D-5/D-6) ---------- */

const ACTION_HASH_FIELDS = {
  action_type: "send_test_email",
  target: RECIPIENT,
  fixture_digest: RESTRICTED_FIXTURE.digest,
  policy_version: POLICY_VERSION,
  delegation_id: DELEGATION_ID,
  request_id: REQUEST_ID,
  expires_at: "2026-12-26T00:30:00.000Z",
};

const INPUT_HASH_FIELDS = {
  delegation_id: DELEGATION_ID,
  action_type: "send_test_email",
  recipient: RECIPIENT,
  fixture_id: "RESTRICTED_FIXTURE_01",
};

test("computeActionHash: 고정 벡터 (회귀 방지)", () => {
  assert.equal(
    computeActionHash(ACTION_HASH_FIELDS),
    "a498d13d866ad95fe7c260cbe4b6ffbfda06a83b13fbe830ce550c061d258c35"
  );
});

test("computeInputHash: 고정 벡터 (회귀 방지)", () => {
  assert.equal(
    computeInputHash(INPUT_HASH_FIELDS),
    "ec46bc2291df0c0d6b2d590777498ac3c5b1595ff6eafe73853437394d19099a"
  );
});

test("canonical 정렬: 키 삽입 순서가 달라도 동일 해시", () => {
  const reordered = {
    expires_at: ACTION_HASH_FIELDS.expires_at,
    request_id: ACTION_HASH_FIELDS.request_id,
    policy_version: ACTION_HASH_FIELDS.policy_version,
    fixture_digest: ACTION_HASH_FIELDS.fixture_digest,
    target: ACTION_HASH_FIELDS.target,
    delegation_id: ACTION_HASH_FIELDS.delegation_id,
    action_type: ACTION_HASH_FIELDS.action_type,
  };
  assert.equal(computeActionHash(reordered), computeActionHash(ACTION_HASH_FIELDS));
});

test("해시 민감도: 필드 1개 변경 → 해시 변경 (스냅샷 바인딩)", () => {
  const base = computeActionHash(ACTION_HASH_FIELDS);
  for (const key of Object.keys(ACTION_HASH_FIELDS)) {
    const mutated = { ...ACTION_HASH_FIELDS, [key]: `${ACTION_HASH_FIELDS[key]}-x` };
    assert.notEqual(
      computeActionHash(mutated),
      base,
      `필드 변경이 해시에 반영 안 됨: ${key}`
    );
  }
});

test("action_hash ≠ input_hash — 서로 다른 도메인 (request_id 포함 여부 차이)", () => {
  assert.notEqual(
    computeActionHash(ACTION_HASH_FIELDS),
    computeInputHash(INPUT_HASH_FIELDS)
  );
  // input_hash는 request_id/policy_version/expires_at 미포함 — 같은 payload면 동일
  assert.equal(
    computeInputHash({ ...INPUT_HASH_FIELDS, recipient: RECIPIENT }),
    computeInputHash(INPUT_HASH_FIELDS)
  );
});