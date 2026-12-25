/**
 * MCP 서버 인스턴스 생성.
 *
 * 세션(transport)마다 McpServer 인스턴스를 하나씩 생성해 사용한다.
 * 도구 정의는 모두 동일하고, 영속화는 공유 RecordStore가 담당한다.
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { SERVER_NAME, SERVER_VERSION } from "./config.js";
import type { RecordStore } from "./db/index.js";
import type { Logger } from "./log.js";
import { registerTools } from "./tools.js";

const INSTRUCTIONS = [
  "Record Seal D0 probe 서버입니다. 비민감 고정 fixture만 다루며 메일 발송, 정책/위임 변경, 개인정보 접근 기능은 없습니다.",
  "사용 도구: rs_ping(서버 상태 확인), rs_create_test_record(테스트 기록 생성, record_id와 created_at은 서버 발급), rs_get_test_record(record_id로 기록 조회).",
  "rs_create_test_record의 label에는 개인정보·비밀·URL을 넣지 마세요.",
  "도구 응답의 isError 또는 found=false는 실패/미존재를 의미합니다. 이 경우 완료되었다고 안내하지 말고 실패를 그대로 보고하거나 재조회하세요.",
].join(" ");

export function createMcpServer(store: RecordStore, logger: Logger): McpServer {
  const server = new McpServer(
    { name: SERVER_NAME, version: SERVER_VERSION },
    { instructions: INSTRUCTIONS }
  );
  registerTools(server, { store, logger });
  return server;
}