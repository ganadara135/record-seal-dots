/**
 * SHA-256 digest 유틸 — ADR-003 불변식 5.
 *
 * digest 규칙:
 * - sha256Hex(문자열) — UTF-8 바이트의 SHA-256 hex (소문자)
 * - digestOf(값) — SHA-256(canonicalJson(값))  ← 요청 action_hash 등 바인딩용
 * - fixture digest(db/migrations 002)는 규칙이 다르다: SHA-256(seeded_content 원문)
 *   — fixture는 canonical 직렬화 대상이 아닌 "원문 내용"의 digest이므로 별도 규칙.
 */

import { createHash } from "node:crypto";
import { canonicalJson } from "./canonical.js";

export function sha256Hex(input: string): string {
  return createHash("sha256").update(input, "utf8").digest("hex");
}

/** canonical JSON 직렬화 후 SHA-256 hex. 구현 간 안정적 동등성 보장 목적. */
export function digestOf(value: unknown): string {
  return sha256Hex(canonicalJson(value));
}