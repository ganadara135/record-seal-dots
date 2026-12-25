/**
 * 위임/정책 판정 Core — PLAN.md §4.1(위임 등록)·§4.2(보호 수준),
 * ADR-003 불변식 1(결정론적 Core)·5(digest 바인딩)·6(fixture 불변).
 *
 * 순수 함수만 제공하며 I/O를 하지 않는다 — fixture 조회·위임 로딩은
 * apps/api db 계층이 수행하고 그 결과를 입력으로 받는다(now도 주입 —
 * 단위시험 결정론 확보).
 *
 * RS-D2 세부 계획서 §4.1:
 * - 판정 순서는 결정론적이며 첫 실패에서 DENY한다.
 * - 등급은 Agent 입력이 아니라 fixture 행의 data_classification에서 도출한다
 *   (불변식 6 — 자유 입력으로 L3를 L2로 강등 불가).
 */

import { digestOf } from "./digest.js";
import type {
  ActionType,
  DataClassification,
  ProtectionLevel,
} from "@rs-dots/contracts";

/** 고정 정책 버전 (PLAN §4.1 "고정 정책 v1. 사용자 승인 없이 완화 불가") — 결정 D-7. */
export const POLICY_VERSION = "rs-policy-v1";

/**
 * DENY 사유 코드 (계획서 §4.1 판정 순서) + 사용자에게 표시할 한글 설명.
 * 기계 판독 코드는 audit_events payload와 응답 message의 근거로 사용한다.
 */
export const DENY_REASONS = {
  policy_version_mismatch: "위임의 정책 버전이 현재 고정 정책과 다릅니다.",
  delegation_revoked: "철회된 위임입니다.",
  delegation_expired: "만료된 위임입니다.",
  action_not_allowed: "위임허용 범위 밖의 행위입니다.",
  recipient_not_allowed: "위임 허용 수신처가 아닙니다.",
  fixture_unknown: "서버에 등록되지 않은 fixture입니다.",
} as const satisfies Record<string, string>;

export type DenyReason = keyof typeof DENY_REASONS;

/**
 * 판정에 필요한 fixture 참조 — fixtures 행 조회 결과.
 * digest는 002 시드 규칙(SHA-256(seeded_content 원문))과 동일한 값.
 */
export interface PolicyFixtureRef {
  id: string;
  data_classification: DataClassification;
  digest: string;
}

/** 판정에 필요한 위임 참조 — delegations 행 조회 결과(스코핑은 db 계층 책임). */
export interface PolicyDelegationRef {
  policy_version: string;
  revoked_at: Date | null;
  expires_at: Date;
  action_set: readonly string[];
  allowed_recipient: string | null;
}

export interface PolicyRequestInput {
  action_type: ActionType;
  /** 요청 수신처 — send_test_email 판정에 사용 (create_draft는 기록만). */
  recipient: string;
  /** fixture_id 조회 결과. 미등록이면 null. */
  fixture: PolicyFixtureRef | null;
  delegation: PolicyDelegationRef;
  /** 현재 서버 시각 — 주입 값 (결정론적 단위시험). */
  now: Date;
}

export type PolicyDecision =
  | { outcome: "ALLOW"; level: ProtectionLevel }
  | { outcome: "DENY"; denyReason: DenyReason };

/**
 * 위임/정책 판정 — 계획서 §4.1 판정 순서 1:1.
 *
 * 비고(계획서 대비 구현 세분화): fixture 필수 검사는 send_test_email뿐 아니라
 * create_draft에도 적용한다 — drafts.fixture_id가 NOT NULL FK이므로 미등록
 * fixture로 L1 요청을 접수할 수 없다(fixture 불변식 6과 같은 취지).
 * recipient 일치 검사(send_test_email 한정)는 계획서 §4.1-5 그대로 —
 * L1 초안은 발송 외부효과가 없어 기록만 하며, 실행 경로는 D3에서 재검토한다.
 */
export function evaluateRequest(input: PolicyRequestInput): PolicyDecision {
  const { action_type, recipient, fixture, delegation, now } = input;

  // 1. 정책 버전 — 고정 정책 외 위임은 거부 (완화 우회 차단)
  if (delegation.policy_version !== POLICY_VERSION) {
    return { outcome: "DENY", denyReason: "policy_version_mismatch" };
  }
  // 2. 철회
  if (delegation.revoked_at !== null) {
    return { outcome: "DENY", denyReason: "delegation_revoked" };
  }
  // 3. 만료 — 경계: expires_at == now면 만료로 본다 (요청은 위임보다 오래 살 수 없음)
  if (delegation.expires_at.getTime() <= now.getTime()) {
    return { outcome: "DENY", denyReason: "delegation_expired" };
  }
  // 4. 행위 범위 — 명시적 허용 외 Deny (PLAN §4.1 default)
  if (!delegation.action_set.includes(action_type)) {
    return { outcome: "DENY", denyReason: "action_not_allowed" };
  }

  // 5. fixture 등록 확인 — list_test_contacts(요청 행 없음) 외 전 행위 필수
  if (action_type !== "list_test_contacts" && fixture === null) {
    return { outcome: "DENY", denyReason: "fixture_unknown" };
  }

  // 6. 수신처 일치 — send_test_email 한정 (계획서 §4.1-5)
  if (
    action_type === "send_test_email" &&
    (delegation.allowed_recipient === null ||
      recipient !== delegation.allowed_recipient)
  ) {
    return { outcome: "DENY", denyReason: "recipient_not_allowed" };
  }

  // 7. 등급 판정 — fixture 메타데이터에서만 도출 (불변식 6)
  return { outcome: "ALLOW", level: levelFor(action_type, fixture) };
}

/**
 * 등급 매핑 (PLAN §4.2):
 * - list_test_contacts → L0 (통상 이 함수는 호출되지 않음 — 요청 행 없음. 완전성)
 * - create_draft → L1 (초안 저장, 분류 무관)
 * - send_test_email + PUBLIC → L2 / RESTRICTED_FIXTURE → L3
 */
function levelFor(
  actionType: ActionType,
  fixture: PolicyFixtureRef | null
): ProtectionLevel {
  if (actionType === "list_test_contacts") {
    return "L0";
  }
  if (actionType === "create_draft") {
    return "L1";
  }
  // send_test_email — fixture는 5단계에서 Non-null 검증 완료
  const classification: DataClassification = fixture?.data_classification ?? "PUBLIC";
  return classification === "PUBLIC" ? "L2" : "L3";
}

/* ---------- digest 바인딩 (ADR-003 불변식 4·5, 결정 D-5/D-6) ---------- */

/**
 * action_hash 입력 — 정책 판정 스냅샷 (불변식 5 열거 전체).
 * request_id는 앱에서 UUID를 선발급해 포함시킨다 (INSERT 전 계산 가능).
 * expires_at는 ISO-8601 UTC 문자열로 정규화해 넘긴다.
 */
export interface ActionHashFields {
  action_type: ActionType;
  /** 실행 대상 — 현재는 recipient (requests.target). */
  target: string;
  /** fixtures.digest (원문 내용 digest — 002 규칙). */
  fixture_digest: string;
  policy_version: string;
  delegation_id: string;
  request_id: string;
  expires_at: string;
}

/** requests.action_hash — 스냅샷 불변 바인딩 (INSERT 후 갱신 경로 없음). */
export function computeActionHash(fields: ActionHashFields): string {
  return digestOf({
    action_type: fields.action_type,
    target: fields.target,
    fixture_digest: fields.fixture_digest,
    policy_version: fields.policy_version,
    delegation_id: fields.delegation_id,
    request_id: fields.request_id,
    expires_at: fields.expires_at,
  });
}

/**
 * input_hash 입력 — 멱등 비교용 payload (결정 D-6).
 * action_hash는 request_id를 포함하므로 재전송(다른 행) 비교에 사용 불가 —
 * payload-only 해시를 별도 컬럼(requests.input_hash)에 저장해 비교한다.
 */
export interface InputHashFields {
  delegation_id: string;
  action_type: ActionType;
  recipient: string;
  fixture_id: string;
}

/** requests.input_hash — 동일 key 재전송 시 payload 동일성 판정용. */
export function computeInputHash(fields: InputHashFields): string {
  return digestOf({
    delegation_id: fields.delegation_id,
    action_type: fields.action_type,
    recipient: fields.recipient,
    fixture_id: fields.fixture_id,
  });
}