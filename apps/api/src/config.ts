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
  /**
   * Keycloak realm issuer — 토큰 iss 클레임 검증용.
   * S5: 공개 URL(https://auth.sas-security.site/realms/rs-d0) — 터널 뒤 ChatGPT가
   * 보는 issuer와 일치해야 한다.
   */
  keycloakIssuer: string;
  /**
   * JWKS 조회 URL — api 컨테이너가 실제로 키를 가져오는 경로(네트워크 내부).
   * 미설정 시 issuer에서 파생(S3 방식 — 내부 issuer일 때만 유효).
   * S5 split-horizon: 공개 issuer + 내부 JWKS URL을 별개로 지정한다.
   */
  jwksUrl: string;
  /** 허용 audience (결정 D-6 — Keycloak audience mapper 값과 일치). */
  rsApiAudience: string;
  /** 공개 기준 URL — WWW-Authenticate의 resource_metadata 경로 기반. */
  rsPublicBaseUrl: string;
  /**
   * MCP 서버 canonical URI — Protected Resource Metadata의 resource 필드(RFC 8707/9728).
   * 클라이언트는 이 값이 자신이 접속하는 서버 URL과 일치하는지 검증한다.
   * 기본값: RS_PUBLIC_BASE_URL + "/mcp".
   */
  rsResourceUrl: string;
  trustProxy: boolean;
  maxSessions: number;
  sessionIdleMs: number;
  sessionSweepMs: number;
  bodyLimitBytes: number;
  rateLimit: RateLimitConfig;
  /* ---------- RS-D3: Witness/Executor (계획서 §4.3~§4.6) ---------- */
  /** Witness 내부 URL (compose 네트워크 전용 — 터널 미노출). */
  witnessUrl: string;
  /** Witness 내부 bearer 시크릿 — 빈 값이면 ACK 펌프 비활성(RS-T09 경로: WAITING_ACK 유지→만료 EXPIRED). 로그 금지. */
  witnessSecret: string;
  /** 검토시간(초) — PLAN §4.3 step 5 시험값 60. */
  reviewWindowSeconds: number;
  /** worker tick 주기(ms). */
  workerIntervalMs: number;
  /** stuck SENDING 회수 유예(ms) — claimed_at 기준. 오발해도 안전측(PLAN §5.2). */
  sendingGraceMs: number;
  /** SMTP 전송 모드 — D3은 TEST_DOUBLE 기본, GMAIL_SMTP는 D5 실발송(게이트는 S4). */
  smtpTransportMode: "TEST_DOUBLE" | "GMAIL_SMTP";
  /** GMAIL_SMTP 실발송 활성화 — 기본 false(오발송 물리적 차단, 계획서 D-6). */
  smtpEnabled: boolean;
  /** TEST_DOUBLE 결함 주입 모드 (RS-T19) — accept|reject|ambiguous|crash. */
  testDoubleMode: "accept" | "reject" | "ambiguous" | "crash";
  smtpHost: string;
  smtpPort: number;
  smtpUser: string;
  /** SMTP 앱 비밀번호 — 비밀(로그 금지). */
  smtpPass: string;
  /* ---------- RS-D6: Portal 공개 사용 가이드/데모 계정 ---------- */
  /** 데모 계정 공개 게이트 — 기본 false. true일 때만 /api/demo-info가 자격증명 반환. */
  demoEnabled: boolean;
  /** 데모 사용자명(공개 — Portal 데모 카드 표시). */
  demoUser: string;
  /** 데모 비밀번호 — 비밀: VM .env 전용(저장소·로그·프롬프트 금지). 게이트 off 시 미사용. */
  demoPass: string;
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

/** RS-D3 — 열거형 env 파싱 (허용 값 외에는 기본값 + 경고는 호출 측 책임). */
function parseEnum<T extends string>(raw: string | undefined, allowed: readonly T[], fallback: T): T {
  const trimmed = raw?.trim();
  if (trimmed !== undefined && (allowed as readonly string[]).includes(trimmed)) {
    return trimmed as T;
  }
  return fallback;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const port = parsePort(env.PORT ?? "8787");
  const keycloakIssuer = requireString(env, "KEYCLOAK_ISSUER").replace(/\/+$/, "");
  const rsPublicBaseUrl =
    optionalString(env.RS_PUBLIC_BASE_URL) ?? `http://127.0.0.1:${port}`;
  return {
    host: env.HOST ?? "0.0.0.0",
    port,
    databaseUrl: requireString(env, "DATABASE_URL"),
    keycloakIssuer,
    jwksUrl:
      optionalString(env.KEYCLOAK_JWKS_URL) ??
      `${keycloakIssuer}/protocol/openid-connect/certs`,
    rsApiAudience: optionalString(env.RS_API_AUDIENCE) ?? "rs-api",
    rsPublicBaseUrl,
    rsResourceUrl: optionalString(env.RS_RESOURCE_URL) ?? `${rsPublicBaseUrl}/mcp`,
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
    // RS-D3: Witness/Executor (계획서 §4.3~§4.6)
    witnessUrl: optionalString(env.WITNESS_INTERNAL_URL) ?? "http://witness:8090",
    witnessSecret: optionalString(env.WITNESS_INTERNAL_SECRET) ?? "",
    reviewWindowSeconds: parsePositiveInt(env.RS_REVIEW_WINDOW_SECONDS, 60),
    workerIntervalMs: parsePositiveInt(env.RS_WORKER_INTERVAL_MS, 1000),
    sendingGraceMs: parsePositiveInt(env.RS_SENDING_GRACE_MS, 120_000),
    smtpTransportMode: parseEnum(env.SMTP_TRANSPORT_MODE, ["TEST_DOUBLE", "GMAIL_SMTP"] as const, "TEST_DOUBLE"),
    smtpEnabled: env.RS_SMTP_ENABLED === "true",
    testDoubleMode: parseEnum(
      env.RS_TEST_DOUBLE_MODE,
      ["accept", "reject", "ambiguous", "crash"] as const,
      "accept"
    ),
    smtpHost: optionalString(env.RS_SMTP_HOST) ?? "",
    smtpPort: parsePositiveInt(env.RS_SMTP_PORT, 587),
    smtpUser: optionalString(env.RS_SMTP_USER) ?? "",
    smtpPass: optionalString(env.RS_SMTP_PASS) ?? "",
    // RS-D6: Portal 데모 계정 — 게이트(RS_DEMO_ENABLED)가 열려야 /api/demo-info가 반환.
    demoEnabled: env.RS_DEMO_ENABLED === "true",
    demoUser: optionalString(env.RS_DEMO_USER) ?? "",
    demoPass: optionalString(env.RS_DEMO_PASSWORD) ?? "",
  };
}