/**
 * RS-D1 통합 시험 — PostgreSQL 스키마/제약 (계획서 §6 U-5, D1-3 게이트).
 *
 * 실행 (compose 네트워크 안, repo를 컨테이너에 마운트):
 *   docker compose -p rs-dots-poc run --rm -v "<저장소 경로>:/work" -w /work api node --test tests/integration/
 * 필요 환경 변수: DATABASE_URL (api 서비스가 주입)
 * 별도 rs_api_test DB를 만들고(없으면 생성) 시험 전 테이블을 truncate한다.
 * 운영 데이터(rs_api)는 건드리지 않는다.
 */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { Pool } from "pg";
import { runner } from "node-pg-migrate";

const BASE_URL = process.env.DATABASE_URL;

function toTestUrl(url) {
  return url.replace(/\/rs_api(\?|$)/, "/rs_api_test$1");
}

const TEST_URL = process.env.TEST_DATABASE_URL ?? (BASE_URL ? toTestUrl(BASE_URL) : undefined);

const TABLES = [
  "mcp_call_log",
  "probe_records",
  "audit_events",
  "requests",
  "delegations",
  "intents",
  "fixtures",
  "agent_connections",
  "principals",
];

// fixtures는 002_seed_fixtures가 시드하는 불변 데이터 — truncate 대상에서 제외
// (seed 검증 시험이 시드 행을 기대한다).
const MUTABLE_TABLES = TABLES.filter((t) => t !== "fixtures");

let admin;
let pool;

before(async () => {
  assert.ok(BASE_URL, "DATABASE_URL 이 필요합니다");
  assert.ok(TEST_URL, "TEST_DATABASE_URL 또는 DATABASE_URL 이 필요합니다");
  admin = new Pool({ connectionString: BASE_URL });
  try {
    await admin.query("CREATE DATABASE rs_api_test OWNER rs_api");
  } catch (err) {
    if (err.code !== "42P04") throw err; // duplicate_database: 기존 DB 재사용
  }
  pool = new Pool({ connectionString: TEST_URL });
  // 테스트 DB에는 api 컨테이너의 마이그레이션이 자동 적용되지 않으므로
  // 여기서 pending 마이그레이션을 직접 적용한다(idempotent — dir은 cwd 기준).
  await runner({
    databaseUrl: TEST_URL,
    dir: "db/migrations",
    direction: "up",
    migrationsTable: "schema_migrations",
    log: () => {},
  });
  for (const t of MUTABLE_TABLES) {
    await pool.query(`TRUNCATE TABLE ${t} CASCADE`);
  }
});

after(async () => {
  if (pool) await pool.end();
  if (admin) await admin.end();
});

/** 시험마다 고유의 principal + connection을 만든다. */
async function makePrincipalConnection(subject) {
  const p = await pool.query(
    "INSERT INTO principals (auth_subject, role) VALUES ($1, 'agent') RETURNING id",
    [subject]
  );
  const principalId = p.rows[0].id;
  const c = await pool.query(
    "INSERT INTO agent_connections (principal_id, auth_subject) VALUES ($1, $2) RETURNING id",
    [principalId, subject]
  );
  return { principalId, connectionId: c.rows[0].id };
}

test("schema: 001_init 테이블 전체 존재", async () => {
  const res = await pool.query(
    "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'"
  );
  const names = res.rows.map((r) => r.table_name);
  for (const t of [...TABLES, "schema_migrations"]) {
    assert.ok(names.includes(t), `테이블 누락: ${t}`);
  }
});

test("seed: fixture 2종 존재 + digest = SHA-256(seeded_content)", async () => {
  const res = await pool.query(
    "SELECT id, data_classification, digest, seeded_content FROM fixtures ORDER BY id"
  );
  assert.equal(res.rows.length, 2);
  const pub = res.rows.find((r) => r.id === "PUBLIC_FIXTURE_01");
  const restricted = res.rows.find((r) => r.id === "RESTRICTED_FIXTURE_01");
  assert.ok(pub, "PUBLIC_FIXTURE_01 누락");
  assert.ok(restricted, "RESTRICTED_FIXTURE_01 누락");
  assert.equal(pub.data_classification, "PUBLIC");
  assert.equal(restricted.data_classification, "RESTRICTED_FIXTURE");
  for (const r of [pub, restricted]) {
    const digest = createHash("sha256").update(r.seeded_content, "utf8").digest("hex");
    assert.equal(r.digest, digest, `${r.id} digest 불일치`);
  }
});

test("probe_records: 생성/조회/개수", async () => {
  await pool.query(
    "INSERT INTO probe_records (record_id, label, created_at, source) VALUES ($1, $2, $3, $4)",
    ["r-int-1", "integration fixture", "2026-12-25T00:00:00.000Z", "test"]
  );
  const got = await pool.query("SELECT * FROM probe_records WHERE record_id = $1", ["r-int-1"]);
  assert.equal(got.rows.length, 1);
  assert.equal(got.rows[0].label, "integration fixture");
  const count = await pool.query("SELECT COUNT(*)::int AS n FROM probe_records");
  assert.equal(count.rows[0].n, 1);
});

test("mcp_call_log: 기록/조회", async () => {
  await pool.query(
    `INSERT INTO mcp_call_log (ts, session_id, tool_name, ok, error, record_id, duration_ms)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [new Date().toISOString(), "abcd1234", "rs_ping", true, null, null, 1.5]
  );
  const res = await pool.query(
    "SELECT tool_name, ok, duration_ms FROM mcp_call_log ORDER BY id DESC LIMIT 1"
  );
  assert.equal(res.rows[0].tool_name, "rs_ping");
  assert.equal(res.rows[0].ok, true);
});

test("requests: 멱등성 UNIQUE(connection_id, idempotency_key) 위반 거부", async () => {
  const { principalId, connectionId } = await makePrincipalConnection("integ-unique");
  const insert = (idemKey) =>
    pool.query(
      `INSERT INTO requests (principal_id, connection_id, idempotency_key, action_type, action_hash, status)
       VALUES ($1, $2, $3, 'send_test_email', 'hash-x', 'RECEIVED')`,
      [principalId, connectionId, idemKey]
    );
  await insert("key-dup-1");
  await assert.rejects(insert("key-dup-1"), (err) => err.code === "23505");
});

test("requests: 서로 다른 connection의 같은 key는 허용 (UNIQUE 범위 확인)", async () => {
  const a = await makePrincipalConnection("integ-scope-a");
  const b = await makePrincipalConnection("integ-scope-b");
  const insert = (principalId, connectionId, idemKey) =>
    pool.query(
      `INSERT INTO requests (principal_id, connection_id, idempotency_key, action_type, action_hash, status)
       VALUES ($1, $2, $3, 'send_test_email', 'hash-x', 'RECEIVED')`,
      [principalId, connectionId, idemKey]
    );
  await insert(a.principalId, a.connectionId, "same-key");
  await insert(b.principalId, b.connectionId, "same-key"); // 다른 connection → 성공해야 함
});

test("requests: 존재하지 않는 fixture FK 위반 (23503)", async () => {
  const { principalId, connectionId } = await makePrincipalConnection("integ-fk");
  await assert.rejects(
    pool.query(
      `INSERT INTO requests (principal_id, connection_id, idempotency_key, action_type, action_hash, status, fixture_id)
       VALUES ($1, $2, $3, 'x', 'h', 'RECEIVED', 'NO_SUCH_FIXTURE')`,
      [principalId, connectionId, "fk-key-1"]
    ),
    (err) => err.code === "23503"
  );
});

test("fixtures: 잘못된 data_classification CHECK 위반 (23514)", async () => {
  await assert.rejects(
    pool.query(
      `INSERT INTO fixtures (id, type, data_classification, digest, seeded_content)
       VALUES ('BAD_FIXTURE', 'x', 'SECRET', 'd', 'c')`
    ),
    (err) => err.code === "23514"
  );
});

test("fixtures: 시드 fixture digest 형식 고정 (변경은 새 마이그레이션 원칙 — 문서화 시험)", async () => {
  // DB 레벨에서는 UPDATE를 막지 않는다(애플리케이션 계층 원칙 — ADR-003 불변식 6).
  // 이 시험은 원칙이 스키마 강제가 아닌 문서/계약 원칙임을 고정한다.
  const res = await pool.query(
    "SELECT digest FROM fixtures WHERE id = 'PUBLIC_FIXTURE_01'"
  );
  assert.equal(res.rows.length, 1);
  assert.match(res.rows[0].digest, /^[0-9a-f]{64}$/);
});