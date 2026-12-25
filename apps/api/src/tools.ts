/**
 * RS-D0 MCP Tool 정의.
 *
 * PLAN.md §2.3 (RS-D0) 범위에 따라 다음 세 도구만 제공한다.
 * - rs_ping: 서버 상태 확인 (읽기)
 * - rs_create_test_record: 비민감 테스트 기록 생성 (쓰기, 서버가 UUID/생성시간 발급)
 * - rs_get_test_record: record_id로 기록 조회 (읽기)
 *
 * 정책 변경·검토 ACK·veto·실행·발송 기능은 의도적으로 포함하지 않는다(D1 이후 범위).
 */

import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { SERVER_NAME, SERVER_VERSION } from "./config.js";
import type { RecordStore } from "./db/index.js";
import type { Logger } from "./log.js";
import { safeErrorText, shortId } from "./log.js";
import {
  DEFAULT_LABEL,
  LABEL_MAX_LENGTH,
  LABEL_PATTERN,
  UUID_PATTERN,
  normalizeLabel,
} from "./validation.js";

const TOOL_SOURCE = "mcp";

export interface ToolDeps {
  store: RecordStore;
  logger: Logger;
}

export function textResult(payload: unknown, isError = false): CallToolResult {
  const result: CallToolResult = {
    content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
  };
  if (isError) {
    result.isError = true;
  }
  return result;
}

interface CallLogFields {
  tool: string;
  sessionId: string | undefined;
  ok: boolean;
  error?: string;
  recordId?: string;
  durationMs: number;
}

export async function logToolCall(store: RecordStore, logger: Logger, fields: CallLogFields): Promise<void> {
  const durationMs = Math.round(fields.durationMs * 10) / 10;
  try {
    await store.logMcpCall({
      ts: new Date().toISOString(),
      session_id: fields.sessionId === undefined ? null : shortId(fields.sessionId),
      tool_name: fields.tool,
      ok: fields.ok,
      error: fields.error ?? null,
      record_id: fields.recordId ?? null,
      duration_ms: durationMs,
    });
  } catch (err) {
    // 로그 실패가 도구 응답을 실패로 바꾸지 않는다.
    logger.error("mcp call log persist failed", {
      tool: fields.tool,
      error: safeErrorText(err),
    });
  }
  logger.info("tool call completed", {
    tool: fields.tool,
    session: shortId(fields.sessionId),
    ok: fields.ok,
    duration_ms: durationMs,
    ...(fields.recordId !== undefined ? { record_id: fields.recordId } : {}),
    ...(fields.error !== undefined ? { error: fields.error } : {}),
  });
}

export function registerTools(server: McpServer, deps: ToolDeps): void {
  const { store, logger } = deps;

  server.registerTool(
    "rs_ping",
    {
      title: "Record Seal ping",
      description:
        "Record Seal D0 probe 서버의 상태를 확인합니다. 입력이 없으며 서버 상태와 현재 서버 시각(UTC ISO-8601)을 반환합니다. 읽기 전용이며 어떤 데이터도 변경하지 않습니다.",
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        destructiveHint: false,
        openWorldHint: false,
      },
    },
    async (extra) => {
      const started = performance.now();
      const payload = {
        status: "ok",
        service: SERVER_NAME,
        version: SERVER_VERSION,
        time: new Date().toISOString(),
        uptime_s: Math.round(process.uptime()),
      };
      await logToolCall(store, logger, {
        tool: "rs_ping",
        sessionId: extra.sessionId,
        ok: true,
        durationMs: performance.now() - started,
      });
      return textResult(payload);
    }
  );

  server.registerTool(
    "rs_create_test_record",
    {
      title: "Create test record",
      description:
        `비민감 테스트 기록을 생성합니다. record_id(UUID)와 created_at은 서버가 발급합니다. 쓰기 작업입니다. ` +
        `label은 선택 사항(기본값 "${DEFAULT_LABEL}", 앞뒤 공백은 자동 제거)이며 개인정보·비밀·URL을 포함하면 안 됩니다. ` +
        `형식: 영문/한글/숫자로 시작, ${LABEL_MAX_LENGTH}자 이내, 공백·점·괄호·대시·콜론·샵·쉼표만 포함 가능.`,
      inputSchema: {
        label: z
          .string()
          .trim()
          .regex(
            LABEL_PATTERN,
            `label must start with a letter/number/Hangul character, be at most ${LABEL_MAX_LENGTH} chars, and contain only letters, numbers, spaces, . _ ( ) - : # ,`
          )
          .optional()
          .describe(`Optional. Defaults to "${DEFAULT_LABEL}".`),
      },
      annotations: {
        readOnlyHint: false,
        idempotentHint: false,
        destructiveHint: false,
        openWorldHint: false,
      },
    },
    async (args, extra) => {
      const started = performance.now();
      const label = normalizeLabel(args.label);
      const recordId = randomUUID();
      const createdAt = new Date().toISOString();
      try {
        const record = await store.createTestRecord({
          record_id: recordId,
          label,
          created_at: createdAt,
          source: TOOL_SOURCE,
        });
        logger.info("test record created", {
          tool: "rs_create_test_record",
          session: shortId(extra.sessionId),
          record_id: record.record_id,
          label: record.label,
        });
        await logToolCall(store, logger, {
          tool: "rs_create_test_record",
          sessionId: extra.sessionId,
          ok: true,
          recordId: record.record_id,
          durationMs: performance.now() - started,
        });
        return textResult({
          created: true,
          record_id: record.record_id,
          label: record.label,
          created_at: record.created_at,
          message:
            "테스트 기록이 생성되었습니다. 이 record_id로 rs_get_test_record를 호출해 조회할 수 있습니다.",
        });
      } catch (err) {
        const errorText = safeErrorText(err);
        logger.error("test record create failed", {
          tool: "rs_create_test_record",
          session: shortId(extra.sessionId),
          error: errorText,
        });
        await logToolCall(store, logger, {
          tool: "rs_create_test_record",
          sessionId: extra.sessionId,
          ok: false,
          error: errorText,
          durationMs: performance.now() - started,
        });
        return textResult(
          {
            created: false,
            message: "기록 생성에 실패했습니다. 잠시 후 다시 시도하고, 계속 실패하면 관리자에게 문의하세요.",
          },
          true
        );
      }
    }
  );

  server.registerTool(
    "rs_get_test_record",
    {
      title: "Get test record",
      description:
        "record_id(UUID)로 테스트 기록을 조회합니다. 읽기 전용입니다. 기록이 없으면 found=false와 isError를 반환하며, 이 경우 완료로 안내하지 마세요.",
      inputSchema: {
        record_id: z
          .string()
          .regex(UUID_PATTERN, "record_id must be a UUID (8-4-4-4-12 hex digits)")
          .describe("The record_id returned by rs_create_test_record."),
      },
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        destructiveHint: false,
        openWorldHint: false,
      },
    },
    async (args, extra) => {
      const started = performance.now();
      const recordId = args.record_id;
      try {
        const record = await store.getTestRecord(recordId);
        if (record === null) {
          logger.warn("test record not found", {
            tool: "rs_get_test_record",
            session: shortId(extra.sessionId),
            record_id: recordId,
          });
          await logToolCall(store, logger, {
            tool: "rs_get_test_record",
            sessionId: extra.sessionId,
            ok: false,
            error: "record_not_found",
            durationMs: performance.now() - started,
          });
          return textResult(
            {
              found: false,
              record_id: recordId,
              message: "해당 record_id의 기록이 존재하지 않습니다.",
            },
            true
          );
        }
        await logToolCall(store, logger, {
          tool: "rs_get_test_record",
          sessionId: extra.sessionId,
          ok: true,
          recordId: record.record_id,
          durationMs: performance.now() - started,
        });
        return textResult({ found: true, record });
      } catch (err) {
        const errorText = safeErrorText(err);
        logger.error("test record lookup failed", {
          tool: "rs_get_test_record",
          session: shortId(extra.sessionId),
          error: errorText,
        });
        await logToolCall(store, logger, {
          tool: "rs_get_test_record",
          sessionId: extra.sessionId,
          ok: false,
          error: errorText,
          durationMs: performance.now() - started,
        });
        return textResult(
          {
            found: false,
            record_id: recordId,
            message: "조회 중 내부 오류가 발생했습니다. 잠시 후 다시 시도하세요.",
          },
          true
        );
      }
    }
  );
}