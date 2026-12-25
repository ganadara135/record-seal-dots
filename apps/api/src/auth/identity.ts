/**
 * 토큰 신원 → principal/connection 매핑 (RS-D2 S2, 계획서 §4.4).
 *
 * D1에는 principal 자동 매핑이 없었다(스키마만 준비) — D2에서 신설한다.
 * 규칙(결정론적):
 * - auth_subject = 토큰 sub (verifier가 extra.sub로 노출, 누락 시 clientId 폴백)
 * - principals 없으면 role='service'로 자동 생성 — role 열은 D2에서 권한
 *   판단에 쓰지 않는다(권한 분리는 스코프 가드: rs.tools.* vs rs.owner).
 *   의미 있는 role 부여(owner/agent)는 D4 Portal의 명시적 등록에서 다룬다.
 * - agent_connections는 (principal_id, auth_subject) UNIQUE — lazy upsert로
 *   최초 인증 시 생성, 이후 요청마다 last_seen_at 갱신.
 */

import type { IncomingMessage } from "node:http";
import type { FastifyRequest } from "fastify";
import type { Pool } from "pg";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";

export interface Identity {
  /** 토큰 신원 식별자 (Keycloak sub). */
  sub: string;
  principalId: string;
  connectionId: string;
}

/** middleware가 주입한 AuthInfo 조회 — preHandler 통과 후에만 존재. */
export function getAuthInfo(req: FastifyRequest): AuthInfo | undefined {
  return (req.raw as IncomingMessage & { auth?: AuthInfo }).auth;
}

/** AuthInfo에서 sub 추출 — verifier가 보장하지만 이례 케이스 방어. */
export function authSubject(auth: AuthInfo): string {
  const sub = (auth.extra as { sub?: unknown } | undefined)?.sub;
  if (typeof sub === "string" && sub !== "") {
    return sub;
  }
  return auth.clientId;
}

/**
 * principal + connection ensured 반환 (upsert — 동시 요청해도 UNIQUE로 수렴).
 */
export async function ensureIdentity(pool: Pool, sub: string): Promise<Identity> {
  const principal = await pool.query<{ id: string }>(
    `INSERT INTO principals (auth_subject, role)
     VALUES ($1, 'service')
     ON CONFLICT (auth_subject) DO UPDATE SET auth_subject = EXCLUDED.auth_subject
     RETURNING id`,
    [sub]
  );
  const principalId = principal.rows[0]?.id;
  if (principalId === undefined) {
    throw new Error("ensureIdentity: principal upsert returned no row");
  }
  const connection = await pool.query<{ id: string }>(
    `INSERT INTO agent_connections (principal_id, auth_subject)
     VALUES ($1, $2)
     ON CONFLICT (principal_id, auth_subject)
     DO UPDATE SET last_seen_at = now(), active = TRUE
     RETURNING id`,
    [principalId, sub]
  );
  const connectionId = connection.rows[0]?.id;
  if (connectionId === undefined) {
    throw new Error("ensureIdentity: connection upsert returned no row");
  }
  return { sub, principalId, connectionId };
}