import { test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign as cryptoSign } from "node:crypto";
import {
  WITNESS_ACK_DOMAIN,
  receiptCanonical,
  verifyReceiptSignature,
  computeReviewUntil,
} from "../dist/index.js";

/* 시험용 임시 키 쌍 — 매 실행 새로 생성 (비밀 아님, 컨테이너 외부 미보존) */
const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const PUBLIC_PEM = publicKey.export({ type: "spki", format: "pem" });

const RECEIPT_BODY = {
  witness_id: "witness-test-instance",
  request_id: "9a8b7c6d-5e4f-3a2b-1c0d-9e8f7a6b5c4d",
  action_hash:
    "a498d13d866ad95fe7c260cbe4b6ffbfda06a83b13fbe830ce550c061d258c35",
  signed_at: "2026-12-26T00:00:00.000Z",
};

function signReceipt(body) {
  const signature = cryptoSign(
    null,
    Buffer.from(receiptCanonical(body), "utf8"),
    privateKey
  ).toString("base64");
  return { ...body, signature };
}

/* ---------- receipt canonical (ADR-003 불변식 5 — 도메인 분리) ---------- */

test("receiptCanonical: 도메인 상수 포함 + 키 정렬 안정성", () => {
  assert.equal(WITNESS_ACK_DOMAIN, "rs-witness-ack-v1");
  const canon = receiptCanonical(RECEIPT_BODY);
  assert.ok(canon.includes('"domain":"rs-witness-ack-v1"'), canon);
  // 키 삽입 순서가 달라도 동일
  const reordered = receiptCanonical({
    signed_at: RECEIPT_BODY.signed_at,
    action_hash: RECEIPT_BODY.action_hash,
    request_id: RECEIPT_BODY.request_id,
    witness_id: RECEIPT_BODY.witness_id,
  });
  assert.equal(reordered, canon);
});

/* ---------- 서명 검증 (RS-T09 — 위조·변조 거부) ---------- */

test("verifyReceiptSignature: 정상 서명 통과", () => {
  const receipt = signReceipt(RECEIPT_BODY);
  assert.equal(verifyReceiptSignature(PUBLIC_PEM, receipt), true);
});

test("verifyReceiptSignature: signature 변조 거부", () => {
  const receipt = signReceipt(RECEIPT_BODY);
  const tampered = `${receipt.signature.slice(0, -4)}AAAA`;
  assert.equal(
    verifyReceiptSignature(PUBLIC_PEM, { ...receipt, signature: tampered }),
    false
  );
});

test("verifyReceiptSignature: action_hash 불일치 거부 (스냅샷 변조)", () => {
  const receipt = signReceipt(RECEIPT_BODY);
  assert.equal(
    verifyReceiptSignature(PUBLIC_PEM, {
      ...receipt,
      action_hash: "f".repeat(64),
    }),
    false
  );
});

test("verifyReceiptSignature: witness_id 불일치 거부 (instance ID 바인딩)", () => {
  const receipt = signReceipt(RECEIPT_BODY);
  assert.equal(
    verifyReceiptSignature(PUBLIC_PEM, {
      ...receipt,
      witness_id: "other-instance",
    }),
    false
  );
});

test("verifyReceiptSignature: request_id 불일치 거부", () => {
  const receipt = signReceipt(RECEIPT_BODY);
  assert.equal(
    verifyReceiptSignature(PUBLIC_PEM, {
      ...receipt,
      request_id: "11111111-2222-4333-8444-555555555555",
    }),
    false
  );
});

test("verifyReceiptSignature: signed_at 변조 거부 (재서명 공격 차단)", () => {
  const receipt = signReceipt(RECEIPT_BODY);
  assert.equal(
    verifyReceiptSignature(PUBLIC_PEM, {
      ...receipt,
      signed_at: "2026-12-26T00:00:01.000Z",
    }),
    false
  );
});

test("verifyReceiptSignature: 다른 키로 위조 거부", () => {
  const { privateKey: otherKey } = generateKeyPairSync("ed25519");
  const forged = {
    ...RECEIPT_BODY,
    signature: cryptoSign(
      null,
      Buffer.from(receiptCanonical(RECEIPT_BODY), "utf8"),
      otherKey
    ).toString("base64"),
  };
  assert.equal(verifyReceiptSignature(PUBLIC_PEM, forged), false);
});

test("verifyReceiptSignature: 잘못된 공개키 PEM → false (예외 미전파)", () => {
  const receipt = signReceipt(RECEIPT_BODY);
  assert.equal(verifyReceiptSignature("not-a-pem", receipt), false);
  assert.equal(verifyReceiptSignature("", receipt), false);
});

/* ---------- 검토시간 계산 (PLAN §4.3 step 5) ---------- */

const ACK_AT = new Date("2026-12-26T00:00:00.000Z");

test("computeReviewUntil: ack + window (만료 전 정상 경로)", () => {
  const expires = new Date("2026-12-26T00:30:00.000Z");
  const until = computeReviewUntil(ACK_AT, 60, expires);
  assert.equal(until.toISOString(), "2026-12-26T00:01:00.000Z");
});

test("computeReviewUntil: 경계 — window 끝이 만료와 동일", () => {
  const expires = new Date("2026-12-26T00:01:00.000Z");
  const until = computeReviewUntil(ACK_AT, 60, expires);
  assert.equal(until.toISOString(), "2026-12-26T00:01:00.000Z");
});

test("computeReviewUntil: 만료 임박 — min(ack+window, expires)", () => {
  const expires = new Date("2026-12-26T00:00:30.000Z");
  const until = computeReviewUntil(ACK_AT, 60, expires);
  assert.equal(until.toISOString(), "2026-12-26T00:00:30.000Z");
});

test("computeReviewUntil: 만료 NULL — window 끝만 (방어 분기)", () => {
  const until = computeReviewUntil(ACK_AT, 60, null);
  assert.equal(until.toISOString(), "2026-12-26T00:01:00.000Z");
});