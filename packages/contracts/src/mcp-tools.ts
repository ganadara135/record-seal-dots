/**
 * MCP Tool 계약 — PLAN.md §6.1 + D0 probe 도구(현행 등록본과 일치).
 *
 * - probe 3종: 현재 등록되어 동작 중 (스모크 검증됨).
 * - D2 도구 4종(rs_get_scope 외): **계약 전용** — 스키마만 고정하고
 *   등록/구현은 D2(위임 스키마·정책 Core 완성 후).
 * kind: read/write — registration 시 annotation(readOnlyHint 등)의 기준으로 사용.
 */

import { z } from "zod";
import {
  RequestActionTypeSchema,
  ProtectionLevelSchema,
  RequestStatusSchema,
  UuidSchema,
} from "./states.js";

/* ---------- D0 probe 도구 (active) ---------- */

export const ProbeRecordSchema = z.object({
  record_id: z.string(),
  label: z.string(),
  created_at: z.string(),
  source: z.string(),
});

export const rsPingOutputSchema = z.object({
  status: z.literal("ok"),
  service: z.string(),
  version: z.string(),
  time: z.string(),
  uptime_s: z.number(),
});

export const rsCreateTestRecordInputSchema = z.object({
  label: z.string().max(64).optional(),
});

export const rsCreateTestRecordOutputSchema = z.object({
  created: z.literal(true),
  record_id: z.string(),
  label: z.string(),
  created_at: z.string(),
  message: z.string(),
});

export const rsGetTestRecordInputSchema = z.object({
  record_id: UuidSchema,
});

export const rsGetTestRecordOutputSchema = z.object({
  found: z.boolean(),
  record: ProbeRecordSchema.optional(),
  record_id: z.string().optional(),
  message: z.string().optional(),
});

/* ---------- D2 도구 (contract-only — PLAN.md §6.1) ---------- */

export const DelegationSummarySchema = z.object({
  delegation_id: z.string(),
  actions: z.array(z.string()),
  allowed_recipients: z.array(z.string()),
  valid_until: z.string(),
  max_actions: z.number().nullable(),
  revoked: z.boolean(),
});

/** rs_get_scope — 입력 없음. 현재 연결에 활성화된 위임 목록 및 제한. */
export const rsGetScopeInputSchema = z.object({});
export const rsGetScopeOutputSchema = z.object({
  delegations: z.array(DelegationSummarySchema),
});

/** rs_list_test_contacts — 허용된 가상 수신처. */
export const rsListTestContactsInputSchema = z.object({
  delegation_id: z.string().min(1),
});
export const rsListTestContactsOutputSchema = z.object({
  recipients: z.array(z.string()),
});

/**
 * rs_request_action — 쓰기. 요청 등록만 수행(실행 아님).
 * action_type은 create_draft/send_test_email만 수용 (L0는 rs_list_test_contacts
 * 전용 — PLAN.md §6.1). recipient/fixture_id는 서버측 allowlist·fixture 등록본과
 * 대조되며, 계약상의 형식 검사를 통과해도 정책 판정(core policy)에서 거부된다.
 */
export const rsRequestActionInputSchema = z.object({
  delegation_id: z.string().min(1),
  action_type: RequestActionTypeSchema,
  recipient: z.string().min(1).max(254),
  fixture_id: z.string().min(1),
  idempotency_key: z.string().min(1).max(128),
});

export const rsRequestActionOutputSchema = z.object({
  request_id: z.string(),
  status: RequestStatusSchema,
  level: ProtectionLevelSchema,
  review_until: z.string().nullable(),
  message: z.string(),
});

/** rs_get_request_status — 소유권 검증 후 상태 조회(읽기). */
export const rsGetRequestStatusInputSchema = z.object({
  request_id: UuidSchema,
});

export const rsGetRequestStatusOutputSchema = z.object({
  request_id: z.string(),
  status: RequestStatusSchema,
  level: ProtectionLevelSchema.nullable(),
  review_until: z.string().nullable(),
  executed_at: z.string().nullable(),
  message: z.string(),
});

/* ---------- 레지스트리 (문서화·D2 등록 기준) ---------- */

export interface McpToolContract {
  /** 현재 등록 동작 중이면 "active", 계약만 고정이면 "contract-only"(D2 등록). */
  status: "active" | "contract-only";
  kind: "read" | "write";
  input: z.ZodTypeAny;
  output: z.ZodTypeAny;
}

export const MCP_TOOL_CONTRACTS: Record<string, McpToolContract> = {
  rs_ping: { status: "active", kind: "read", input: z.object({}), output: rsPingOutputSchema },
  rs_create_test_record: {
    status: "active",
    kind: "write",
    input: rsCreateTestRecordInputSchema,
    output: rsCreateTestRecordOutputSchema,
  },
  rs_get_test_record: {
    status: "active",
    kind: "read",
    input: rsGetTestRecordInputSchema,
    output: rsGetTestRecordOutputSchema,
  },
  rs_get_scope: {
    status: "contract-only",
    kind: "read",
    input: rsGetScopeInputSchema,
    output: rsGetScopeOutputSchema,
  },
  rs_list_test_contacts: {
    status: "contract-only",
    kind: "read",
    input: rsListTestContactsInputSchema,
    output: rsListTestContactsOutputSchema,
  },
  rs_request_action: {
    status: "contract-only",
    kind: "write",
    input: rsRequestActionInputSchema,
    output: rsRequestActionOutputSchema,
  },
  rs_get_request_status: {
    status: "contract-only",
    kind: "read",
    input: rsGetRequestStatusInputSchema,
    output: rsGetRequestStatusOutputSchema,
  },
};