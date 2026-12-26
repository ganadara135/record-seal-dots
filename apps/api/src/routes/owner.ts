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
import type { PoolClient } from "pg";
import { POLICY_VERSION } from "@rs-dots/core";
import {
  POST_OWNER_DELEGATIONS_BODY,
  POST_OWNER_INTENTS_BODY,
  POST_OWNER_VETO_BODY,
  UuidSchema,
} from "@rs-dots/contracts";
import { getAuthInfo, authSubject, ensureIdentity } from "../auth/identity.js";
import {
  appendAudit,
  DelegationRepo,
  IntentRepo,
  RequestRepo,
} from "../db/repositories.js";
import { shortId } from "../log.js";
import { sendError, zodMessage, type OwnerRouteDeps } from "./respond.js";

/** veto 결과 분기 (라우트가 HTTP 코드로 매핑). */
type VetoOutcome =
  | { kind: "vetoed"; fromStatus: string }
  | { kind: "already_vetoed" }
  | { kind: "too_late"; status: string }
  | { kind: "invalid_state"; status: string }
  | { kind: "not_found" };

const VETOABLE = ["WAITING_ACK", "REVIEW_WINDOW", "READY"] as const;

/**
 * veto 트랜잭션 (계획서 §4.7) — 선점(claim)과 동일 잠금 규율:
 * delegation → request 순서 FOR UPDATE + 조건부 상태 확인.
 * 커밋된 veto는 선점 재검증을 통과하지 못한다(claim이 READY가 아닌 행을
 * 보지 않음) — 역순(선점 커밋 후 veto)은 VETO_TOO_LATE로 정직 반환.
 */
async function commitVeto(
  pool: OwnerRouteDeps["pool"],
  requestId: string,
  principalId: string,
  actor: string,
  reason: string | undefined
): Promise<VetoOutcome> {
  const client: PoolClient = await pool.connect();
  try {
    // 0. 스코핑 선조회 (principal 범위 밖은 not_found — 존재 비노출)
    const pre = await client.query<{ status: string; delegation_id: string | null }>(
      `SELECT status, delegation_id FROM requests
       WHERE id = $1 AND principal_id = $2`,
      [requestId, principalId]
    );
    const preRow = pre.rows[0];
    if (preRow === undefined) {
      return { kind: "not_found" };
    }
    if (preRow.status === "VETOED") {
      return { kind: "already_vetoed" }; // 멱등
    }
    if (preRow.status === "SENDING" || preRow.status === "EXECUTED") {
      return { kind: "too_late", status: preRow.status };
    }
    if (!(VETOABLE as readonly string[]).includes(preRow.status)) {
      return { kind: "invalid_state", status: preRow.status };
    }

    // 1. 잠금 순서: delegation → request (claim과 동일 — 교착 방지)
    if (preRow.delegation_id !== null) {
      await client.query(`SELECT id FROM delegations WHERE id = $1 FOR UPDATE`, [
        preRow.delegation_id,
      ]);
    }
    const req = await client.query<{ status: string }>(
      `SELECT status FROM requests WHERE id = $1 FOR UPDATE`,
      [requestId]
    );
    const current = req.rows[0]?.status;
    if (current !== preRow.status) {
      // 선점/sweep 경합 — 최신 상태로 재분류
      if (current === "VETOED") return { kind: "already_vetoed" };
      if (current === "SENDING" || current === "EXECUTED") {
        return { kind: "too_late", status: current };
      }
      if (current === undefined || !(VETOABLE as readonly string[]).includes(current)) {
        return { kind: "invalid_state", status: current ?? "(gone)" };
      }
    }

    // 2. VETOED 전이 + 감사 (actor는 owner 신원 축약 — 토큰 전문 미기록)
    await client.query(`UPDATE requests SET status = 'VETOED' WHERE id = $1`, [requestId]);
    await appendAudit(client, {
      requestId,
      eventType: "veto_committed",
      actor,
      payload: {
        from_status: preRow.status,
        ...(reason === undefined || reason === "" ? {} : { reason }),
      },
    });
    await client.query("COMMIT");
    return { kind: "vetoed", fromStatus: preRow.status };
  } catch (err) {
    try {
      await client.query("ROLLBACK");
    } catch {
      /* ignore */
    }
    throw err;
  } finally {
    client.release();
  }
}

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

  // POST /api/owner/requests/:id/veto — 검토 대상 거부 (RS-D3 S4, 계획서 §4.7)
  app.post("/api/owner/requests/:id/veto", { preHandler: owner }, async (req, reply) => {
    const identity = await identityOf(req);
    if (identity === undefined) {
      await sendError(reply, 401, "unauthorized", "인증 정보가 없습니다.");
      return;
    }
    const params = UuidSchema.safeParse((req.params as { id?: string }).id);
    if (!params.success) {
      await sendError(reply, 400, "invalid_request", "request id가 UUID 형식이 아닙니다.");
      return;
    }
    const body = POST_OWNER_VETO_BODY.safeParse(req.body ?? {});
    if (!body.success) {
      await sendError(reply, 400, "invalid_request", zodMessage(body.error));
      return;
    }
    const outcome = await commitVeto(
      pool,
      params.data,
      identity.principalId,
      shortId(identity.sub),
      body.data.reason
    );
    switch (outcome.kind) {
      case "vetoed":
      case "already_vetoed":
        await reply.send({ request_id: params.data, status: "VETOED" });
        return;
      case "too_late":
        // PLAN §4.4 — 선점 커밋 이후 거부는 VETO_TOO_LATE. 접수된 메일은
        // 회수할 수 없음을 명시(메일 삭제는 veto 성공으로 간주하지 않는다).
        await sendError(
          reply,
          409,
          "veto_too_late",
          outcome.status === "EXECUTED"
            ? "이미 실행 완료(EXECUTED)되었습니다 — 접수된 메일은 회수할 수 없습니다."
            : "발송권이 이미 선점되었습니다(SENDING) — 거부가 발송을 차단할 수 없습니다.",
          params.data
        );
        return;
      case "invalid_state":
        await sendError(
          reply,
          409,
          "invalid_state",
          `거부할 수 없는 상태입니다: ${outcome.status}`,
          params.data
        );
        return;
      case "not_found":
      default:
        await sendError(reply, 404, "not_found", "요청을 찾을 수 없습니다.");
        return;
    }
  });
}