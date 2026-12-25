/**
 * OAuth 디스커버리 체인 진단 도구 (RS-D1 S5 실측 지원).
 *
 * ChatGPT/외부 커넥터가 거치는 체인을 순서대로 재현해 단계별 상태를 출력한다:
 *   [1] /mcp 비인증 401 + WWW-Authenticate 헤더
 *   [2] Protected Resource Metadata (원본 경로)
 *   [3] 동일 메타데이터의 RFC 9728 접미사 경로 변형
 *   [4] Keycloak RFC 8414 AS 메타데이터
 *   [5] OIDC discovery (authorization/registration endpoint)
 *   [6] DCR(동적 클라이언트 등록) 엔드포인트 실동작
 *
 * 실행: node tools/oauth-probe.mjs   (공개 URL 기준 — 터널 기동 상태 필요)
 * 대상 오버라이드가 필요하면 파일 상단 URL을 수정한다.
 */
const OUT = [];
const log = (...a) => OUT.push(a.join(" "));

// 1) 우리 /mcp 401 응답의 정확한 헤더/본문
const res = await fetch("https://mcp.sas-security.site/mcp", {
  method: "POST",
  headers: {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
  },
  body: JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "probe", version: "0" },
    },
  }),
});
log("[1] POST /mcp (no auth) status:", res.status);
log("    www-authenticate:", res.headers.get("www-authenticate"));
log("    body:", (await res.text()).slice(0, 200));

// 2) Protected Resource Metadata (원본 경로)
const m = await fetch("https://mcp.sas-security.site/.well-known/oauth-protected-resource");
log("[2] GET /.well-known/oauth-protected-resource status:", m.status);
log("    content-type:", m.headers.get("content-type"));
log("    body:", (await m.text()).slice(0, 500));

// 3) 경로 접미사 변형 (RFC 9728: resource URL 경로 기반 파생)
const m2 = await fetch("https://mcp.sas-security.site/.well-known/oauth-protected-resource/mcp");
log("[3] GET /.well-known/oauth-protected-resource/mcp status:", m2.status);

// 4) RFC 8414 AS 메타데이터 (Keycloak이 제공하는지)
const a = await fetch(
  "https://auth.sas-security.site/realms/rs-d0/.well-known/oauth-authorization-server"
);
log("[4] GET /realms/rs-d0/.well-known/oauth-authorization-server status:", a.status);
if (a.ok) log("    body head:", (await a.text()).slice(0, 200));

// 5) OIDC discovery (기준 — 이미 동작 확인됨, authorization_endpoint 재확인)
const o = await fetch(
  "https://auth.sas-security.site/realms/rs-d0/.well-known/openid-configuration"
);
const ojson = await o.json();
log("[5] OIDC discovery status:", o.status);
log("    authorization_endpoint:", ojson.authorization_endpoint);
log("    registration_endpoint:", ojson.registration_endpoint);

// 6) DCR(동적 클라이언트 등록) 엔드포인트 실동작 확인
const d = await fetch(
  "https://auth.sas-security.site/realms/rs-d0/clients-registrations/openid-connect",
  {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ redirect_uris: ["https://example.invalid/cb"] }),
  }
);
log("[6] POST registration_endpoint (DCR probe) status:", d.status);
log("    body head:", (await d.text()).slice(0, 300));

console.log(OUT.join("\n"));