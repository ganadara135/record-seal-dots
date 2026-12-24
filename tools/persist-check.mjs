#!/usr/bin/env node
/**
 * 재시작 전후 영속성 확인 도구.
 *
 *   node tools/persist-check.mjs create          → 테스트 기록 생성 후 record_id 출력
 *   node tools/persist-check.mjs get <record_id> → 해당 record_id 조회
 *
 * 컨테이너에서:
 *   docker compose -p rs-dots-poc exec mcp node /app/tools/persist-check.mjs create
 *   docker compose -p rs-dots-poc exec mcp node /app/tools/persist-check.mjs get <record_id>
 *
 * 환경 변수 MCP_BASE_URL (기본 http://127.0.0.1:8787/mcp)
 */

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const MCP_URL = new URL(process.env.MCP_BASE_URL ?? "http://127.0.0.1:8787/mcp");
const [mode, recordId] = process.argv.slice(2);

const client = new Client({ name: "rs-persist-check", version: "0.1.0" });
await client.connect(new StreamableHTTPClientTransport(MCP_URL));

try {
  if (mode === "create") {
    const result = await client.callTool({
      name: "rs_create_test_record",
      arguments: { label: "persist check fixture" },
    });
    const body = JSON.parse(result.content[0].text);
    if (result.isError === true || body.created !== true) {
      console.error("create failed:", result.content[0].text);
      process.exit(1);
    }
    console.log(body.record_id);
  } else if (mode === "get" && recordId) {
    const result = await client.callTool({
      name: "rs_get_test_record",
      arguments: { record_id: recordId },
    });
    console.log(result.content[0].text);
    if (result.isError === true) {
      process.exit(1);
    }
  } else {
    console.error("usage: persist-check.mjs create | get <record_id>");
    process.exit(2);
  }
} finally {
  await client.close();
}