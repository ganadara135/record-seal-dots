#!/usr/bin/env node
/**
 * 재시작 전후 영속성 확인 도구.
 *
 *   node tools/persist-check.mjs create          → 테스트 기록 생성 후 record_id 출력
 *   node tools/persist-check.mjs get <record_id> → 해당 record_id 조회
 *
 * S3부터 /mcp는 OAuth 필수 — compose 네트워크 안에서 실행한다:
 *   docker compose -p rs-dots-poc run --rm -v "<저장소 경로>:/work" -w /work \
 *     -e MCP_BASE_URL=http://api:8787/mcp \
 *     -e RS_TEST_TOKEN_URL=http://keycloak:8080/realms/rs-d0/protocol/openid-connect/token \
 *     api node /work/tools/persist-check.mjs create
 *
 * 환경 변수:
 *   MCP_BASE_URL (기본 http://127.0.0.1:8787/mcp)
 *   RS_TEST_TOKEN_URL / RS_TEST_CLIENT_ID(기본 rs-test-client) /
 *   RS_TEST_CLIENT_SECRET / RS_TEST_SCOPE(기본 "rs.tools.read rs.tools.write")
 *   — 토큰 환경 변수가 없으면 비인증으로 시도하고 401을 받는다(S3 이후 예상 동작).
 */

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const MCP_URL = new URL(process.env.MCP_BASE_URL ?? "http://127.0.0.1:8787/mcp");
const [mode, recordId] = process.argv.slice(2);

const TOKEN_URL = process.env.RS_TEST_TOKEN_URL ?? "";
const CLIENT_ID = process.env.RS_TEST_CLIENT_ID ?? "rs-test-client";
const CLIENT_SECRET = process.env.RS_TEST_CLIENT_SECRET ?? "";
const SCOPES = process.env.RS_TEST_SCOPE ?? "rs.tools.read rs.tools.write";

const requestInit = {};
if (TOKEN_URL !== "" && CLIENT_SECRET !== "") {
  const res = await fetch(TOKEN_URL, {
    method: "POST",
    // x-forwarded-proto: S5 공개 issuer(https) 일치를 위해 필수 (smoke.mjs 참조)
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      "x-forwarded-proto": "https",
    },
    body: new URLSearchParams({
      grant_type: "client_credentials",
      client_id: CLIENT_ID,
      client_secret: CLIENT_SECRET,
      scope: SCOPES,
    }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || typeof body.access_token !== "string") {
    console.error(`토큰 발급 실패 (${res.status}): ${JSON.stringify(body).slice(0, 200)}`);
    process.exit(2);
  }
  requestInit.headers = { authorization: `Bearer ${body.access_token}` };
}

const client = new Client({ name: "rs-persist-check", version: "0.2.0" });
await client.connect(new StreamableHTTPClientTransport(MCP_URL, { requestInit }));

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