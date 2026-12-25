/**
 * 요청 상태 머신 — PLAN.md §5.2 stateDiagram의 1:1 순수 함수 구현.
 *
 * ADR-003 불변식 1(결정론적 Core), 8(상태 전이):
 * - 전이 판정만 담당하며 I/O를 하지 않는다(D2에서 DB 트랜잭션과 결합).
 * - 종단 상태에서의 임의 전이는 거부(InvalidTransitionError).
 * - 상태 집합/종단 표시는 @rs-dots/contracts가 단일 원천이다.
 */

import {
  REQUEST_STATUSES,
  TERMINAL_REQUEST_STATUSES,
  type RequestStatus,
} from "@rs-dots/contracts";

export class InvalidTransitionError extends Error {
  constructor(from: RequestStatus | null, to: RequestStatus) {
    super(
      `invalid request transition: ${from ?? "(new)"} → ${to}`
    );
    this.name = "InvalidTransitionError";
  }
}

/**
 * PLAN.md §5.2 전이표의 전체 매핑.
 * Record<RequestStatus, ...> 타입이 12개 상태 전체의 열거를 컴파일 시 강제한다.
 */
const TRANSITIONS: Readonly<Record<RequestStatus, readonly RequestStatus[]>> = {
  RECEIVED: ["DENIED", "READY", "WAITING_ACK"],
  WAITING_ACK: ["REVIEW_WINDOW", "EXPIRED", "VETOED", "REVOKED"],
  REVIEW_WINDOW: ["VETOED", "EXPIRED", "READY", "REVOKED"],
  READY: ["REVOKED", "VETOED", "EXPIRED", "EXECUTED", "SENDING", "FAILED"],
  SENDING: ["EXECUTED", "FAILED", "DELIVERY_UNKNOWN"],
  DENIED: [],
  VETOED: [],
  REVOKED: [],
  EXPIRED: [],
  EXECUTED: [],
  FAILED: [],
  DELIVERY_UNKNOWN: [],
};

/**
 * 다음에 허용되는 상태 목록.
 * from이 null이면 신규 요청(초기 상태 RECEIVED만 허용 — PLAN §5.2 `[*] --> RECEIVED`).
 */
export function nextStates(from: RequestStatus | null): readonly RequestStatus[] {
  return from === null ? ["RECEIVED"] : TRANSITIONS[from];
}

export function canTransition(from: RequestStatus | null, to: RequestStatus): boolean {
  return nextStates(from).includes(to);
}

/** 유효하지 않은 전이면 InvalidTransitionError를 던진다(D2 집행 계층의 예외 경로). */
export function assertTransition(from: RequestStatus | null, to: RequestStatus): void {
  if (!canTransition(from, to)) {
    throw new InvalidTransitionError(from, to);
  }
}

export function isTerminal(status: RequestStatus): boolean {
  return (TERMINAL_REQUEST_STATUSES as readonly string[]).includes(status);
}

/** 계약-구현 정합성 자체 점검: enum 전체가 TRANSITIONS에 정의되어 있는지 런타임에 확인. */
export function transitionsCoverAllStatuses(): boolean {
  return REQUEST_STATUSES.every(
    (s) => TRANSITIONS[s] !== undefined && Array.isArray(TRANSITIONS[s])
  );
}