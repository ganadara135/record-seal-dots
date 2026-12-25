/**
 * API 계약 스터브 라우트 (계획서 §4 D1-4, PLAN.md §6.1/§6.2).
 *
 * D1은 계약(경로·역할·스코프 가드)만 설치하고 핸들러는 501을 반환한다.
 * 실제 구현: agent 라우트 → D2, owner 라우트 → D4.
 * 목적: 권한 차단 시험(RS-T12 preview) — 스코프 불일치는 403, 일관된 역할은 501.
 */

import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

export type AuthHook = (req: FastifyRequest, reply: FastifyReply) => Promise<void>;

export interface StubHookSet {
  agentRead: AuthHook;
  agentWrite: AuthHook;
  owner: AuthHook;
}

const NOT_IMPLEMENTED_BODY = {
  error: "not_implemented",
  message:
    "D2/D4 구현 대기 — 계약 전용 스터브입니다 (PLAN.md §6.1/§6.2, RS-D1 계획서 §4).",
};

async function notImplHandler(_req: FastifyRequest, reply: FastifyReply): Promise<void> {
  await reply.code(501).send(NOT_IMPLEMENTED_BODY);
}

export function registerStubRoutes(app: FastifyInstance, hooks: StubHookSet): void {
  // Agent (rs.tools.*) — D2에서 구현
  app.get("/api/agent/delegations", { preHandler: hooks.agentRead }, notImplHandler);
  app.post("/api/agent/requests", { preHandler: hooks.agentWrite }, notImplHandler);
  app.get("/api/agent/requests/:id", { preHandler: hooks.agentRead }, notImplHandler);

  // Owner (rs.owner) — D4에서 구현. Agent 토큰은 미들웨어에서 403 거부.
  app.post("/api/owner/intents", { preHandler: hooks.owner }, notImplHandler);
  app.post("/api/owner/delegations", { preHandler: hooks.owner }, notImplHandler);
  app.post("/api/owner/delegations/:id/revoke", { preHandler: hooks.owner }, notImplHandler);
  app.get("/api/owner/requests", { preHandler: hooks.owner }, notImplHandler);
  app.post("/api/owner/requests/:id/veto", { preHandler: hooks.owner }, notImplHandler);
}