/**
 * RS-D0 HTTP 서버 엔트리포인트.
 *
 * - GET  /healthz : 제한된 공개 health (상태만 반환)
 * - POST /mcp     : MCP Streamable HTTP (stateful, 세션별 transport)
 * - GET  /mcp     : 세션 SSE 스트림 (클라이언트가 요청하는 경우)
 * - DELETE /mcp   : 세션 종료
 *
 * D0는 인증 없는 공개 probe다. 비민감 고정 fixture만 처리하며,
 * 노출 시간/요청 크기/rate limit으로 운영한다(PLAN.md §12).
 */

import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import Fastify from "fastify";
import rateLimit from "@fastify/rate-limit";
import fastifyStatic from "@fastify/static";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { makeAuthHook } from "./auth/middleware.js";
import { JwtTokenVerifier } from "./auth/verifier.js";
import { loadConfig, SERVER_NAME, SERVER_VERSION } from "./config.js";
import { createPool, RecordStore, runMigrations } from "./db/index.js";
import { createLogger, safeErrorText, shortId } from "./log.js";
import { createMcpServer } from "./mcp.js";
import { registerAgentRoutes } from "./routes/agent.js";
import { registerOwnerRoutes } from "./routes/owner.js";
import { startWorker, type WorkerHandle } from "./executor/worker.js";

interface Session {
  transport: StreamableHTTPServerTransport;
  server: McpServer;
  lastSeen: number;
}

const config = loadConfig();
const logger = createLogger({ service: SERVER_NAME, version: SERVER_VERSION });
const pool = createPool(config.databaseUrl);
const store = new RecordStore(pool);
const sessions = new Map<string, Session>();

// OAuth 리소스 서버 (ADR-002/ADR-003 불변식 2 — /mcp와 agent/owner 경로는 스코프 가드 필수)
const verifier = new JwtTokenVerifier({
  issuer: config.keycloakIssuer,
  jwksUrl: config.jwksUrl,
  audience: config.rsApiAudience,
});
const resourceMetadataUrl = `${config.rsPublicBaseUrl}/.well-known/oauth-protected-resource`;
const authMcp = makeAuthHook({
  verifier,
  requiredScopes: ["rs.tools.read", "rs.tools.write"],
  resourceMetadataUrl,
});
const authAgentRead = makeAuthHook({
  verifier,
  requiredScopes: ["rs.tools.read"],
  resourceMetadataUrl,
});
const authAgentWrite = makeAuthHook({
  verifier,
  requiredScopes: ["rs.tools.write"],
  resourceMetadataUrl,
});
const authOwner = makeAuthHook({
  verifier,
  requiredScopes: ["rs.owner"],
  resourceMetadataUrl,
});

async function createSession(clientIp: string): Promise<Session> {
  const mcpLogger = logger.child({ component: "mcp" });
  const server = createMcpServer(store, pool, mcpLogger);
  let session: Session | undefined;

  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: () => randomUUID(),
    onsessioninitialized: (sessionId) => {
      if (session !== undefined) {
        sessions.set(sessionId, session);
      }
      mcpLogger.info("mcp session initialized", {
        session: shortId(sessionId),
        ip: clientIp,
      });
    },
    onsessionclosed: (sessionId) => {
      sessions.delete(sessionId);
      mcpLogger.info("mcp session closed", { session: shortId(sessionId) });
    },
  });

  session = { transport, server, lastSeen: Date.now() };

  transport.onclose = () => {
    const sessionId = transport.sessionId;
    if (sessionId !== undefined) {
      const existing = sessions.get(sessionId);
      if (existing !== undefined && existing.transport === transport) {
        sessions.delete(sessionId);
      }
    }
  };
  transport.onerror = (err) => {
    mcpLogger.error("mcp transport error", { error: safeErrorText(err) });
  };

  await server.connect(transport);
  return session;
}

function headerString(value: string | string[] | undefined): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  return Array.isArray(value) ? value[0] : value;
}

function bodyMethods(body: unknown): string[] {
  const list = Array.isArray(body) ? body : [body];
  const methods: string[] = [];
  for (const item of list) {
    if (item !== null && typeof item === "object") {
      const method = (item as Record<string, unknown>).method;
      if (typeof method === "string") {
        methods.push(method);
      }
    }
  }
  return methods;
}

function methodSummary(body: unknown): string {
  const methods = bodyMethods(body);
  return methods.length > 0 ? methods.join(",") : "-";
}

function jsonRpcError(code: number, message: string): {
  jsonrpc: "2.0";
  error: { code: number; message: string };
  id: null;
} {
  return { jsonrpc: "2.0", error: { code, message }, id: null };
}

async function main(): Promise<void> {
  const app = Fastify({
    // logger: false → Fastify 기본 요청 로깅 없음. 자체 JSON 로그는 src/log.ts 사용.
    logger: false,
    bodyLimit: config.bodyLimitBytes,
    trustProxy: config.trustProxy,
  });

  await app.register(rateLimit, {
    max: config.rateLimit.max,
    timeWindow: config.rateLimit.timeWindowMs,
  });

  app.setErrorHandler((error, request, reply) => {
    const statusCandidate = (error as { statusCode?: unknown } | undefined)?.statusCode;
    const rawStatus = typeof statusCandidate === "number" ? statusCandidate : 500;
    const statusCode = rawStatus >= 400 && rawStatus < 600 ? rawStatus : 500;
    logger.error("http request error", {
      status: statusCode,
      method: request.method,
      url: request.url,
      ip: request.ip,
      // 415(Unsupported Media Type) 추적용 — ChatGPT 커넥터의 실제 content-type 확인 (S5)
      contentType: request.headers["content-type"] ?? null,
      accept: request.headers.accept ?? null,
      error: safeErrorText(error),
    });
    if (!reply.sent) {
      void reply
        .code(statusCode)
        .send({ error: statusCode === 500 ? "internal_error" : "request_error" });
    }
  });

  app.get("/", async () => ({
    service: SERVER_NAME,
    version: SERVER_VERSION,
    endpoints: { healthz: "GET /healthz", mcp: "POST|GET|DELETE /mcp" },
  }));

  app.get(
    "/healthz",
    { config: { rateLimit: false } },
    async (_req, reply) => {
      let dbOk = true;
      try {
        await store.ping();
      } catch {
        dbOk = false;
      }
      const status = dbOk ? "ok" : "degraded";
      return reply.code(dbOk ? 200 : 503).send({
        status,
        service: SERVER_NAME,
        version: SERVER_VERSION,
        uptime_s: Math.round(process.uptime()),
        time: new Date().toISOString(),
      });
    }
  );

  // RS-D6 — Portal 공개 사용 가이드 메타 + 데모 계정 (공개 엔드포인트).
  // - 데모 자격증명은 env(RS_DEMO_ENABLED/RS_DEMO_USER/RS_DEMO_PASSWORD)로만 주입 —
  //   저장소·코드·로그 미포함. 게이트 off 시 { demo: null }(Portal은 데모 카드 숨김).
  // - 데모 비밀번호는 데모 카드 표시용 공개 자격증명(HTTPS same-origin fetch 전제).
  //   데모 principal 데이터는 격리되며 주기 초기화될 수 있음을 Portal UI에 고지.
  app.get("/api/demo-info", async () => ({
    demo:
      config.demoEnabled && config.demoUser !== "" && config.demoPass !== ""
        ? { user: config.demoUser, password: config.demoPass }
        : null,
  }));

  // OAuth Protected Resource Metadata (RFC 9728, 공개) — 401 WWW-Authenticate가 참조.
  // - resource = MCP 서버 canonical URI(rsResourceUrl, 기본 ${공개 base}/mcp)
  //   — 클라이언트가 접속 URL과 일치 검증을 수행하므로 origin만 반환하면 거부될 수 있다.
  // - 원본 경로 + 리소스 경로 접미사 변형을 모두 제공한다(RFC 9728 파생 규칙 —
  //   일부 클라이언트는 WWW-Authenticate 파라미터 대신 접미사 경로를 파생해 조회한다).
  const protectedResourceMetadata = () => ({
    resource: config.rsResourceUrl,
    authorization_servers: [config.keycloakIssuer],
    scopes_supported: ["rs.tools.read", "rs.tools.write", "rs.owner"],
    bearer_methods_supported: ["header"],
  });
  app.get("/.well-known/oauth-protected-resource", async () => protectedResourceMetadata());
  app.get("/.well-known/oauth-protected-resource/*", async () => protectedResourceMetadata());

  // Agent/Owner REST (RS-D2 — D1 스터브 교체). 스코프 가드는 D1 미들웨어 재사용:
  // agent = rs.tools.read/write, owner = rs.owner (Agent 토큰 403 거부).
  registerAgentRoutes(app, {
    pool,
    agentRead: authAgentRead,
    agentWrite: authAgentWrite,
  });
  registerOwnerRoutes(app, { pool, owner: authOwner });

  // RS-D4 S2 — Owner/Agent Portal 정적 호스팅 (same-origin /portal prefix, 계획서 §4.5).
  // - dist 부재 시 등록 생략 (portal 미빌드 환경 — /portal/*는 404, API 무영향).
  // - SPA fallback: /portal 아래 비파일 경로는 notFound 핸들러가 index.html 반환
  //   (Keycloak callback 등 딥링크 — GET/HEAD만). 기존 라우트(/api, /mcp,
  //   /.well-known, /healthz)와 prefix가 겹치지 않는다.
  // - 토큰 저장/인증은 Portal 클라이언트 측 (D-8 메모리, D-9 Bearer) — 정적 호스팅은
  //   공개 파일이며 데이터 접근은 모두 /api/owner/* 스코프 가드 경유.
  const portalDistDir =
    process.env.PORTAL_DIST_DIR ?? resolve(process.cwd(), "apps/portal/dist");
  if (existsSync(resolve(portalDistDir, "index.html"))) {
    await app.register(fastifyStatic, {
      root: portalDistDir,
      prefix: "/portal/",
      index: ["index.html"],
    });
    app.setNotFoundHandler(async (req, reply) => {
      const url = req.raw.url ?? "";
      const isPortalGet =
        (req.method === "GET" || req.method === "HEAD") &&
        (url === "/portal" || url.startsWith("/portal/"));
      if (isPortalGet) {
        await reply.sendFile("index.html");
        return;
      }
      await reply
        .code(404)
        .send({ message: "Route not found", error: "Not Found", statusCode: 404 });
    });
    logger.info("portal static hosting enabled", { dir: portalDistDir });
  } else {
    logger.info("portal static hosting disabled (dist not found)", { dir: portalDistDir });
  }

  app.post("/mcp", { preHandler: authMcp }, async (req, reply) => {
    const ip = req.ip;
    const sessionId = headerString(req.headers["mcp-session-id"]);
    const methods = bodyMethods(req.body);

    let session: Session | undefined;
    if (sessionId !== undefined && sessionId !== "") {
      session = sessions.get(sessionId);
      if (session === undefined) {
        logger.warn("mcp request with unknown session", {
          session: shortId(sessionId),
          ip,
          methods: methods.join(","),
        });
        await reply
          .code(404)
          .send(jsonRpcError(-32001, "Session not found. Please re-initialize the MCP session."));
        return;
      }
      session.lastSeen = Date.now();
    } else if (methods.includes("initialize")) {
      if (sessions.size >= config.maxSessions) {
        logger.warn("mcp session limit reached", { ip, sessions: sessions.size });
        await reply
          .code(503)
          .send(jsonRpcError(-32002, "Session limit reached. Please try again later."));
        return;
      }
      session = await createSession(ip);
    } else {
      logger.warn("mcp request without session", {
        ip,
        methods: methods.join(","),
      });
      await reply
        .code(400)
        .send(
          jsonRpcError(
            -32000,
            "Bad Request: no valid MCP session. Send an initialize request first."
          )
        );
      return;
    }

    reply.hijack();
    try {
      await session.transport.handleRequest(req.raw, reply.raw, req.body);
    } catch (err) {
      logger.error("mcp request handling failed", {
        error: safeErrorText(err),
        methods: methods.join(","),
        session: shortId(session.transport.sessionId),
      });
      if (!reply.raw.headersSent) {
        reply.raw.statusCode = 500;
      }
      reply.raw.end();
    }
    logger.info("mcp request handled", {
      methods: methods.join(","),
      session: shortId(session.transport.sessionId),
      ip,
      status: reply.raw.statusCode,
    });
  });

  app.get("/mcp", { preHandler: authMcp }, async (req, reply) => {
    const sessionId = headerString(req.headers["mcp-session-id"]);
    const session =
      sessionId !== undefined && sessionId !== "" ? sessions.get(sessionId) : undefined;
    if (session === undefined) {
      await reply
        .code(sessionId === undefined ? 400 : 404)
        .send(
          jsonRpcError(
            -32000,
            "Invalid or missing MCP session for SSE stream. Please re-initialize."
          )
        );
      return;
    }
    session.lastSeen = Date.now();
    reply.hijack();
    try {
      await session.transport.handleRequest(req.raw, reply.raw);
    } catch (err) {
      logger.error("mcp SSE stream failed", {
        error: safeErrorText(err),
        session: shortId(sessionId),
      });
      if (!reply.raw.headersSent) {
        reply.raw.statusCode = 500;
      }
      reply.raw.end();
    }
  });

  app.delete("/mcp", { preHandler: authMcp }, async (req, reply) => {
    const sessionId = headerString(req.headers["mcp-session-id"]);
    const session =
      sessionId !== undefined && sessionId !== "" ? sessions.get(sessionId) : undefined;
    if (session === undefined) {
      await reply
        .code(sessionId === undefined ? 400 : 404)
        .send(jsonRpcError(-32000, "Invalid or missing MCP session."));
      return;
    }
    session.lastSeen = Date.now();
    reply.hijack();
    try {
      await session.transport.handleRequest(req.raw, reply.raw);
    } catch (err) {
      logger.error("mcp session delete failed", {
        error: safeErrorText(err),
        session: shortId(sessionId),
      });
      if (!reply.raw.headersSent) {
        reply.raw.statusCode = 500;
      }
      reply.raw.end();
    }
  });

  const sweepTimer = setInterval(() => {
    const now = Date.now();
    for (const [sessionId, session] of sessions) {
      if (now - session.lastSeen > config.sessionIdleMs) {
        logger.info("mcp session idle-closed", { session: shortId(sessionId) });
        sessions.delete(sessionId);
        void session.server.close().catch((err: unknown) => {
          logger.error("idle session close failed", { error: safeErrorText(err) });
        });
      }
    }
  }, config.sessionSweepMs);
  sweepTimer.unref();

  const shutdown = async (signal: string): Promise<void> => {
    logger.info("shutdown started", { signal });
    worker.stop();
    clearInterval(sweepTimer);
    await Promise.allSettled(
      [...sessions.values()].map((session) => session.server.close())
    );
    sessions.clear();
    try {
      await app.close();
    } catch (err) {
      logger.error("app close failed", { error: safeErrorText(err) });
    }
    try {
      await store.close();
    } catch (err) {
      logger.error("store close failed", { error: safeErrorText(err) });
    }
    logger.info("shutdown complete");
    process.exit(0);
  };
  process.on("SIGTERM", () => {
    void shutdown("SIGTERM");
  });
  process.on("SIGINT", () => {
    void shutdown("SIGINT");
  });
  process.on("unhandledRejection", (reason) => {
    logger.error("unhandled rejection", { error: safeErrorText(reason) });
  });
  process.on("uncaughtException", (err) => {
    logger.error("uncaught exception", { error: safeErrorText(err) });
    process.exit(1);
  });

  try {
    // 시작 시 마이그레이션 자동 실행(node-pg-migrate, advisory lock으로 동시 기동 직렬화)
    // 후 DB 연결 확인 — 실패하면 리스닝 전에 종료한다.
    await runMigrations(config.databaseUrl, logger);
    await store.ping();
  } catch (err) {
    logger.error("database initialization failed", { error: safeErrorText(err) });
    process.exit(1);
  }

  try {
    await app.listen({ host: config.host, port: config.port });
  } catch (err) {
    logger.error("server listen failed", { error: safeErrorText(err) });
    process.exit(1);
  }

  // RS-D3 — executor worker (L2/L3 실행·ACK·sweep·회수). listen 성공 후 기동:
  // DB가 준비된 상태에서만 tick이 동작한다. 종료 시 shutdown에서 stop.
  const worker: WorkerHandle = startWorker({
    pool,
    config: {
      witnessUrl: config.witnessUrl,
      witnessSecret: config.witnessSecret,
      reviewWindowSeconds: config.reviewWindowSeconds,
      workerIntervalMs: config.workerIntervalMs,
      sendingGraceMs: config.sendingGraceMs,
      smtpTransportMode: config.smtpTransportMode,
      testDoubleMode: config.testDoubleMode,
      smtpEnabled: config.smtpEnabled,
      gmail: {
        host: config.smtpHost,
        port: config.smtpPort,
        user: config.smtpUser,
        pass: config.smtpPass,
      },
    },
    logger,
  });

  logger.info("server started", {
    host: config.host,
    port: config.port,
    mcp_endpoint: "/mcp",
    health_endpoint: "/healthz",
    db: "postgres",
    auth: "oauth-bearer",
    issuer: config.keycloakIssuer,
    trust_proxy: config.trustProxy,
  });
}

void main();