/**
 * Portal 인증 — OAuth 2.1 authorization code + PKCE(S256), WebCrypto (RS-D4 계획서 D-3/D-4).
 *
 * - issuer 발견: same-origin /.well-known/oauth-protected-resource 의
 *   authorization_servers[0] → OIDC discovery (설정 0 — RS_PUBLIC_BASE_URL 단일 원천).
 * - 토큰은 메모리만 (D-8). sessionStorage에는 PKCE verifier/state만 보관 —
 *   리다이렉트 왕복에 필요, 1회용·단기이고 access token이 아니다.
 * - Keycloak token endpoint CORS는 rs-owner 클라이언트의 webOrigins "+"
 *   (redirect URI origin 파생)로 허용된다 (S2 실측 게이트 — ACAO 헤더).
 */

const PKCE_KEY = "rs_portal_pkce";

export interface AuthEndpoints {
  issuer: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
}

export interface LoginOptions {
  clientId: string;
  callbackPath: string;
  scopes: string;
}

function base64url(bytes: Uint8Array): string {
  let binary = "";
  for (const b of bytes) {
    binary += String.fromCharCode(b);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function randomString(byteLength: number): string {
  const bytes = crypto.getRandomValues(new Uint8Array(byteLength));
  return base64url(bytes);
}

async function sha256Base64url(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return base64url(new Uint8Array(digest));
}

/** 공개 메타데이터 → authorization server → OIDC discovery (same-origin 상대 경로). */
export async function discoverAuth(): Promise<AuthEndpoints> {
  const metaRes = await fetch("/.well-known/oauth-protected-resource");
  if (!metaRes.ok) {
    throw new Error(`메타데이터 조회 실패 (${metaRes.status})`);
  }
  const meta = (await metaRes.json()) as { authorization_servers?: unknown };
  const servers = meta.authorization_servers;
  const issuer =
    Array.isArray(servers) && typeof servers[0] === "string" ? servers[0] : undefined;
  if (issuer === undefined) {
    throw new Error("메타데이터에 authorization_servers가 없습니다");
  }
  const cfgRes = await fetch(`${issuer}/.well-known/openid-configuration`);
  if (!cfgRes.ok) {
    throw new Error(`OIDC discovery 실패 (${cfgRes.status})`);
  }
  const cfg = (await cfgRes.json()) as {
    authorization_endpoint?: unknown;
    token_endpoint?: unknown;
  };
  if (
    typeof cfg.authorization_endpoint !== "string" ||
    typeof cfg.token_endpoint !== "string"
  ) {
    throw new Error("OIDC discovery 응답에 endpoint가 없습니다");
  }
  return {
    issuer,
    authorizationEndpoint: cfg.authorization_endpoint,
    tokenEndpoint: cfg.token_endpoint,
  };
}

/** authorize 리다이렉트 시작 — PKCE verifier/state는 sessionStorage에 보관. */
export async function startLogin(opts: LoginOptions): Promise<void> {
  const verifier = randomString(48);
  const challenge = await sha256Base64url(verifier);
  const state = randomString(24);
  const redirectUri = `${window.location.origin}${opts.callbackPath}`;
  sessionStorage.setItem(
    PKCE_KEY,
    JSON.stringify({ verifier, state, redirectUri, clientId: opts.clientId })
  );
  const ep = await discoverAuth();
  const url = new URL(ep.authorizationEndpoint);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", opts.clientId);
  url.searchParams.set("redirect_uri", redirectUri);
  url.searchParams.set("scope", opts.scopes);
  url.searchParams.set("state", state);
  url.searchParams.set("code_challenge", challenge);
  url.searchParams.set("code_challenge_method", "S256");
  window.location.assign(url.toString());
}

/**
 * callback 처리 — ?code가 있으면 토큰 교환 후 access_token 반환(메모리),
 * 없으면 null. 교환 실패/사용자 거부는 Error. URL의 code/state는
 * replaceState로 제거한다 (히스토리 잔존 방지).
 */
export async function completeLogin(): Promise<string | null> {
  const params = new URLSearchParams(window.location.search);
  const error = params.get("error");
  if (error !== null) {
    window.history.replaceState({}, "", window.location.pathname);
    throw new Error(`로그인이 거부되었습니다: ${error}`);
  }
  const code = params.get("code");
  if (code === null) {
    return null;
  }
  const savedRaw = sessionStorage.getItem(PKCE_KEY);
  sessionStorage.removeItem(PKCE_KEY);
  window.history.replaceState({}, "", window.location.pathname);
  if (savedRaw === null) {
    throw new Error("로그인 상태(PKCE)가 없습니다 — 다시 로그인하세요");
  }
  const saved = JSON.parse(savedRaw) as {
    verifier: string;
    state: string;
    redirectUri: string;
    clientId: string;
  };
  const state = params.get("state");
  if (state !== saved.state) {
    throw new Error("state 불일치 — 로그인을 다시 진행하세요");
  }
  const ep = await discoverAuth();
  const res = await fetch(ep.tokenEndpoint, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      client_id: saved.clientId,
      code,
      redirect_uri: saved.redirectUri,
      code_verifier: saved.verifier,
    }),
  });
  if (!res.ok) {
    throw new Error(`토큰 교환 실패 (${res.status})`);
  }
  const body = (await res.json()) as { access_token?: unknown };
  if (typeof body.access_token !== "string" || body.access_token === "") {
    throw new Error("토큰 응답에 access_token이 없습니다");
  }
  return body.access_token;
}

/** callback 경로 판별 — /portal/owner/callback, (S3) /portal/agent/callback. */
export function isCallbackPath(pathname: string): boolean {
  return pathname.endsWith("/callback");
}