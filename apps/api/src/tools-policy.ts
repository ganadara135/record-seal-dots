/**
 * RS-D2 MCP 도구 4종 (PLAN.md §6.1 — Agent 전용).
 *
 * ADR-003 불변식 2(노출 범위): 위임 조회·요청 등록·결과 조회만 제공한다.
 * 정책 변경·검토 ACK·veto·최종 실행·SMTP 자격증명은 어떤 경로로도 노출하지 않는다.
 *
 * 도구별 스코프 검사: 엔드포인트 훅은 any-of(read|write)이지만 도구 수준에서
 * 세분화한다 — 읽기 도구 rs.tools.read, rs_request_action rs.tools.write
 * (REST agent 라우트와 동일 규칙).
 *
 * 신원: transport가 요청별 authInfo를 전달(streamableHttp req.auth →
 * protocol extra.authInfo) — 토큰 sub → principal/connection 매핑은
 * auth/identity.ts (REST와 동일 규칙).
 */

import { performance } from "node:perf_hooks";
import type { Pool } from "pg";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { DENY_REASONS } from "@rs-dots/core";
import {
  rsGetScopeInputSchema,
  rsListTestContactsInputSchema,
  rsRequestActionInputSchema,
  rsGetRequestStatusInputSchema,
} from "@rs-dots/contracts";
import { authSubject, ensureIdentity } from "./auth/identity.js";
import {
  createRequestFlow,
  DelegationRepo,
  InputConflictError,
  NotFoundError,
  RequestRepo,
} from "./db/repositories.js";
import { delegationSummary, lookupDenyReason, statusMessage } from "./routes/agent.js";
import { logToolCall, textResult, type ToolDeps } from "./tools.js";
import { UUID_PATTERN } from "./validation.js";

const SCOPE_READ = "rs.tools.read";
const SCOPE_WRITE = "rs.tools.write";

export interface PolicyToolDeps extends ToolDeps {
  pool: Pool;
}

/** 도구별 스코프 부족 isError 결과. */
function insufficientScope(scope: string): CallToolResult {
  return textResult(
    { error: "insufficient_scope", message: `${scope} 스코프가 필요합니다.` },
    true
  );
}

/** 신원 조회 실패(이례) isError 결과. */
function unauthorizedResult(): CallToolResult {
  return textResult(
    { error: "unauthorized", message: "인증 정보가 없습니다." },
    true
  );
}

export function registerPolicyTools(server: McpServer, deps: PolicyToolDeps): void {
  const { store, pool, logger } = deps;
  const delegations = new DelegationRepo(pool);
  const requests = new RequestRepo(pool);

  /* ---------- rs_get_scope (읽기) ---------- */

  server.registerTool(
    "rs_get_scope",
    {
      title: "List active delegations",
      description:
        "현재 연결에 활성화된 위임 목록과 제한(허용 행위·수신처·만료·최대 작업 수)을 반환합니다. 읽기 전용이며 어떤 데이터도 변경하지 않습니다.",
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        destructiveHint: false,
        openWorldHint: false,
      },
      inputSchema: rsGetScopeInputSchema.shape,
    },
    async (_args, extra) => {
      const started = performance.now();
      const log = (ok: boolean, error?: string) =>
        logToolCall(store, logger, {
          tool: "rs_get_scope",
          sessionId: extra.sessionId,
          ok,
          ...(error === undefined ? {} : { error }),
          durationMs: performance.now() - started,
        });
      const auth = extra.authInfo;
      if (auth === undefined) {
        await log(false, "unauthorized");
        return unauthorizedResult();
      }
      if (!auth.scopes.includes(SCOPE_READ)) {
        await log(false, "insufficient_scope");
        return insufficientScope(SCOPE_READ);
      }
      try {
        const identity = await ensureIdentity(pool, authSubject(auth));
        const rows = await delegations.listActiveByConnection(identity.connectionId);
        await log(true);
        return textResult({ delegations: rows.map(delegationSummary) });
      } catch (err) {
        await log(false, "internal_error");
        logger.error("rs_get_scope failed", { error: err instanceof Error ? err.name : "Error" });
        return textResult(
          { error: "internal_error", message: "조회 중 내부 오류가 발생했습니다." },
          true
        );
      }
    }
  );

  /* ---------- rs_list_test_contacts (읽기 — L0) ---------- */

  server.registerTool(
    "rs_list_test_contacts",
    {
      title: "List allowed test contacts",
      description:
        "지정한 위임의 허용된 가상 수신처(L0)를 반환합니다. 읽기 전용 — 요청 기록을 만들지 않으며 최소 운영 로그만 남습니다. 위임이 만료·철회되었거나 범위 밖이면 isError를 반환합니다.",
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        destructiveHint: false,
        openWorldHint: false,
      },
      inputSchema: rsListTestContactsInputSchema.shape,
    },
    async (args, extra) => {
      const started = performance.now();
      const log = (ok: boolean, error?: string) =>
        logToolCall(store, logger, {
          tool: "rs_list_test_contacts",
          sessionId: extra.sessionId,
          ok,
          ...(error === undefined ? {} : { error }),
          durationMs: performance.now() - started,
        });
      const auth = extra.authInfo;
      if (auth === undefined) {
        await log(false, "unauthorized");
        return unauthorizedResult();
      }
      if (!auth.scopes.includes(SCOPE_READ)) {
        await log(false, "insufficient_scope");
        return insufficientScope(SCOPE_READ);
      }
      if (!UUID_PATTERN.test(args.delegation_id)) {
        await log(false, "invalid_request");
        return textResult(
          { error: "invalid_request", message: "delegation_id가 UUID 형식이 아닙니다." },
          true
        );
      }
      try {
        const identity = await ensureIdentity(pool, authSubject(auth));
        const row = await delegations.findForConnection(args.delegation_id, identity.connectionId);
        if (row === null) {
          await log(false, "not_found");
          return textResult(
            { error: "not_found", message: "위임을 찾을 수 없습니다." },
            true
          );
        }
        const now = Date.now();
        if (row.revoked_at !== null || row.expires_at.getTime() <= now) {
          await log(false, "delegation_inactive");
          return textResult(
            { error: "delegation_inactive", message: "활성 상태의 위임이 아닙니다 (철회 또는 만료)." },
            true
          );
        }
        if (!row.action_set.includes("list_test_contacts")) {
          await log(false, "action_not_allowed");
          return textResult(
            { error: "action_not_allowed", message: "이 위임의 허용 범위에 목록 조회가 없습니다." },
            true
          );
        }
        await log(true);
        return textResult({
          recipients: row.allowed_recipient === null ? [] : [row.allowed_recipient],
        });
      } catch (err) {
        await log(false, "internal_error");
        logger.error("rs_list_test_contacts failed", { error: err instanceof Error ? err.name : "Error" });
        return textResult(
          { error: "internal_error", message: "조회 중 내부 오류가 발생했습니다." },
          true
        );
      }
    }
  );

  /* ---------- rs_request_action (쓰기 — 요청 등록만) ---------- */

  server.registerTool(
    "rs_request_action",
    {
      title: "Request an action",
      description:
        "초안 저장(create_draft) 또는 Gmail SMTP 테스트 이메일 발송 요청(send_test_email)을 등록합니다. 요청 등록만 수행하며 실행하지 않습니다 — 실제 발송은 Gmail SMTP 테스트 경로(단일 허용 수신처, 서버에 등록된 고정 fixture)로만 이루어집니다. " +
        "동일 idempotency_key와 동일 payload면 같은 request_id가 반환되고, payload가 다르면 충돌(idempotency_conflict)이 반환됩니다. " +
        "READY/WAITING_ACK는 접수·기록 상태일 뿐 발송 성공이 아닙니다. 거부(DENIED)는 isError로 반환되며 deny_reason에 사유 코드가 있습니다.",
      annotations: {
        readOnlyHint: false,
        idempotentHint: true,
        destructiveHint: false,
        openWorldHint: false,
      },
      inputSchema: rsRequestActionInputSchema.shape,
    },
    async (args, extra) => {
      const started = performance.now();
      const log = (ok: boolean, error?: string, recordId?: string) =>
        logToolCall(store, logger, {
          tool: "rs_request_action",
          sessionId: extra.sessionId,
          ok,
          ...(error === undefined ? {} : { error }),
          ...(recordId === undefined ? {} : { recordId }),
          durationMs: performance.now() - started,
        });
      const auth = extra.authInfo;
      if (auth === undefined) {
        await log(false, "unauthorized");
        return unauthorizedResult();
      }
      if (!auth.scopes.includes(SCOPE_WRITE)) {
        await log(false, "insufficient_scope");
        return insufficientScope(SCOPE_WRITE);
      }
      if (!UUID_PATTERN.test(args.delegation_id)) {
        await log(false, "invalid_request");
        return textResult(
          { error: "invalid_request", message: "delegation_id가 UUID 형식이 아닙니다." },
          true
        );
      }
      try {
        const identity = await ensureIdentity(pool, authSubject(auth));
        const result = await createRequestFlow(pool, {
          principalId: identity.principalId,
          connectionId: identity.connectionId,
          delegationId: args.delegation_id,
          actionType: args.action_type,
          recipient: args.recipient,
          fixtureId: args.fixture_id,
          idempotencyKey: args.idempotency_key,
        });
        if (result.kind === "denied") {
          const reason = result.denyReason;
          await log(false, `policy_denied:${reason}`, result.request.id);
          return textResult(
            {
              status: "DENIED",
              request_id: result.request.id,
              deny_reason: reason,
              message: `거부됨: ${DENY_REASONS[reason]} (사유 코드: ${reason}).`,
            },
            true
          );
        }
        const row = result.request;
        if (row.status === "DENIED") {
          // 멱등 재전송이 DENIED인 요청 — 거부 재현(동일 입력 → 동일 결과)
          const reason = await lookupDenyReason(pool, row.id);
          await log(false, `policy_denied:${reason ?? "unknown"}`, row.id);
          return textResult(
            {
              status: "DENIED",
              request_id: row.id,
              deny_reason: reason ?? "unknown",
              message:
                reason === null
                  ? "거부됨: 이 요청은 이미 거부되었습니다."
                  : `거부됨: ${DENY_REASONS[reason as keyof typeof DENY_REASONS] ?? "이전 거부"} (사유 코드: ${reason}).`,
            },
            true
          );
        }
        await log(true, undefined, row.id);
        return textResult({
          request_id: row.id,
          status: row.status,
          level: row.level,
          review_until: row.review_until === null ? null : row.review_until.toISOString(),
          message: statusMessage(row.status, row.level, result.kind === "replay"),
        });
      } catch (err) {
        if (err instanceof NotFoundError) {
          await log(false, "not_found");
          return textResult(
            { error: "not_found", message: "위임을 찾을 수 없습니다." },
            true
          );
        }
        if (err instanceof InputConflictError) {
          await log(false, "idempotency_conflict", err.existingRequestId);
          return textResult(
            {
              error: "idempotency_conflict",
              request_id: err.existingRequestId,
              message: "동일 idempotency key로 다른 요청이 접수되어 있습니다.",
            },
            true
          );
        }
        await log(false, "internal_error");
        logger.error("rs_request_action failed", { error: err instanceof Error ? err.name : "Error" });
        return textResult(
          { error: "internal_error", message: "요청 등록 중 내부 오류가 발생했습니다. 잠시 후 다시 시도하세요." },
          true
        );
      }
    }
  );

  /* ---------- rs_get_request_status (읽기) ---------- */

  server.registerTool(
    "rs_get_request_status",
    {
      title: "Get request status",
      description:
        "request_id로 본인 요청의 상태·등급·검토 시각을 조회합니다. 읽기 전용 — 소유 연결 밖의 요청은 찾을 수 없음으로 반환됩니다. " +
        "WAITING_ACK/REVIEW_WINDOW 상태이면 완료로 안내하지 말고 접수 ID와 재조회 절차를 보고하세요.",
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        destructiveHint: false,
        openWorldHint: false,
      },
      inputSchema: rsGetRequestStatusInputSchema.shape,
    },
    async (args, extra) => {
      const started = performance.now();
      const log = (ok: boolean, error?: string, recordId?: string) =>
        logToolCall(store, logger, {
          tool: "rs_get_request_status",
          sessionId: extra.sessionId,
          ok,
          ...(error === undefined ? {} : { error }),
          ...(recordId === undefined ? {} : { recordId }),
          durationMs: performance.now() - started,
        });
      const auth = extra.authInfo;
      if (auth === undefined) {
        await log(false, "unauthorized");
        return unauthorizedResult();
      }
      if (!auth.scopes.includes(SCOPE_READ)) {
        await log(false, "insufficient_scope");
        return insufficientScope(SCOPE_READ);
      }
      try {
        const identity = await ensureIdentity(pool, authSubject(auth));
        const row = await requests.findOwnedById(args.request_id, identity.connectionId);
        if (row === null) {
          await log(false, "not_found");
          return textResult(
            { error: "not_found", message: "요청을 찾을 수 없습니다." },
            true
          );
        }
        const executedAt = await requests.executedAtFromAudit(pool, row.id);
        await log(true, undefined, row.id);
        return textResult({
          request_id: row.id,
          status: row.status,
          level: row.level,
          review_until: row.review_until === null ? null : row.review_until.toISOString(),
          executed_at: executedAt,
          message: statusMessage(row.status, row.level, false),
        });
      } catch (err) {
        await log(false, "internal_error", args.request_id);
        logger.error("rs_get_request_status failed", { error: err instanceof Error ? err.name : "Error" });
        return textResult(
          { error: "internal_error", message: "조회 중 내부 오류가 발생했습니다." },
          true
        );
      }
    }
  );
}

/** AuthInfo 타입 재수출 — 테스트/도구가 도구별 스코프 상수를 참조할 때 사용. */
export type { AuthInfo };