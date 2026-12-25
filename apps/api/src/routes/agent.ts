/**
 * Agent API 라우트 (RS-D2 S2 — 세부 계획서 §4.5).
 *
 * 접근: rs.tools.read / rs.tools.write 스코프 (D1 가드 재사용).
 * 소유권 격리(ADR-003 불변식 3): 모든 조회에 connection 범위 WHERE 포함 —
 * 스코핑 실패는 404(존재 비노출), 정책 실패는 422+DENIED 행(계획서 D-8).
 *
 * 이 라우트들은 "요청 등록"만 제공한다 — 실행(SMTP)/veto/ACK는 노출하지
 * 않는다(ADR-003 불변식 2).
 */

import type { FastifyInstance, FastifyRequest } from "fastify";
import { DENY_REASONS } from "@rs-dots/core";
import {
  rsRequestActionInputSchema,
  rsRequestActionOutputSchema,
  UuidSchema,
  type ProtectionLevel,
  type RequestStatus,
} from "@rs-dots/contracts";
import { getAuthInfo, authSubject, ensureIdentity } from "../auth/identity.js";
import {
  AuditRepo,
  createRequestFlow,
  DelegationRepo,
  InputConflictError,
  NotFoundError,
  RequestRepo,
  type DelegationRow,
} from "../db/repositories.js";
import { sendError, zodMessage, type AgentRouteDeps } from "./respond.js";

/**
 * DENIED 행의 거부 사유 복원 — audit details(request_denied payload)에서.
 * 멱등 재전송이 DENIED를 재현할 때 사용 (결정론: 동일 입력 → 동일 결과).
 * MCP 도구(rs_request_action)에서도 재사용한다.
 */
export async function lookupDenyReason(pool: AgentRouteDeps["pool"], requestId: string): Promise<string | null> {
  const audit = new AuditRepo(pool);
  const events = await audit.listForRequest(requestId);
  for (const ev of events) {
    if (ev.event_type === "request_denied" && ev.details !== null) {
      try {
        const parsed = JSON.parse(ev.details) as { deny_reason?: unknown };
        if (typeof parsed.deny_reason === "string") {
          return parsed.deny_reason;
        }
      } catch {
        // details 파싱 실패 — 사유 없이 거부 재현
      }
    }
  }
  return null;
}

/** 상태별 사용자에게 보여줄 message (계획서 §4.7 — 진실성 원칙). */
export function statusMessage(
  status: string,
  level: string | null,
  replay: boolean
): string {
  if (replay) {
    return "동일 요청이 접수되어 있습니다 (idempotent replay). request_id 동일.";
  }
  switch (status) {
    case "EXECUTED":
      return level === "L1"
        ? "초안이 저장되었습니다."
        : "요청이 실행 완료되었습니다.";
    case "READY":
      return "발송 요청이 기록되었습니다. 실행 인프라 연결 후 발송됩니다 — 발송 성공을 의미하지 않습니다.";
    case "WAITING_ACK":
      return "요청이 접수되었습니다. 독립 확인(Witness) 및 검토 대기 중입니다.";
    default:
      return `현재 상태: ${status}.`;
  }
}

/** 위임 행 → 계약 요약 매핑 (REST 라우트와 MCP 도구 공용 — 단일 원천). */
export function delegationSummary(row: DelegationRow) {
  return {
    delegation_id: row.id,
    actions: row.action_set,
    // 계약은 배열 — D2는 단일 허용 수신처(PLAN §4.1)라 배열 1건으로 래핑 (결정 D-4)
    allowed_recipients: row.allowed_recipient === null ? [] : [row.allowed_recipient],
    valid_until: row.expires_at.toISOString(),
    max_actions: row.action_limit,
    revoked: row.revoked_at !== null,
  };
}

export function registerAgentRoutes(app: FastifyInstance, deps: AgentRouteDeps): void {
  const { pool, agentRead, agentWrite } = deps;
  const delegations = new DelegationRepo(pool);
  const requests = new RequestRepo(pool);

  async function identityOf(req: FastifyRequest) {
    const auth = getAuthInfo(req);
    if (auth === undefined) {
      return undefined;
    }
    return ensureIdentity(pool, authSubject(auth));
  }

  // GET /api/agent/delegations — 연결의 활성 위임 목록
  app.get("/api/agent/delegations", { preHandler: agentRead }, async (req, reply) => {
    const identity = await identityOf(req);
    if (identity === undefined) {
      await sendError(reply, 401, "unauthorized", "인증 정보가 없습니다.");
      return;
    }
    const rows = await delegations.listActiveByConnection(identity.connectionId);
    await reply.send(rows.map(delegationSummary));
  });

  // POST /api/agent/requests — 요청 등록 (실행 아님)
  app.post("/api/agent/requests", { preHandler: agentWrite }, async (req, reply) => {
    const identity = await identityOf(req);
    if (identity === undefined) {
      await sendError(reply, 401, "unauthorized", "인증 정보가 없습니다.");
      return;
    }
    const body = rsRequestActionInputSchema.safeParse(req.body);
    if (!body.success) {
      await sendError(reply, 400, "invalid_request", zodMessage(body.error));
      return;
    }
    const { delegation_id, action_type, recipient, fixture_id, idempotency_key } = body.data;
    if (!UuidSchema.safeParse(delegation_id).success) {
      await sendError(reply, 400, "invalid_request", "delegation_id가 UUID 형식이 아닙니다.");
      return;
    }
    try {
      const result = await createRequestFlow(pool, {
        principalId: identity.principalId,
        connectionId: identity.connectionId,
        delegationId: delegation_id,
        actionType: action_type,
        recipient,
        fixtureId: fixture_id,
        idempotencyKey: idempotency_key,
      });
      if (result.kind === "denied") {
        // 거부 기록은 저장됨(DENIED 행) — 422 + 사유 코드 (PLAN §4.2)
        const reason = result.denyReason;
        await sendError(
          reply,
          422,
          "policy_denied",
          `거부됨: ${DENY_REASONS[reason]} (사유 코드: ${reason})`,
          result.request.id
        );
        return;
      }
      const row = result.request;
      if (row.status === "DENIED") {
        // 이미 거부된 요청의 멱등 재전송 — 거부 재현(동일 입력 → 동일 결과).
        // 200을 주면 level-non-null 출력 계약과 모순되므로 422를 유지한다.
        const reason = await lookupDenyReason(pool, row.id);
        await sendError(
          reply,
          422,
          "policy_denied",
          reason === null
            ? "거부됨: 이 요청은 이미 거부되었습니다."
            : `거부됨: ${DENY_REASONS[reason as keyof typeof DENY_REASONS] ?? "이전 거부"} (사유 코드: ${reason})`,
          row.id
        );
        return;
      }
      const payload = {
        request_id: row.id,
        status: row.status as RequestStatus,
        level: row.level as ProtectionLevel,
        review_until: row.review_until === null ? null : row.review_until.toISOString(),
        message: statusMessage(row.status, row.level, result.kind === "replay"),
      };
      // 계약 검증(응답 shape 회귀 방지) — 실패는 서버 버그이므로 500
      const parsed = rsRequestActionOutputSchema.safeParse(payload);
      if (!parsed.success) {
        req.log.error("agent request response contract violation");
        await sendError(reply, 500, "internal_error", "응답 계약 검증에 실패했습니다.");
        return;
      }
      await reply.code(result.kind === "replay" ? 200 : 201).send(payload);
    } catch (err) {
      if (err instanceof NotFoundError) {
        await sendError(reply, 404, "not_found", "위임을 찾을 수 없습니다.");
        return;
      }
      if (err instanceof InputConflictError) {
        await sendError(
          reply,
          409,
          "idempotency_conflict",
          "동일 idempotency key로 다른 요청이 접수되어 있습니다.",
          err.existingRequestId
        );
        return;
      }
      throw err;
    }
  });

  // GET /api/agent/requests/:id — 소유 검증 후 상태 조회
  app.get("/api/agent/requests/:id", { preHandler: agentRead }, async (req, reply) => {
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
    const row = await requests.findOwnedById(params.data, identity.connectionId);
    if (row === null) {
      // 소유권 스코핑 — 타인 요청은 미존재와 구분 불가하게 404 (RS-T12)
      await sendError(reply, 404, "not_found", "요청을 찾을 수 없습니다.");
      return;
    }
    const executedAt = await requests.executedAtFromAudit(pool, row.id);
    await reply.send({
      request_id: row.id,
      status: row.status,
      level: row.level,
      review_until: row.review_until === null ? null : row.review_until.toISOString(),
      executed_at: executedAt,
      message: statusMessage(row.status, row.level, false),
    });
  });
}