/**
 * Witness ACK 서명 스키마·검증 + 검토시간 계산 (RS-D3 S1).
 *
 * ADR-003 불변식 5: "서명에는 용도 구분 도메인과 instance ID를 포함한다."
 * - 서명 대상 = canonicalJson({domain, witness_id, request_id, action_hash,
 *   signed_at}) — domain은 고정 상수(rs-witness-ack-v1), witness_id는
 *   Witness instance ID.
 * - Ed25519(node:crypto 내장 — 외부 의존성 0). 검증 실패는 예외가 아닌
 *   false로 반환(호출 측에서 실행 차단 판정 — PLAN §4.3/RS-T09).
 * - 서명 생성은 Witness 서비스(apps/witness)만 수행한다. 이 모듈의 검증
 *   함수는 api와 검증 CLI가 공유한다(같은 스키마 — PLAN §5.1 "서버와 Witness는
 *   같은 스키마로 digest 검증을 수행한다").
 */

import { createPublicKey, verify as cryptoVerify } from "node:crypto";
import { canonicalJson } from "./canonical.js";

/** 서명 도메인 상수 — 용도 구분 (ADR-003 불변식 5). 변경 시 버전업. */
export const WITNESS_ACK_DOMAIN = "rs-witness-ack-v1";

/** Witness가 반환하는 receipt — receipts 테이블 행과 1:1. */
export interface WitnessReceipt {
  witness_id: string;
  request_id: string;
  action_hash: string;
  /** ISO-8601 UTC 문자열 (서명 대상 문자열과 동일 형태여야 함). */
  signed_at: string;
  /** Ed25519 서명 base64. */
  signature: string;
}

/**
 * 서명 대상 canonical 문자열 — witness(서명)과 api/CLI(검증)가 동일 함수를
 * 사용한다. signature 필드는 제외된다.
 */
export function receiptCanonical(
  receipt: Omit<WitnessReceipt, "signature">
): string {
  return canonicalJson({
    domain: WITNESS_ACK_DOMAIN,
    witness_id: receipt.witness_id,
    request_id: receipt.request_id,
    action_hash: receipt.action_hash,
    signed_at: receipt.signed_at,
  });
}

/**
 * receipt 서명 검증 (Ed25519, 공개키 PEM spki).
 * 공개키 파싱 실패·서명 형식 오류·불일치 모두 false — 예외를 던지지 않는다
 * (검증 실패 = 실행 차단, RS-T09).
 */
export function verifyReceiptSignature(
  publicKeyPem: string,
  receipt: WitnessReceipt
): boolean {
  try {
    const key = createPublicKey(publicKeyPem);
    return cryptoVerify(
      null,
      Buffer.from(receiptCanonical(receipt), "utf8"),
      key,
      Buffer.from(receipt.signature, "base64")
    );
  } catch {
    return false;
  }
}

/**
 * 검토시간 계산 — PLAN §4.3 step 5:
 * "ACK가 검증된 시각에 review_until = 현재 서버 시각 + 60초.
 *  요청 자체의 만료 시각을 넘기면 실행하지 않는다."
 * → min(ackVerifiedAt + window, requestExpiresAt). 만료 시각이 없으면
 *   window 끝만 반환 (요청 만료 NULL은 D2에서 위임 만료로 설정하므로
 *   정상 경로에서는 발생하지 않음 — 방어적 분기).
 */
export function computeReviewUntil(
  ackVerifiedAt: Date,
  windowSeconds: number,
  requestExpiresAt: Date | null
): Date {
  const windowEnd = new Date(ackVerifiedAt.getTime() + windowSeconds * 1000);
  if (requestExpiresAt === null) {
    return windowEnd;
  }
  return windowEnd.getTime() <= requestExpiresAt.getTime()
    ? windowEnd
    : requestExpiresAt;
}