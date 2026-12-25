/**
 * Fastify 인증 preHandler (계획서 §4 D1-4).
 *
 * - Bearer 토큰 추출 → JwtTokenVerifier 검증 → req.raw.auth에 AuthInfo 주입
 *   (MCP StreamableHTTP transport가 `IncomingMessage & { auth?: AuthInfo }`를 받음 — SDK 확인됨)
 * - 실패: 401 invalid_token(서명/만료/issuer/audience) 또는 403 insufficient_scope
 * - 401/403에 WWW-Authenticate 헤더 (OAuth Protected Resource Metadata 참조)
 */

import type { IncomingMessage } from "node:http";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import { InsufficientScopeError, type JwtTokenVerifier } from "./verifier.js";

export interface AuthHookOptions {
  verifier: JwtTokenVerifier;
  /** any-of 의미 — 하나라도 보유하면 통과. */
  requiredScopes: readonly string[];
  resourceMetadataUrl: string;
}

const BEARER_PREFIX = "Bearer ";

export function makeAuthHook(opts: AuthHookOptions) {
  const wwwAuthenticate =
    `Bearer resource_metadata="${opts.resourceMetadataUrl}", ` +
    `scope="${opts.requiredScopes.join(" ")}"`;

  return async function authHook(req: FastifyRequest, reply: FastifyReply): Promise<void> {
    const header = req.headers.authorization;
    if (header === undefined || !header.startsWith(BEARER_PREFIX)) {
      await reply
        .code(401)
        .header("www-authenticate", wwwAuthenticate)
        .send({ error: "unauthorized", message: "Bearer token이 필요합니다." });
      return;
    }
    const token = header.slice(BEARER_PREFIX.length).trim();
    if (token === "") {
      await reply
        .code(401)
        .header("www-authenticate", wwwAuthenticate)
        .send({ error: "invalid_token", message: "빈 토큰입니다." });
      return;
    }
    try {
      const auth = await opts.verifier.verify(token, opts.requiredScopes);
      (req.raw as IncomingMessage & { auth?: AuthInfo }).auth = auth;
    } catch (err) {
      if (err instanceof InsufficientScopeError) {
        await reply
          .code(403)
          .header("www-authenticate", wwwAuthenticate)
          .send({ error: "insufficient_scope", message: "토큰 scope가 부족합니다." });
        return;
      }
      // 서명/만료/issuer/audience/JWKS 등 — 상세는 로그에만, 응답은 일반화
      req.log.warn({ err: err instanceof Error ? err.name : "Error" }, "token verification failed");
      await reply
        .code(401)
        .header("www-authenticate", wwwAuthenticate)
        .send({ error: "invalid_token", message: "토큰 검증에 실패했습니다." });
    }
  };
}