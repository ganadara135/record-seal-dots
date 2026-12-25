/**
 * DB 마이그레이션 실행 (node-pg-migrate — 세부 계획서 결정 D-2).
 *
 * 마이그레이션 파일: db/migrations/*.sql (node-pg-migrate v9 SQL 형식:
 * "-- Up Migration" / "-- Down Migration" 섹션).
 * dir은 cwd 기준 해석 — 컨테이너(/app)와 호스트 저장소 루트에서 모두 "db/migrations".
 * api 시작 시 자동 실행되며, advisory lock으로 동시 기동을 직렬화한다.
 */

import { runner } from "node-pg-migrate";
import type { Logger } from "../log.js";

export const MIGRATIONS_DIR = "db/migrations";
export const MIGRATIONS_TABLE = "schema_migrations";

export async function runMigrations(databaseUrl: string, logger: Logger): Promise<void> {
  await runner({
    databaseUrl,
    dir: MIGRATIONS_DIR,
    direction: "up",
    migrationsTable: MIGRATIONS_TABLE,
    checkOrder: true,
    log: (msg) => {
      logger.info("db migration", { msg: String(msg) });
    },
  });
}