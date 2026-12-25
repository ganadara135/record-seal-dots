/**
 * RS-D1 권한 차단 통합 시험 (계획서 §6 I-1~I-9, S3 게이트 — RS-T12 preview).
 *
 * 실행 (compose 네트워크 안, repo 마운트):
 *   docker compose -p rs-dots-poc run --rm --env-file .env \
 *     -v "<저장소 경로>:/work" -w /work \
 *     -e RS_TEST_API_URL=http://api:8787 \
 *     -e RS_TEST_TOKEN_URL=http://keycloak:8080/realms/rs-d0/protocol/openid-connect/token \
 *     api node --test tests/integration/
 *
 * 필요 환경 변수: RS_TEST_CLIENT_SECRET (compose api 서비스 env 또는 .env)
 * 이관 기록: I-6(만료 토큰)·I-8(audience 불일치)는 S5 실측 항목으로 이관 —
 *   로컬에서 만료 토큰 발급/audience 변조가 불필요하게 복잡하고,
 *   ChatGPT 커넥터의 실제 audience 동작 확인이 우선함(계획서 §8-1).
 */

import { test } from "node:test";
import assert from "node:assert/strict";

const API = process.env.RS_TEST_API_URL ?? "http://api:8787";
const TOKEN_URL =
  process.env.RS_TEST_TOKEN_URL ??
  "http://keycloak:8080/realms/rs-d0/protocol/openid-connect/token";
const CLIENT_ID = process.env.RS_TEST_CLIENT_ID ?? "rs-test-client";
const CLIENT_SECRET = process.env.RS_TEST_CLIENT_SECRET;

const tokenCache = new Map();

async function tokenFor(scopes) {
  const cached = tokenCache.get(scopes);
  if (cached !== undefined) {
    return cached;
  }
  const res = await fetch(TOKEN_URL, {
    method: "POST",
    // x-forwarded-proto: S5 공개 issuer(https) 일치를 위해 필수 (tests/smoke.mjs 참조)
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      "x-forwarded-proto": "https",
    },
    body: new URLSearchParams({
      grant_type: "client_credentials",
      client_id: CLIENT_ID,
      client_secret: CLIENT_SECRET ?? "",
      scope: scopes,
    }),
  });
  const body = await res.json().catch(() => ({}));
  assert.ok(
    res.ok && typeof body.access_token === "string",
    `토큰 발급 실패 (scope=${scopes}): ${res.status} ${JSON.stringify(body).slice(0, 200)}`
  );
  tokenCache.set(scopes, body.access_token);
  return body.access_token;
}

const INIT_BODY = JSON.stringify({
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "auth-test", version: "0.0.0" },
  },
});

function mcpPost(authorization) {
  return fetch(`${API}/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...(authorization === undefined ? {} : { authorization }),
    },
    body: INIT_BODY,
  });
}

test.before(() => {
  assert.ok(CLIENT_SECRET, "RS_TEST_CLIENT_SECRET 이 필요합니다");
});

test("I-1: 비인증 /mcp → 401 + WWW-Authenticate", async () => {
  const res = await mcpPost();
  assert.equal(res.status, 401);
  assert.ok(res.headers.get("www-authenticate") !== null, "WWW-Authenticate 누락");
});

test("I-2: tool scope 토큰 → /mcp initialize 200 + 세션 헤더", async () => {
  const t = await tokenFor("rs.tools.read rs.tools.write");
  const res = await mcpPost(`Bearer ${t}`);
  assert.equal(res.status, 200);
  assert.ok(res.headers.get("mcp-session-id") !== null, "mcp-session-id 누락");
});

test("I-3: owner scope 토큰 → /mcp 403 (insufficient_scope)", async () => {
  const t = await tokenFor("rs.owner");
  const res = await mcpPost(`Bearer ${t}`);
  assert.equal(res.status, 403);
});

test("I-4: tool 토큰 → /api/owner/requests 403", async () => {
  const t = await tokenFor("rs.tools.read");
  const res = await fetch(`${API}/api/owner/requests`, {
    headers: { authorization: `Bearer ${t}` },
  });
  assert.equal(res.status, 403);
});

test("I-5: owner 토큰 → /api/owner/requests 200 (D2 구현 — 요청 목록)", async () => {
  const t = await tokenFor("rs.owner");
  const res = await fetch(`${API}/api/owner/requests`, {
    headers: { authorization: `Bearer ${t}` },
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.ok(Array.isArray(body.requests), "requests 배열 아님");
});

test("I-5b: tool 토큰 → /api/agent/delegations 200 (D2 구현 — 위임 목록)", async () => {
  const t = await tokenFor("rs.tools.read");
  const res = await fetch(`${API}/api/agent/delegations`, {
    headers: { authorization: `Bearer ${t}` },
  });
  assert.equal(res.status, 200);
  assert.ok(Array.isArray(await res.json()), "배열 아님");
});

test("I-5c: 비인증 → /api/agent/* 401", async () => {
  const res = await fetch(`${API}/api/agent/delegations`);
  assert.equal(res.status, 401);
});

test("I-7: 변조 토큰 → 401", async () => {
  const t = await tokenFor("rs.tools.read");
  const tampered = `${t.slice(0, -2)}AA`;
  const res = await mcpPost(`Bearer ${tampered}`);
  assert.equal(res.status, 401);
});

test("I-9: /healthz·metadata 라우트는 공개 (200)", async () => {
  const h = await fetch(`${API}/healthz`);
  assert.equal(h.status, 200);
  const m = await fetch(`${API}/.well-known/oauth-protected-resource`);
  assert.equal(m.status, 200);
  const meta = await m.json();
  assert.ok(Array.isArray(meta.scopes_supported), "scopes_supported 배열 아님");
  // RFC 9728 접미사 변형 — 리소스 경로 기반 파생 조회도 지원해야 한다
  const m2 = await fetch(`${API}/.well-known/oauth-protected-resource/mcp`);
  assert.equal(m2.status, 200);
  const meta2 = await m2.json();
  assert.equal(meta2.resource, meta.resource);
});