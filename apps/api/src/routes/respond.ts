/**
 * 라우트 공통 헬퍼 (RS-D2 S2).
 *
 * - AuthHook 타입: 인증 preHandler 형태 (D1 stubs.ts에서 이관).
 * - 에러 응답: ErrorEnvelopeShape 기반 — 내부 상세(쿼리/스택/비밀) 포함 금지
 *   (ADR-003 불변식 10, contracts/errors.ts 원칙).
 */

import type { FastifyReply, FastifyRequest } from "fastify";
import type { Pool } from "pg";
import type { ZodError } from "zod";

export type AuthHook = (req: FastifyRequest, reply: FastifyReply) => Promise<void>;

export interface AgentRouteDeps {
  pool: Pool;
  agentRead: AuthHook;
  agentWrite: AuthHook;
}

export interface OwnerRouteDeps {
  pool: Pool;
  owner: AuthHook;
}

/** zod 실패를 안전한 한 줄 요약으로 변환 — 입력 값 원문 에코 금지. */
export function zodMessage(err: ZodError): string {
  const first = err.issues[0];
  if (first === undefined) {
    return "요청 형식이 올바르지 않습니다.";
  }
  const path = first.path.join(".");
  return path === ""
    ? "요청 형식이 올바르지 않습니다."
    : `요청 형식 오류: ${path} (${first.code})`;
}

/** 표준 에러 응답 — code는 기계 판독, message은 사용자에게 보여줄 요약. */
export async function sendError(
  reply: FastifyReply,
  status: number,
  code: string,
  message: string,
  requestId?: string
): Promise<void> {
  await reply.code(status).send({
    error: code,
    message,
    ...(requestId === undefined ? {} : { request_id: requestId }),
  });
}