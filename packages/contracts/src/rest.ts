/**
 * REST API 계약 — PLAN.md §6.2 경로별 요청/응답 형태.
 *
 * D1은 스터브(501)만 설치되므로 이 계약은 "구현 전 고정" 목적이다.
 * D2(agent 경로 핸들러)·D4(owner 경로 핸들러)가 동일 스키마로 검증한다.
 * Agent/Owner 경로 구분과 스코프 요구는 ADR-002/ADR-003(노출 범위)을 따른다.
 */

import { z } from "zod";
import {
  ActionTypeSchema,
  DataClassificationSchema,
  ProtectionLevelSchema,
  RequestStatusSchema,
} from "./states.js";
import {
  DelegationSummarySchema,
  rsRequestActionInputSchema,
  rsRequestActionOutputSchema,
  rsGetRequestStatusOutputSchema,
} from "./mcp-tools.js";

/* ---------- 공통 ---------- */

/** 요청 요약 (Owner 감사 조회·상태 응답에서 공용). */
export const RequestSummarySchema = z.object({
  request_id: z.string(),
  action_type: ActionTypeSchema,
  target: z.string().nullable(),
  fixture_id: z.string().nullable(),
  /** DENIED 행은 등급 미부여(null) — RS-D2 세분화: 계약은 nullable 허용. */
  level: ProtectionLevelSchema.nullable(),
  status: RequestStatusSchema,
  created_at: z.string(),
  expires_at: z.string().nullable(),
  review_until: z.string().nullable(),
});
export type RequestSummary = z.infer<typeof RequestSummarySchema>;

/* ---------- Agent 경로 (rs.tools.* 스코프 — D2 구현) ---------- */

export const GET_AGENT_DELEGATIONS_RESPONSE = DelegationSummarySchema.array();
export type AgentDelegationsResponse = z.infer<typeof GET_AGENT_DELEGATIONS_RESPONSE>;

export const POST_AGENT_REQUEST_BODY = rsRequestActionInputSchema;
export const POST_AGENT_REQUEST_RESPONSE = rsRequestActionOutputSchema;

export const GET_AGENT_REQUEST_STATUS_RESPONSE = rsGetRequestStatusOutputSchema;

/* ---------- Owner 경로 (rs.owner 스코프 — D4 구현. Agent 토큰 거부) ---------- */

export const POST_OWNER_INTENTS_BODY = z.object({
  description: z.string().min(1).max(2000),
});
export const POST_OWNER_INTENTS_RESPONSE = z.object({
  intent_id: z.string(),
  version: z.number().int().positive(),
});

export const POST_OWNER_DELEGATIONS_BODY = z.object({
  intent_id: z.string().min(1),
  connection_id: z.string().min(1),
  allowed_actions: z.array(ActionTypeSchema).min(1),
  allowed_recipient: z.string().min(1).max(254),
  /** 등록 시점 기준 유효 분 (PoC 입력 형태 —PLAN.md §4.1 valid_until 30분 시험값). 서버가 expires_at으로 환산. */
  valid_until_minutes: z.number().int().positive().max(24 * 60),
  max_actions: z.number().int().positive().nullable().optional(),
  data_classification: DataClassificationSchema.optional(),
});
export const POST_OWNER_DELEGATIONS_RESPONSE = z.object({
  delegation_id: z.string(),
  expires_at: z.string(),
  revoked: z.literal(false),
});

export const POST_OWNER_REVOKE_RESPONSE = z.object({
  delegation_id: z.string(),
  revoked: z.literal(true),
});

export const GET_OWNER_REQUESTS_RESPONSE = z.object({
  requests: z.array(RequestSummarySchema),
});

/**
 * Owner 연결(connection) 조회 — RS-D2 추가 계약.
 * PLAN §6.2는 "제안" 표이며, 위임 등록 시 connection_id 확보 경로가 없어
 * 추가한다(Owner Portal D4에서도 동일 사용 — 연결 선택 UI).
 */
export const OwnerConnectionSummarySchema = z.object({
  connection_id: z.string(),
  auth_subject: z.string(),
  active: z.boolean(),
  created_at: z.string(),
  last_seen_at: z.string().nullable(),
});
export const GET_OWNER_CONNECTIONS_RESPONSE = z.object({
  connections: z.array(OwnerConnectionSummarySchema),
});

export const POST_OWNER_VETO_BODY = z.object({
  reason: z.string().max(500).optional(),
});
export const POST_OWNER_VETO_RESPONSE = z.object({
  request_id: z.string(),
  status: z.literal("VETOED"),
});

/* ---------- Owner 읽기 API (RS-D4 S1 — 세부 계획서 §4.1) ---------- */

/**
 * Owner 위임 요약 — Delegations 화면 목록 행.
 *철회·만료 포함 열람(감사 요건) + intent 설명 조인(PLAN §7 화면 1).
 */
export const OwnerDelegationSummarySchema = z.object({
  delegation_id: z.string(),
  intent_id: z.string(),
  intent_description: z.string(),
  connection_id: z.string(),
  /** 계약은 배열 — D2는 단일 허용 수신처라 배열 1건으로 래핑(결정 D-4와 동일 규칙). */
  allowed_recipients: z.array(z.string()),
  actions: z.array(ActionTypeSchema),
  valid_until: z.string(),
  max_actions: z.number().int().positive().nullable(),
  revoked: z.boolean(),
  created_at: z.string(),
});
export type OwnerDelegationSummary = z.infer<typeof OwnerDelegationSummarySchema>;

export const GET_OWNER_DELEGATIONS_RESPONSE = z.object({
  delegations: z.array(OwnerDelegationSummarySchema),
});

/**
 * 감사 이벤트 요약 — Audit 화면 체인 표시.
 * details는 canonical JSON 원문(재열람·digest 재계산 가능 — 003), nullable.
 */
export const OwnerAuditEventSummarySchema = z.object({
  event_id: z.string(),
  event_type: z.string(),
  actor: z.string(),
  occurred_at: z.string(),
  digest: z.string(),
  prev_digest: z.string().nullable(),
  details: z.string().nullable(),
});
export type OwnerAuditEventSummary = z.infer<typeof OwnerAuditEventSummarySchema>;

/**
 * 발송 이력 요약 — smtp_deliveries 행 투영(PLAN §7 화면 3).
 * message_id = 수신 대조 증거(RS-T21). result는 접수 시점 값(미시도 null).
 * 세분화: 계획서 초안의 "confirmed_at"은 실제 컬럼명 accepted_at으로 매핑.
 */
export const OwnerDeliverySummarySchema = z.object({
  message_id: z.string(),
  target: z.string(),
  result: z.enum(["accepted", "rejected", "unknown"]).nullable(),
  transport_mode: z.enum(["TEST_DOUBLE", "GMAIL_SMTP"]),
  error_category: z.string().nullable(),
  claimed_at: z.string(),
  attempted_at: z.string().nullable(),
  accepted_at: z.string().nullable(),
});
export type OwnerDeliverySummary = z.infer<typeof OwnerDeliverySummarySchema>;

/**
 * receipt 요약 — Witness ACK 증거(PLAN §7 화면 3).
 * signature는 미포함 — 원문은 다운로드 엔드포인트(GET_OWNER_RECEIPT_RESPONSE).
 */
export const OwnerReceiptSummarySchema = z.object({
  witness_id: z.string(),
  action_hash: z.string(),
  signed_at: z.string(),
});
export type OwnerReceiptSummary = z.infer<typeof OwnerReceiptSummarySchema>;

/** 요청 상세 — Audit 화면(GET /api/owner/requests/:id). */
export const GET_OWNER_REQUEST_DETAIL_RESPONSE = z.object({
  request_id: z.string(),
  action_type: ActionTypeSchema,
  target: z.string().nullable(),
  fixture_id: z.string().nullable(),
  /** fixtures 조인 — DENIED(fixture_unknown) 행은 null. */
  fixture_classification: DataClassificationSchema.nullable(),
  level: ProtectionLevelSchema.nullable(),
  status: RequestStatusSchema,
  policy_version: z.string().nullable(),
  action_hash: z.string(),
  input_hash: z.string().nullable(),
  created_at: z.string(),
  expires_at: z.string().nullable(),
  review_until: z.string().nullable(),
  /** 감사 이벤트 파생 — draft_executed(L1) 또는 send_accepted(L2/L3 SMTP). */
  executed_at: z.string().nullable(),
  audit_events: z.array(OwnerAuditEventSummarySchema),
  delivery: OwnerDeliverySummarySchema.nullable(),
  receipt: OwnerReceiptSummarySchema.nullable(),
});
export type OwnerRequestDetail = z.infer<typeof GET_OWNER_REQUEST_DETAIL_RESPONSE>;

/**
 * receipt 원본 다운로드 — receipts 행 전체(signature 포함).
 * tools/witness-verify.mjs CLI 입력 호환(D5 RS-T15/T21 대조 — PLAN §7 "증거 다운로드").
 */
export const GET_OWNER_RECEIPT_RESPONSE = z.object({
  request_id: z.string(),
  witness_id: z.string(),
  action_hash: z.string(),
  signed_at: z.string(),
  signature: z.string(),
});