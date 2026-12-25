/**
 * 상태/분류 enum 계약 — PLAN.md §4.2(보호 수준), §5.1(스키마), §5.2(상태 전이).
 *
 * 단일 원천 원칙: API/MCP 응답의 status·level 필드는 모두 여기서 정의한
 * enum을 사용한다(ADR-003 불변식 8 — 상태 머신 1:1 구현의 기준).
 */

import { z } from "zod";

/** PLAN.md §5.2 상태 전이도의 전체 상태 (12종). */
export const REQUEST_STATUSES = [
  "RECEIVED",
  "DENIED",
  "READY",
  "WAITING_ACK",
  "REVIEW_WINDOW",
  "VETOED",
  "REVOKED",
  "EXPIRED",
  "EXECUTED",
  "SENDING",
  "FAILED",
  "DELIVERY_UNKNOWN",
] as const;

export const RequestStatusSchema = z.enum(REQUEST_STATUSES);
export type RequestStatus = z.infer<typeof RequestStatusSchema>;

/** 종단 상태 (PLAN.md §5.2 — `--> [*]` 상태). 재전이 불가. */
export const TERMINAL_REQUEST_STATUSES = [
  "DENIED",
  "VETOED",
  "REVOKED",
  "EXPIRED",
  "EXECUTED",
  "FAILED",
  "DELIVERY_UNKNOWN",
] as const;

export const TerminalRequestStatusSchema = z.enum(TERMINAL_REQUEST_STATUSES);
export type TerminalRequestStatus = z.infer<typeof TerminalRequestStatusSchema>;

/** 보호 수준 (PLAN.md §4.2). */
export const PROTECTION_LEVELS = ["L0", "L1", "L2", "L3"] as const;
export const ProtectionLevelSchema = z.enum(PROTECTION_LEVELS);
export type ProtectionLevel = z.infer<typeof ProtectionLevelSchema>;

/**
 * 행위 타입 — PLAN.md §4.1 allowed_actions 예시 3종 (RS-D2 결정 항목 5).
 * 등급: list_test_contacts→L0, create_draft→L1, send_test_email→L2/L3(fixture 분류).
 * 확장 시 이 enum과 PLAN.md §4.1 표를 함께 갱신한다.
 */
export const ACTION_TYPES = [
  "list_test_contacts",
  "create_draft",
  "send_test_email",
] as const;
export const ActionTypeSchema = z.enum(ACTION_TYPES);
export type ActionType = z.infer<typeof ActionTypeSchema>;

/**
 * rs_request_action이 수용하는 행위 — L0(list_test_contacts)는 전용 읽기 도구로
 * 요청 등록을 받지 않는다 (PLAN.md §6.1: "rs_request_action은 L0 접수용 도구가
 * 아니라 초안·테스트 이메일 발송 요청만 사용한다").
 */
export const REQUEST_ACTION_TYPES = ["create_draft", "send_test_email"] as const;
export const RequestActionTypeSchema = z.enum(REQUEST_ACTION_TYPES);
export type RequestActionType = z.infer<typeof RequestActionTypeSchema>;

/** fixture 분류 (PLAN.md §4.2, fixtures 테이블 CHECK와 동일 집합). */
export const DATA_CLASSIFICATIONS = ["PUBLIC", "RESTRICTED_FIXTURE"] as const;
export const DataClassificationSchema = z.enum(DATA_CLASSIFICATIONS);
export type DataClassification = z.infer<typeof DataClassificationSchema>;

/** UUID 문자열 계약 (requests/audit의 id 필드 형식). */
export const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const UuidSchema = z
  .string()
  .regex(UUID_REGEX, "must be a UUID (8-4-4-4-12 hex digits)");