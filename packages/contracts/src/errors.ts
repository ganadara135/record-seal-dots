/**
 * 에러 봉투 계약 (RS-D1 계획서 §4 D1-6).
 *
 * REST/MCP 외부 응답의 에러는 이 형태를 따른다. 내부 상세(스택, 쿼리,
 * 비밀)는 포함하지 않는다 — 로그 원칙(ADR-003 불변식 10)과 일치.
 */

import { z } from "zod";

export const ErrorEnvelopeSchema = z.object({
  /** 기계 판독 가능 에러 코드 (예: unauthorized, invalid_token, insufficient_scope, not_implemented). */
  error: z.string().min(1),
  /** 사용자에게 보여 줄 요약 문구(선택). 비밀/내부정보 포함 금지. */
  message: z.string().optional(),
  /** 관련 요청 ID(선택) — UUID. */
  request_id: z.string().optional(),
});
export type ErrorEnvelope = z.infer<typeof ErrorEnvelopeSchema>;