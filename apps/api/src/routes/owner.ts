/**
 * Owner API 라우트 (RS-D2 S2 — 세부 계획서 §4.4).
 *
 * 접근: rs.owner 스코프 (authOwner preHandler). Agent 토큰은 미들웨어에서
 * 403 거부(ADR-003 불변식 2 — Owner API는 Agent 토큰 거부).
 * principal 매핑: 토큰 sub → principals/agent_connections lazy upsert
 * (auth/identity.ts). 모든 조회는 principal/connection 범위 WHERE 포함.
 *
 * veto는 501 유지 — 검토시간/veto 집행은 D3 (계획서 §3 범위 경계).
 */

import type { FastifyInstance, FastifyRequest } from "fastify";
import { POLICY_VERSION } from "@rs-dots/core";
import {
  POST_OWNER_DELEGATIONS_BODY,
  POST_OWNER_INTENTS_BODY,
  UuidSchema,
} from "@rs-dots/contracts";
import { getAuthInfo, authSubject, ensureIdentity } from "../auth/identity.js";
import { DelegationRepo, IntentRepo, RequestRepo } from "../db/repositories.js";
import { sendError, zodMessage, type OwnerRouteDeps } from "./respond.js";

const NOT_IMPLEMENTED_D3 = {
  error: "not_implemented",
  message:
    "veto(검토시간 중 거부)는 D3에서 구현됩니다 — 현재 요청 상태 조회만 가능합니다 (계획서 §3).",
};

export function registerOwnerRoutes(app: FastifyInstance, deps: OwnerRouteDeps): void {
  const { pool, owner } = deps;
  const intents = new IntentRepo(pool);
  const delegations = new DelegationRepo(pool);
  const requests = new RequestRepo(pool);

  /** 토큰 신원 → identity. preHandler 통과 후이므로 AuthInfo는 존재해야 한다. */
  async function identityOf(req: FastifyRequest) {
    const auth = getAuthInfo(req);
    if (auth === undefined) {
      // preHandler 누락 등 이례 — 401이 안전 기본값
      return undefined;
    }
    return ensureIdentity(pool, authSubject(auth));
  }

  // POST /api/owner/intents — 의도 생성
  app.post("/api/owner/intents", { preHandler: owner }, async (req, reply) => {
    const identity = await identityOf(req);
    if (identity === undefined) {
      await sendError(reply, 401, "unauthorized", "인증 정보가 없습니다.");
      return;
    }
    const body = POST_OWNER_INTENTS_BODY.safeParse(req.body);
    if (!body.success) {
      await sendError(reply, 400, "invalid_request", zodMessage(body.error));
      return;
    }
    const intent = await intents.create(identity.principalId, body.data.description);
    await reply.code(201).send({ intent_id: intent.id, version: intent.version });
  });

  // POST /api/owner/delegations — 위임 등록
  app.post("/api/owner/delegations", { preHandler: owner }, async (req, reply) => {
    const identity = await identityOf(req);
    if (identity === undefined) {
      await sendError(reply, 401, "unauthorized", "인증 정보가 없습니다.");
      return;
    }
    const body = POST_OWNER_DELEGATIONS_BODY.safeParse(req.body);
    if (!body.success) {
      await sendError(reply, 400, "invalid_request", zodMessage(body.error));
      return;
    }
    const { intent_id, connection_id, allowed_actions, allowed_recipient, valid_until_minutes, max_actions } =
      body.data;
    // UUID 형식 사전 검증 — DB uuid 파싱 오류(500) 방지
    if (!UuidSchema.safeParse(intent_id).success || !UuidSchema.safeParse(connection_id).success) {
      await sendError(reply, 400, "invalid_request", "intent_id/connection_id가 UUID 형식이 아닙니다.");
      return;
    }
    // 스코핑: intent·connection 모두 본인 principal 범위 — 밖이면 404 (존재 비노출)
    const intent = await intents.getOwned(intent_id, identity.principalId);
    if (intent === null) {
      await sendError(reply, 404, "not_found", "의도를 찾을 수 없습니다.");
      return;
    }
    const conn = await pool.query<{ id: string }>(
      `SELECT id FROM agent_connections
       WHERE id = $1 AND principal_id = $2 AND active = TRUE`,
      [connection_id, identity.principalId]
    );
    if (conn.rows[0] === undefined) {
      await sendError(reply, 404, "not_found", "연결을 찾을 수 없습니다.");
      return;
    }
    const expiresAt = new Date(Date.now() + valid_until_minutes * 60_000);
    const row = await delegations.create({
      intentId: intent_id,
      connectionId: connection_id,
      actionSet: allowed_actions,
      allowedRecipient: allowed_recipient,
      expiresAt,
      actionLimit: max_actions ?? null,
      // 고정 정책 버전 (PLAN §4.1 — 사용자 승인 없이 완화 불가)
      policyVersion: POLICY_VERSION,
    });
    await reply
      .code(201)
      .send({ delegation_id: row.id, expires_at: row.expires_at.toISOString(), revoked: false });
  });

  // POST /api/owner/delegations/:id/revoke — 위임 철회 (멱등)
  app.post("/api/owner/delegations/:id/revoke", { preHandler: owner }, async (req, reply) => {
    const identity = await identityOf(req);
    if (identity === undefined) {
      await sendError(reply, 401, "unauthorized", "인증 정보가 없습니다.");
      return;
    }
    const params = UuidSchema.safeParse((req.params as { id?: string }).id);
    if (!params.success) {
      await sendError(reply, 400, "invalid_request", "delegation id가 UUID 형식이 아닙니다.");
      return;
    }
    const row = await delegations.revoke(params.data, identity.principalId);
    if (row === null) {
      await sendError(reply, 404, "not_found", "위임을 찾을 수 없습니다.");
      return;
    }
    await reply.send({ delegation_id: row.id, revoked: true });
  });

  // GET /api/owner/connections — 본인 principal의 연결 목록 (RS-D2 추가 계약)
  app.get("/api/owner/connections", { preHandler: owner }, async (req, reply) => {
    const identity = await identityOf(req);
    if (identity === undefined) {
      await sendError(reply, 401, "unauthorized", "인증 정보가 없습니다.");
      return;
    }
    const res = await pool.query<{
      connection_id: string;
      auth_subject: string;
      active: boolean;
      created_at: Date;
      last_seen_at: Date | null;
    }>(
      `SELECT id AS connection_id, auth_subject, active, created_at, last_seen_at
       FROM agent_connections WHERE principal_id = $1 ORDER BY created_at`,
      [identity.principalId]
    );
    await reply.send({
      connections: res.rows.map((r) => ({
        connection_id: r.connection_id,
        auth_subject: r.auth_subject,
        active: r.active,
        created_at: r.created_at.toISOString(),
        last_seen_at: r.last_seen_at === null ? null : r.last_seen_at.toISOString(),
      })),
    });
  });

  // GET /api/owner/requests — 본인 요청 요약 목록
  app.get("/api/owner/requests", { preHandler: owner }, async (req, reply) => {
    const identity = await identityOf(req);
    if (identity === undefined) {
      await sendError(reply, 401, "unauthorized", "인증 정보가 없습니다.");
      return;
    }
    const rows = await requests.listByPrincipal(identity.principalId);
    await reply.send({
      requests: rows.map((r) => ({
        request_id: r.id,
        action_type: r.action_type,
        target: r.target,
        fixture_id: r.fixture_id,
        level: r.level,
        status: r.status,
        created_at: r.created_at.toISOString(),
        expires_at: r.expires_at === null ? null : r.expires_at.toISOString(),
        review_until: r.review_until === null ? null : r.review_until.toISOString(),
      })),
    });
  });

  // POST /api/owner/requests/:id/veto — D3 유지 (검토시간+veto 집행)
  app.post("/api/owner/requests/:id/veto", { preHandler: owner }, async (_req, reply) => {
    await reply.code(501).send(NOT_IMPLEMENTED_D3);
  });
}