/**
 * PostgreSQL 커넥션 풀.
 *
 * DATABASE_URL은 compose가 조립해 주입한다(.env의 POSTGRES_PASSWORD 사용).
 * URL 조립 시 비밀번호는 URL-safe 문자(hex/base64url)만 사용한다(.env.example 참고).
 */

import { Pool } from "pg";

export function createPool(databaseUrl: string): Pool {
  return new Pool({ connectionString: databaseUrl });
}