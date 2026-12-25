/**
 * RS-D1 서버 설정.
 *
 * 모든 값은 환경 변수로 주입되며 비밀정보를 포함하지 않는다.
 * DATABASE_URL/KEYCLOAK_ISSUER는 S3부터 필수 — 누락 시 시작에 실패한다(fail-fast).
 */

export const SERVER_NAME = "record-seal-dots";
export const SERVER_VERSION = "0.2.0";

export interface RateLimitConfig {
  max: number;
  timeWindowMs: number;
}

export interface AppConfig {
  host: string;
  port: number;
  /** PostgreSQL 연결 URL — compose가 .env의 POSTGRES_PASSWORD로 조립해 주입(S2~). */
  databaseUrl: string;
  /** Keycloak realm issuer — S3: 내부 URL, S5: 공개 URL로 전환(계획서 M-1 실측). */
  keycloakIssuer: string;
  /** JWKS 조회 URL — issuer에서 파생(compose 네트워크 내부 경로). */
  jwksUrl: string;
  /** 허용 audience (결정 D-6 — Keycloak audience mapper 값과 일치). */
  rsApiAudience: string;
  /** 공개 기준 URL — OAuth 메타데이터 resource/WWW-Authenticate 용도. */
  rsPublicBaseUrl: string;
  trustProxy: boolean;
  maxSessions: number;
  sessionIdleMs: number;
  sessionSweepMs: number;
  bodyLimitBytes: number;
  rateLimit: RateLimitConfig;
}

function parsePort(raw: string): number {
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`PORT must be an integer between 1 and 65535, got: ${raw}`);
  }
  return port;
}

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw.trim() === "") {
    return fallback;
  }
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`Environment value must be a positive integer, got: ${raw}`);
  }
  return value;
}

function requireString(env: NodeJS.ProcessEnv, key: string): string {
  const value = env[key];
  if (value === undefined || value.trim() === "") {
    throw new Error(`${key} environment variable is required`);
  }
  return value.trim();
}

function optionalString(raw: string | undefined): string | undefined {
  const trimmed = raw?.trim();
  return trimmed === undefined || trimmed === "" ? undefined : trimmed;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const port = parsePort(env.PORT ?? "8787");
  const keycloakIssuer = requireString(env, "KEYCLOAK_ISSUER").replace(/\/+$/, "");
  return {
    host: env.HOST ?? "0.0.0.0",
    port,
    databaseUrl: requireString(env, "DATABASE_URL"),
    keycloakIssuer,
    jwksUrl: `${keycloakIssuer}/protocol/openid-connect/certs`,
    rsApiAudience: optionalString(env.RS_API_AUDIENCE) ?? "rs-api",
    rsPublicBaseUrl:
      optionalString(env.RS_PUBLIC_BASE_URL) ?? `http://127.0.0.1:${port}`,
    // 터널/리버스 프록시 뒤에서 실제 클라이언트 IP(X-Forwarded-For)를 사용할지 여부.
    // 앱 포트가 루프백에게만 바인딩된 compose 구성에서만 true로 설정한다.
    trustProxy: env.TRUST_PROXY === "true",
    maxSessions: parsePositiveInt(env.MAX_SESSIONS, 200),
    sessionIdleMs: parsePositiveInt(env.SESSION_IDLE_MS, 30 * 60 * 1000),
    sessionSweepMs: parsePositiveInt(env.SESSION_SWEEP_MS, 5 * 60 * 1000),
    bodyLimitBytes: parsePositiveInt(env.BODY_LIMIT_BYTES, 64 * 1024),
    rateLimit: {
      max: parsePositiveInt(env.RATE_LIMIT_MAX, 300),
      timeWindowMs: parsePositiveInt(env.RATE_LIMIT_WINDOW_MS, 60 * 1000),
    },
  };
}