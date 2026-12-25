import { test } from "node:test";
import assert from "node:assert/strict";
import {
  canTransition,
  assertTransition,
  nextStates,
  isTerminal,
  transitionsCoverAllStatuses,
  InvalidTransitionError,
} from "../dist/index.js";
import {
  REQUEST_STATUSES,
  TERMINAL_REQUEST_STATUSES,
} from "@rs-dots/contracts";

test("완전성: 12개 상태 전체에 전이 정의 존재", () => {
  assert.equal(transitionsCoverAllStatuses(), true);
});

test("초기 상태: 신규 요청은 RECEIVED만 허용 (PLAN §5.2 [*] --> RECEIVED)", () => {
  assert.deepEqual([...nextStates(null)], ["RECEIVED"]);
  assert.equal(canTransition(null, "RECEIVED"), true);
  assert.equal(canTransition(null, "READY"), false);
});

test("유효 전이: PLAN §5.2 주요 경로 스팟체크", () => {
  // L3 정상 경로: RECEIVED → WAITING_ACK → REVIEW_WINDOW → READY → SENDING → EXECUTED
  assert.equal(canTransition("RECEIVED", "WAITING_ACK"), true);
  assert.equal(canTransition("WAITING_ACK", "REVIEW_WINDOW"), true);
  assert.equal(canTransition("REVIEW_WINDOW", "READY"), true);
  assert.equal(canTransition("READY", "SENDING"), true);
  assert.equal(canTransition("SENDING", "EXECUTED"), true);
  // L0/L1 경로: RECEIVED → READY → EXECUTED
  assert.equal(canTransition("RECEIVED", "READY"), true);
  assert.equal(canTransition("READY", "EXECUTED"), true);
  // 거부: REVIEW_WINDOW → VETOED
  assert.equal(canTransition("REVIEW_WINDOW", "VETOED"), true);
  // 철회: WAITING_ACK / REVIEW_WINDOW / READY → REVOKED
  assert.equal(canTransition("WAITING_ACK", "REVOKED"), true);
  assert.equal(canTransition("REVIEW_WINDOW", "REVOKED"), true);
  assert.equal(canTransition("READY", "REVOKED"), true);
  // 만료: 각 대기 상태에서 EXPIRED
  assert.equal(canTransition("WAITING_ACK", "EXPIRED"), true);
  assert.equal(canTransition("REVIEW_WINDOW", "EXPIRED"), true);
  assert.equal(canTransition("READY", "EXPIRED"), true);
  // 실패/불확실: SENDING → FAILED / DELIVERY_UNKNOWN, READY → FAILED, RECEIVED → DENIED
  assert.equal(canTransition("SENDING", "FAILED"), true);
  assert.equal(canTransition("SENDING", "DELIVERY_UNKNOWN"), true);
  assert.equal(canTransition("READY", "FAILED"), true);
  assert.equal(canTransition("RECEIVED", "DENIED"), true);
});

test("무효 전이 거부", () => {
  // 단계 건너뛰기 불가
  assert.equal(canTransition("RECEIVED", "EXECUTED"), false);
  assert.equal(canTransition("RECEIVED", "SENDING"), false);
  // 되돌아가기 불가
  assert.equal(canTransition("SENDING", "READY"), false);
  assert.equal(canTransition("WAITING_ACK", "RECEIVED"), false);
  // 자기 전이 불가
  for (const s of REQUEST_STATUSES) {
    assert.equal(canTransition(s, s), false, `자기 전이 허용됨: ${s}`);
  }
  assert.throws(() => assertTransition("RECEIVED", "EXECUTED"), InvalidTransitionError);
  assert.throws(() => assertTransition(null, "READY"), InvalidTransitionError);
});

test("종단 상태: outgoing 전이 전무", () => {
  for (const t of TERMINAL_REQUEST_STATUSES) {
    for (const to of REQUEST_STATUSES) {
      assert.equal(canTransition(t, to), false, `${t} → ${to} 허용되면 안 됨`);
    }
    assert.equal(isTerminal(t), true);
  }
  assert.equal(isTerminal("RECEIVED"), false);
  assert.equal(isTerminal("SENDING"), false);
  assert.equal(isTerminal("WAITING_ACK"), false);
});

test("assertTransition: 유효 전이는 예외 없음", () => {
  assert.doesNotThrow(() => assertTransition(null, "RECEIVED"));
  assert.doesNotThrow(() => assertTransition("READY", "SENDING"));
  assert.doesNotThrow(() => assertTransition("SENDING", "DELIVERY_UNKNOWN"));
});