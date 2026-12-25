/**
 * @rs-dots/core — 결정론적 정책/상태 코어 (순수 함수, I/O 없음).
 *
 * ADR-003 불변식 1: 정책 판정·상태 전이·digest 계산은 이 패키지의
 * 순수 함수/트랜잭션 로직이 수행하며, MCP/HTTP 계층은 변환만 담당한다.
 *
 * 구성 (RS-D1 계획서 §4 D1-6):
 * - state-machine: 요청 상태 전이 (PLAN.md §5.2 1:1)
 * - canonical: RFC 8785 방식 canonical JSON (결정 D-8)
 * - digest: SHA-256 (sha256Hex / digestOf)
 *
 * D2에서 추가 예정: 위임 판정, idempotency 집행 로직(트랜잭션은 apps/api db 계층과 결합).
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