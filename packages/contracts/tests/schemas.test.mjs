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

test("MCP 레지스트리: 도구 7종 (active 3 + contract-only 4)", () => {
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
  assert.equal(active.length, 3);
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