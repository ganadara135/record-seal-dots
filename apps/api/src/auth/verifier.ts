/**
 * JWT 접근 토큰 검증기 (ADR-002 결정 4, 계획서 D-4).
 *
 * SDK의 OAuth 미들웨어(requireBearerAuth)는 Express 전용이라 Fastify에 직접
 * 쓸 수 없다 — 대신 jose(표준 라이브러리)로 SDK `AuthInfo`와 호환되는 검증을
 * 구현한다. 토큰 원문은 어떤 로그에도 남기지 않는다(middleware가 AuthInfo만 전달).
 *
 * 검증 항목: 서명(JWKS), issuer, audience, alg allowlist(RS256/ES256), exp(jose 기본),
 * requiredScopes(any-of 의미).
 */

import { createRemoteJWKSet, jwtVerify } from "jose";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";

export class InsufficientScopeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InsufficientScopeError";
  }
}

export interface TokenVerifierOptions {
  /** 토큰의 iss 클레임과 비교할 issuer (S3: 내부 URL, S5: 공개 URL로 전환 — M-1). */
  issuer: string;
  /** JWKS 조회 URL (compose 네트워크 내부 경로). */
  jwksUrl: string;
  /** 허용 audience (결정 D-6: Keycloak audience mapper로 부여한 값). */
  audience: string;
}

export function parseScopes(scopeClaim: unknown): string[] {
  return typeof scopeClaim === "string"
    ? scopeClaim.split(" ").filter((s) => s.length > 0)
    : [];
}

export class JwtTokenVerifier {
  private readonly opts: TokenVerifierOptions;
  private readonly jwks: ReturnType<typeof createRemoteJWKSet>;

  constructor(opts: TokenVerifierOptions) {
    this.opts = opts;
    this.jwks = createRemoteJWKSet(new URL(opts.jwksUrl));
  }

  async verify(token: string, requiredScopes: readonly string[]): Promise<AuthInfo> {
    const { payload } = await jwtVerify(token, this.jwks, {
      issuer: this.opts.issuer,
      audience: this.opts.audience,
      algorithms: ["RS256", "ES256"],
    });

    const scopes = parseScopes(payload.scope);
    if (requiredScopes.length > 0 && !requiredScopes.some((s) => scopes.includes(s))) {
      throw new InsufficientScopeError(
        `token lacks required scope (need one of: ${requiredScopes.join(", ")})`
      );
    }

    const clientId =
      typeof payload.client_id === "string"
        ? payload.client_id
        : typeof payload.azp === "string"
          ? payload.azp
          : "";

    const info: AuthInfo = { token, clientId, scopes };
    if (typeof payload.exp === "number") {
      info.expiresAt = payload.exp;
    }
    return info;
  }
}