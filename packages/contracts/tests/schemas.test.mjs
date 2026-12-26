import { test } from "node:test";
import assert from "node:assert/strict";
import {
  REQUEST_STATUSES,
  TERMINAL_REQUEST_STATUSES,
  PROTECTION_LEVELS,
  DATA_CLASSIFICATIONS,
  ACTION_TYPES,
  REQUEST_ACTION_TYPES,
  ErrorEnvelopeSchema,
  rsPingOutputSchema,
  rsCreateTestRecordInputSchema,
  rsGetTestRecordInputSchema,
  rsGetTestRecordOutputSchema,
  rsRequestActionInputSchema,
  rsRequestActionOutputSchema,
  rsGetRequestStatusInputSchema,
  MCP_TOOL_CONTRACTS,
  POST_OWNER_DELEGATIONS_BODY,
  POST_OWNER_VETO_RESPONSE,
  GET_OWNER_REQUESTS_RESPONSE,
  RequestSummarySchema,
  OwnerDelegationSummarySchema,
  GET_OWNER_DELEGATIONS_RESPONSE,
  OwnerAuditEventSummarySchema,
  OwnerDeliverySummarySchema,
  OwnerReceiptSummarySchema,
  GET_OWNER_REQUEST_DETAIL_RESPONSE,
  GET_OWNER_RECEIPT_RESPONSE,
} from "../dist/index.js";

test("states: enum 정합 (PLAN §5.2 상태 12종, §4.2 수준/분류)", () => {
  assert.equal(REQUEST_STATUSES.length, 12);
  assert.equal(new Set(REQUEST_STATUSES).size, 12);
  for (const t of TERMINAL_REQUEST_STATUSES) {
    assert.ok(REQUEST_STATUSES.includes(t), `종단 상태가 전체 집합에 없음: ${t}`);
  }
  assert.equal(PROTECTION_LEVELS.join(","), "L0,L1,L2,L3");
  assert.ok(DATA_CLASSIFICATIONS.includes("PUBLIC"));
  assert.ok(DATA_CLASSIFICATIONS.includes("RESTRICTED_FIXTURE"));
  // fixtures 테이블 CHECK(001_init)와 동일 집합
  assert.equal(DATA_CLASSIFICATIONS.length, 2);
});

test("states: 행위 타입 3종 (PLAN §4.1, RS-D2 결정 항목 5)", () => {
  assert.deepEqual([...ACTION_TYPES].sort(), [
    "create_draft",
    "list_test_contacts",
    "send_test_email",
  ]);
  // rs_request_action 수용 집합 — L0 전용 도구는 제외 (PLAN §6.1)
  assert.deepEqual([...REQUEST_ACTION_TYPES], ["create_draft", "send_test_email"]);
  assert.equal(REQUEST_ACTION_TYPES.includes("list_test_contacts"), false);
});

test("MCP 레지스트리: 도구 7종 (RS-D2 S3부터 전부 active)", () => {
  const names = Object.keys(MCP_TOOL_CONTRACTS).sort();
  assert.deepEqual(names, [
    "rs_create_test_record",
    "rs_get_request_status",
    "rs_get_scope",
    "rs_get_test_record",
    "rs_list_test_contacts",
    "rs_ping",
    "rs_request_action",
  ]);
  const active = Object.values(MCP_TOOL_CONTRACTS).filter(
    (c) => c.status === "active"
  );
  assert.equal(active.length, 7);
  for (const c of Object.values(MCP_TOOL_CONTRACTS)) {
    assert.ok(c.kind === "read" || c.kind === "write", `kind 이상: ${c.kind}`);
  }
});

test("probe 도구 계약: 현행 동작 샘플과 일치", () => {
  assert.equal(
    rsPingOutputSchema.safeParse({
      status: "ok",
      service: "record-seal-dots",
      version: "0.2.0",
      time: "2026-12-25T00:00:00.000Z",
      uptime_s: 1,
    }).success,
    true
  );
  assert.equal(rsCreateTestRecordInputSchema.safeParse({}).success, true);
  assert.equal(rsCreateTestRecordInputSchema.safeParse({ label: "x".repeat(65) }).success, false);
  assert.equal(rsGetTestRecordInputSchema.safeParse({ record_id: "abc" }).success, false);
  assert.equal(
    rsGetTestRecordInputSchema.safeParse({
      record_id: "3f2b6c1e-9b4a-4c7d-8e2f-1a2b3c4d5e6f",
    }).success,
    true
  );
  assert.equal(
    rsGetTestRecordOutputSchema.safeParse({ found: true, record: { record_id: "r", label: "l", created_at: "t", source: "mcp" } }).success,
    true
  );
  assert.equal(
    rsGetTestRecordOutputSchema.safeParse({ found: false, record_id: "3f2b6c1e-9b4a-4c7d-8e2f-1a2b3c4d5e6f", message: "없음" }).success,
    true
  );
});

test("rs_request_action 계약: PLAN §6.1 예시 페이로드", () => {
  const ok = rsRequestActionInputSchema.safeParse({
    delegation_id: "delegation-test-01",
    action_type: "send_test_email",
    recipient: "k.cod.hack@gmail.com",
    fixture_id: "RESTRICTED_FIXTURE_01",
    idempotency_key: "RS-DOTS-T04-001",
  });
  assert.equal(ok.success, true, JSON.stringify(ok.error?.issues ?? []));
  // 잘못된 action_type 거부 (enum 외)
  assert.equal(
    rsRequestActionInputSchema.safeParse({
      delegation_id: "d",
      action_type: "delete_everything",
      recipient: "a",
      fixture_id: "f",
      idempotency_key: "k",
    }).success,
    false
  );
  // L0 전용 행위는 요청 등록 불가 (PLAN §6.1 — rs_list_test_contacts 전용)
  assert.equal(
    rsRequestActionInputSchema.safeParse({
      delegation_id: "d",
      action_type: "list_test_contacts",
      recipient: "a",
      fixture_id: "f",
      idempotency_key: "k",
    }).success,
    false
  );
  // 빈 delegation_id 거부
  assert.equal(
    rsRequestActionInputSchema.safeParse({
      delegation_id: "",
      action_type: "send_test_email",
      recipient: "a",
      fixture_id: "f",
      idempotency_key: "k",
    }).success,
    false
  );
  // PLAN §6.1 응답 예시 (WAITING_ACK/L3)
  assert.equal(
    rsRequestActionOutputSchema.safeParse({
      request_id: "req-demo-generated-id",
      status: "WAITING_ACK",
      level: "L3",
      review_until: null,
      message: "SMTP 테스트 발송 요청 접수.",
    }).success,
    true
  );
  // 상태 enum 외 거부
  assert.equal(
    rsRequestActionOutputSchema.safeParse({
      request_id: "r",
      status: "NOT_A_STATUS",
      level: "L3",
      review_until: null,
      message: "m",
    }).success,
    false
  );
});

test("rs_get_request_status 계약: record_id 아닌 request UUID", () => {
  assert.equal(rsGetRequestStatusInputSchema.safeParse({ request_id: "abc" }).success, false);
  assert.equal(
    rsGetRequestStatusInputSchema.safeParse({
      request_id: "3f2b6c1e-9b4a-4c7d-8e2f-1a2b3c4d5e6f",
    }).success,
    true
  );
});

test("에러 봉투 계약", () => {
  assert.equal(ErrorEnvelopeSchema.safeParse({ error: "unauthorized" }).success, true);
  assert.equal(ErrorEnvelopeSchema.safeParse({ error: "invalid_token", message: "토큰 검증 실패" }).success, true);
  assert.equal(ErrorEnvelopeSchema.safeParse({ message: "error 필드 없음" }).success, false);
});

test("REST 계약: owner 위임 등록·veto·감사 조회 샘플", () => {
  assert.equal(
    POST_OWNER_DELEGATIONS_BODY.safeParse({
      intent_id: "intent-1",
      connection_id: "conn-1",
      allowed_actions: ["send_test_email"],
      allowed_recipient: "k.cod.hack@gmail.com",
      valid_until_minutes: 30,
      max_actions: 3,
      data_classification: "RESTRICTED_FIXTURE",
    }).success,
    true
  );
  // 빈 allowed_actions 거부
  assert.equal(
    POST_OWNER_DELEGATIONS_BODY.safeParse({
      intent_id: "i",
      connection_id: "c",
      allowed_actions: [],
      allowed_recipient: "a",
      valid_until_minutes: 30,
    }).success,
    false
  );
  // 유효 0분 거부
  assert.equal(
    POST_OWNER_DELEGATIONS_BODY.safeParse({
      intent_id: "i",
      connection_id: "c",
      allowed_actions: ["send_test_email"],
      allowed_recipient: "a",
      valid_until_minutes: 0,
    }).success,
    false
  );
  assert.equal(POST_OWNER_VETO_RESPONSE.safeParse({ request_id: "r", status: "VETOED" }).success, true);
  assert.equal(POST_OWNER_VETO_RESPONSE.safeParse({ request_id: "r", status: "READY" }).success, false);
  assert.equal(GET_OWNER_REQUESTS_RESPONSE.safeParse({ requests: [] }).success, true);
  assert.equal(
    RequestSummarySchema.safeParse({
      request_id: "r",
      action_type: "send_test_email",
      target: "k.cod.hack@gmail.com",
      fixture_id: "PUBLIC_FIXTURE_01",
      level: "L2",
      status: "EXECUTED",
      created_at: "2026-12-25T00:00:00.000Z",
      expires_at: null,
      review_until: null,
    }).success,
    true
  );
});

test("REST 계약: Owner 읽기 API (RS-D4 S1 — 위임 목록/상세/receipt)", () => {
  const delegation = {
    delegation_id: "3f2b6c1e-9b4a-4c7d-8e2f-1a2b3c4d5e6f",
    intent_id: "3f2b6c1e-9b4a-4c7d-8e2f-1a2b3c4d5e6f",
    intent_description: "RS-D4 시험 의도 (비민감 fixture)",
    connection_id: "3f2b6c1e-9b4a-4c7d-8e2f-1a2b3c4d5e6f",
    allowed_recipients: ["k.cod.hack@gmail.com"],
    actions: ["create_draft", "send_test_email"],
    valid_until: "2026-12-26T00:00:00.000Z",
    max_actions: 3,
    revoked: false,
    created_at: "2026-12-26T00:00:00.000Z",
  };
  assert.equal(OwnerDelegationSummarySchema.safeParse(delegation).success, true);
  // 철회 행 — revoked true + 만료 후라도 열람 가능(감사 요건)
  assert.equal(
    OwnerDelegationSummarySchema.safeParse({ ...delegation, revoked: true }).success,
    true
  );
  // enum 외 행위 거부
  assert.equal(
    OwnerDelegationSummarySchema.safeParse({ ...delegation, actions: ["delete_everything"] }).success,
    false
  );
  // revoked 불리언 아니면 거부
  assert.equal(
    OwnerDelegationSummarySchema.safeParse({ ...delegation, revoked: "yes" }).success,
    false
  );
  assert.equal(
    GET_OWNER_DELEGATIONS_RESPONSE.safeParse({ delegations: [delegation] }).success,
    true
  );
  assert.equal(GET_OWNER_DELEGATIONS_RESPONSE.safeParse({ delegations: "x" }).success, false);

  // 감사 이벤트 요약 — details nullable
  const auditEvent = {
    event_id: "3f2b6c1e-9b4a-4c7d-8e2f-1a2b3c4d5e6f",
    event_type: "pre_recorded",
    actor: "server",
    occurred_at: "2026-12-26T00:00:00.000Z",
    digest: "ab12",
    prev_digest: null,
    details: '{"level":"L3"}',
  };
  assert.equal(OwnerAuditEventSummarySchema.safeParse(auditEvent).success, true);
  assert.equal(
    OwnerAuditEventSummarySchema.safeParse({ ...auditEvent, details: null, prev_digest: "cd34" }).success,
    true
  );

  // 발송 이력 요약 — result nullable(미시도), transport_mode enum
  const delivery = {
    message_id: "<3f2b6c1e-9b4a-4c7d-8e2f-1a2b3c4d5e6f@record-seal.test>",
    target: "k.cod.hack@gmail.com",
    result: "accepted",
    transport_mode: "TEST_DOUBLE",
    error_category: null,
    claimed_at: "2026-12-26T00:00:00.000Z",
    attempted_at: "2026-12-26T00:00:00.500Z",
    accepted_at: "2026-12-26T00:00:01.000Z",
  };
  assert.equal(OwnerDeliverySummarySchema.safeParse(delivery).success, true);
  assert.equal(
    OwnerDeliverySummarySchema.safeParse({ ...delivery, result: null, accepted_at: null }).success,
    true
  );
  assert.equal(
    OwnerDeliverySummarySchema.safeParse({ ...delivery, transport_mode: "SENDMAIL" }).success,
    false
  );

  // receipt 요약 — signature 미포함 필드. zod 기본 object는 unknown 키를
  // 거부하지 않고 스트립한다 — 응답 shape는 라우트 조립이 보장(회귀는 단위 1건).
  const receiptSummary = {
    witness_id: "witness-1",
    action_hash: "ab12",
    signed_at: "2026-12-26T00:00:00.000Z",
  };
  assert.equal(OwnerReceiptSummarySchema.safeParse(receiptSummary).success, true);
  const receiptWithSig = OwnerReceiptSummarySchema.safeParse({ ...receiptSummary, signature: "x" });
  assert.equal(receiptWithSig.success, true);
  assert.equal("signature" in (receiptWithSig.data ?? {}), false, "unknown 키 스트립 실패");

  // 요청 상세 — L3 EXECUTED 전체 조합
  const detail = {
    request_id: "3f2b6c1e-9b4a-4c7d-8e2f-1a2b3c4d5e6f",
    action_type: "send_test_email",
    target: "k.cod.hack@gmail.com",
    fixture_id: "RESTRICTED_FIXTURE_01",
    fixture_classification: "RESTRICTED_FIXTURE",
    level: "L3",
    status: "EXECUTED",
    policy_version: "rs-policy-v1",
    action_hash: "ab12",
    input_hash: "cd34",
    created_at: "2026-12-26T00:00:00.000Z",
    expires_at: "2026-12-26T00:30:00.000Z",
    review_until: "2026-12-26T00:01:00.000Z",
    executed_at: "2026-12-26T00:01:05.000Z",
    audit_events: [auditEvent],
    delivery,
    receipt: {
      witness_id: "witness-1",
      action_hash: "ab12",
      signed_at: "2026-12-26T00:00:00.000Z",
    },
  };
  assert.equal(GET_OWNER_REQUEST_DETAIL_RESPONSE.safeParse(detail).success, true);
  // DENIED 행 — level/fixture nullable 조합
  assert.equal(
    GET_OWNER_REQUEST_DETAIL_RESPONSE.safeParse({
      ...detail,
      level: null,
      status: "DENIED",
      fixture_id: null,
      fixture_classification: null,
      delivery: null,
      receipt: null,
      executed_at: null,
      review_until: null,
      audit_events: [],
    }).success,
    true
  );
  // status enum 외 거부
  assert.equal(
    GET_OWNER_REQUEST_DETAIL_RESPONSE.safeParse({ ...detail, status: "NOT_A_STATUS" }).success,
    false
  );

  // receipt 다운로드 원본 — signature 필수
  assert.equal(
    GET_OWNER_RECEIPT_RESPONSE.safeParse({
      request_id: "3f2b6c1e-9b4a-4c7d-8e2f-1a2b3c4d5e6f",
      witness_id: "witness-1",
      action_hash: "ab12",
      signed_at: "2026-12-26T00:00:00.000Z",
      signature: "base64...",
    }).success,
    true
  );
  assert.equal(
    GET_OWNER_RECEIPT_RESPONSE.safeParse({
      request_id: "3f2b6c1e-9b4a-4c7d-8e2f-1a2b3c4d5e6f",
      witness_id: "witness-1",
      action_hash: "ab12",
      signed_at: "2026-12-26T00:00:00.000Z",
    }).success,
    false
  );
});