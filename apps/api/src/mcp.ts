/**
 * MCP 서버 인스턴스 생성.
 *
 * 세션(transport)마다 McpServer 인스턴스를 하나씩 생성해 사용한다.
 * 도구 정의는 모두 동일하고, 영속화는 공유 RecordStore/저장소 계층이 담당한다.
 * RS-D2부터 probe 3종 + 정책 도구 4종(rs_get_scope 외)을 함께 등록한다.
 */

import type { Pool } from "pg";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { SERVER_NAME, SERVER_VERSION } from "./config.js";
import type { RecordStore } from "./db/index.js";
import type { Logger } from "./log.js";
import { registerTools } from "./tools.js";
import { registerPolicyTools } from "./tools-policy.js";

const INSTRUCTIONS = [
  "Record Seal D2 서버입니다. 비민감 고정 fixture만 다루며 실제 메일 발송 기능은 포함하지 않습니다.",
  "읽기 도구: rs_ping(서버 상태), rs_get_test_record(테스트 기록 조회), rs_get_scope(현재 연결의 활성 위임 목록), rs_list_test_contacts(위임의 허용 가상 수신처 — L0), rs_get_request_status(본인 요청 상태 조회).",
  "쓰기 도구: rs_create_test_record(테스트 기록 생성), rs_request_action(초안/테스트 이메일 발송 '요청' 등록 — 실행하지 않으며, 단일 허용 수신처와 서버 등록 고정 fixture만 가능).",
  "rs_create_test_record의 label에는 개인정보·비밀·URL을 넣지 마세요.",
  "도구 응답의 isError 또는 found=false는 실패/미존재를 의미합니다. 이 경우 완료되었다고 안내하지 말고 실패를 그대로 보고하거나 재조회하세요.",
  "READY/WAITING_ACK는 접수·기록 상태이지 발송 성공이 아닙니다. DENIED는 거부이며 deny_reason(사유 코드)을 그대로 보고하세요.",
].join(" ");

export function createMcpServer(
  store: RecordStore,
  pool: Pool,
  logger: Logger
): McpServer {
  const server = new McpServer(
    { name: SERVER_NAME, version: SERVER_VERSION },
    { instructions: INSTRUCTIONS }
  );
  registerTools(server, { store, logger });
  registerPolicyTools(server, { store, pool, logger });
  return server;
}