/**
 * @rs-dots/core — 결정론적 정책/상태 코어 (순수 함수, I/O 없음).
 *
 * S1 스캐폴드 상태. 상태 머신(PLAN.md §5.2 1:1), canonical JSON(RFC 8785 방식),
 * SHA-256 digest는 D1-6에서 구현한다.
 * 불변식: docs/ADR-003-ENFORCEMENT.md (승인됨).
 */
export const CORE_PACKAGE = "@rs-dots/core";