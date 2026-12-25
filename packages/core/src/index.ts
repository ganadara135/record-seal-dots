/**
 * @rs-dots/core — 결정론적 정책/상태 코어 (순수 함수, I/O 없음).
 *
 * ADR-003 불변식 1: 정책 판정·상태 전이·digest 계산은 이 패키지의
 * 순수 함수/트랜잭션 로직이 수행하며, MCP/HTTP 계층은 변환만 담당한다.
 *
 * 구성 (RS-D1 계획서 §4 D1-6, RS-D2 계획서 §4.1, RS-D3 계획서 §4):
 * - state-machine: 요청 상태 전이 (PLAN.md §5.2 1:1)
 * - canonical: RFC 8785 방식 canonical JSON (결정 D-8)
 * - digest: SHA-256 (sha256Hex / digestOf)
 * - policy: 위임/정책 판정 + action/input hash (RS-D2 S1)
 * - witness: ACK 서명 스키마·검증 + 검토시간 계산 (RS-D3 S1)
 * - message: 테스트 이메일 구성 규칙 (RS-D3 S1, RS-T20)
 */

export {
  InvalidTransitionError,
  nextStates,
  canTransition,
  assertTransition,
  isTerminal,
  transitionsCoverAllStatuses,
} from "./state-machine.js";
export { canonicalJson } from "./canonical.js";
export { sha256Hex, digestOf } from "./digest.js";
export {
  POLICY_VERSION,
  DENY_REASONS,
  evaluateRequest,
  computeActionHash,
  computeInputHash,
} from "./policy.js";
export type {
  DenyReason,
  PolicyDecision,
  PolicyDelegationRef,
  PolicyFixtureRef,
  PolicyRequestInput,
  ActionHashFields,
  InputHashFields,
} from "./policy.js";
export {
  WITNESS_ACK_DOMAIN,
  receiptCanonical,
  verifyReceiptSignature,
  computeReviewUntil,
} from "./witness.js";
export type { WitnessReceipt } from "./witness.js";
export {
  MESSAGE_FROM,
  MESSAGE_ID_DOMAIN,
  buildMessageId,
  buildSubject,
  buildTestMessage,
  serializeEml,
} from "./message.js";
export type { TestMessage } from "./message.js";