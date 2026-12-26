/**
 * RS-D3 S3 실행 파이프라인 통합 시험 (계획서 §6 S3 — worker/claim/transport/reaper).
 *
 * 실행 (compose 네트워크 안 — api env 상속: DATABASE_URL, WITNESS_*, 토큰):
 *   docker compose -p rs-dots-poc run --rm \
 *     -v "<저장소 경로>:/work" -w /work \
 *     -e RS_TEST_API_URL=http://api:8787 \
 *     -e RS_TEST_TOKEN_URL=http://keycloak:8080/realms/rs-d0/protocol/openid-connect/token \
 *     api node --test tests/integration/l3-execution.test.mjs
 *
 * 하네스 DB 접근(결정 D-8): 이 파일만 DATABASE_URL로 직접 조회/주입한다 —
 * 증거 단정(읽기)·만료/철회 주입·stuck 행 주입(쓰기) 한정. tests/ 밖 경로 없음.
 *
 * 주 시험 (main api의 worker가 실제 처리 — 1s tick):
 * - T04: L2 → READY → claim → SENDING → EXECUTED + delivery accepted + outbox .eml
 * - T05-fast: L3 → WAITING_ACK → (실제 witness ACK) → REVIEW_WINDOW →
 *   fast-forward → READY → EXECUTED + receipt
 * - T08: 대기 중 위임 철회 → REVOKED + 발송 0
 * - T09: 만료 → EXPIRED + 발송 0 (ACK 경합은 REVIEW_WINDOW→EXPIRED로 수렴)
 * - T14-stuck: 오래된 claimed_at SENDING 주입 → reaper → DELIVERY_UNKNOWN
 * - T14-dup: delivery 선주입 READY → claim UNIQUE skip → 이중 발송 0
 *
 * 실패 주입 시험 (T18/T19 — suite 내 실행, scratch DB + 자체 worker):
 * - T18: GMAIL_SMTP 게이트(미활성) → READY→FAILED(send_failed) + 발송 0
 * - T19: TEST_DOUBLE ambiguous → DELIVERY_UNKNOWN + 자동 재전송 0
 *   main api의 worker와 무관(독립 scratch DB) — 결정론적 실패 주입.
 *   scratch DB는 시험 종료 시 DROP한다.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join } from "node:path";

const API = process.env.RS_TEST_API_URL ?? "http://api:8787";
const TOKEN_URL =
  process.env.RS_TEST_TOKEN_URL ??
  "http://keycloak:8080/realms/rs-d0/protocol/openid-connect/token";
const CLIENT_ID = process.env.RS_TEST_CLIENT_ID ?? "rs-test-client";
const CLIENT_SECRET = process.env.RS_TEST_CLIENT_SECRET;
const DATABASE_URL = process.env.DATABASE_URL;
const OUTBOX_DIR = "/data/smtp-outbox";
const RECIPIENT = "k.cod.hack@gmail.com";

const tokenCache = new Map();
async function tokenFor(scopes) {
  const cached = tokenCache.get(scopes);
  if (cached !== undefined) {
    return cached;
  }
  const res = await fetch(TOKEN_URL, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      "x-forwarded-proto": "https",
    },
    body: new URLSearchParams({
      grant_type: "client_credentials",
      client_id: CLIENT_ID,
      client_secret: CLIENT_SECRET ?? "",
      scope: scopes,
    }),
  });
  const body = await res.json().catch(() => ({}));
  assert.ok(res.ok && typeof body.access_token === "string", `토큰 발급 실패: ${res.status}`);
  tokenCache.set(scopes, body.access_token);
  return body.access_token;
}
const agentToken = () => tokenFor("rs.tools.read rs.tools.write");
const ownerToken = () => tokenFor("rs.owner");

async function rest(method, path, { token, body } = {}) {
  return fetch(`${API}${path}`, {
    method,
    headers: {
      ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let harness; // 하네스 DB 풀 (읽기 단정 + 주입 전용)

async function dbQuery(sql, params = []) {
  return harness.query(sql, params);
}

/** 상태 폴링 — worker tick(1s) 수렴 대기. */
async function waitForStatus(requestId, allowed, timeoutMs = 25000) {
  const deadline = Date.now() + timeoutMs;
  let last = "(none)";
  while (Date.now() < deadline) {
    const res = await dbQuery(`SELECT status FROM requests WHERE id = $1`, [requestId]);
    last = res.rows[0]?.status ?? "(gone)";
    if (allowed.includes(last)) {
      return last;
    }
    await sleep(400);
  }
  throw new Error(`상태 수렴 시간 초과: 기대=${allowed.join("/")} 최종=${last}`);
}

/** 시험별 독립 위임 생성 (철회/만료 주입이 공용 위임을 오염하지 않게). */
async function createDelegation(actions = ["create_draft", "send_test_email"], minutes = 30) {
  const ot = await ownerToken();
  const conns = await (await rest("GET", "/api/owner/connections", { token: ot })).json();
  const connectionId = conns.connections[0].connection_id;
  const intent = await (
    await rest("POST", "/api/owner/intents", {
      token: ot,
      body: { description: "RS-D3 S3 실행 시험 의도 (비민감)" },
    })
  ).json();
  const del = await (
    await rest("POST", "/api/owner/delegations", {
      token: ot,
      body: {
        intent_id: intent.intent_id,
        connection_id: connectionId,
        allowed_actions: actions,
        allowed_recipient: RECIPIENT,
        valid_until_minutes: minutes,
      },
    })
  ).json();
  return del.delegation_id;
}

async function createRequest(delegationId, overrides = {}) {
  const res = await rest("POST", "/api/agent/requests", {
    token: await agentToken(),
    body: {
      delegation_id: delegationId,
      action_type: "send_test_email",
      recipient: RECIPIENT,
      fixture_id: "PUBLIC_FIXTURE_01",
      idempotency_key: `RS-D3-S3-${randomUUID()}`,
      ...overrides,
    },
  });
  return { res, body: await res.json() };
}

test.before(async () => {
  assert.ok(CLIENT_SECRET, "RS_TEST_CLIENT_SECRET 이 필요합니다");
  assert.ok(DATABASE_URL, "DATABASE_URL 이 필요합니다 (compose run env 상속)");
  harness = new Pool({ connectionString: DATABASE_URL });
  // 연결 lazy 생성 보장
  await rest("GET", "/api/agent/delegations", { token: await agentToken() });
});

test.after(async () => {
  if (harness !== undefined) {
    await harness.end();
  }
});

/* ---------- T04: L2 실행 파이프라인 ---------- */

test("T04: L2 → READY → worker claim → EXECUTED + delivery accepted + outbox", async () => {
  const delegationId = await createDelegation();
  const { res, body } = await createRequest(delegationId);
  assert.equal(res.status, 201);
  assert.equal(body.status, "READY");
  assert.equal(body.level, "L2");

  const final = await waitForStatus(body.request_id, ["EXECUTED"]);
  assert.equal(final, "EXECUTED");

  // delivery 행 검증
  const del = await dbQuery(
    `SELECT target, fixture_digest, message_id, claimed_at, attempted_at, accepted_at,
       result, smtp_response_code, transport_mode
     FROM smtp_deliveries WHERE request_id = $1`,
    [body.request_id]
  );
  assert.equal(del.rows.length, 1, "delivery 1행이어야 함");
  const d = del.rows[0];
  assert.equal(d.result, "accepted");
  assert.equal(d.transport_mode, "TEST_DOUBLE");
  assert.equal(d.target, RECIPIENT);
  assert.match(d.message_id, /^<[0-9a-f-]{36}@record-seal\.test>$/);
  assert.ok(d.claimed_at instanceof Date && d.attempted_at instanceof Date && d.accepted_at instanceof Date);

  // outbox .eml 캡처 (RS-T20 lite — 전체 검증은 S4)
  assert.ok(existsSync(OUTBOX_DIR), `outbox 디렉터리 없음: ${OUTBOX_DIR}`);
  const uuidPart = d.message_id.replace(/^<|@record-seal\.test>$/g, "");
  const files = readdirSync(OUTBOX_DIR).filter((f) => f.includes(uuidPart));
  assert.equal(files.length, 1, `.eml ${files.length}건`);
  const eml = readFileSync(join(OUTBOX_DIR, files[0]), "utf8");
  assert.ok(eml.startsWith("From: Record Seal Test"));
  assert.ok(eml.includes(`To: ${RECIPIENT}\r\n`));
  assert.ok(!eml.includes("Cc:") && !eml.includes("Bcc:") && !eml.includes("Reply-To:"));
  assert.ok(eml.includes("프로젝트 진행 상황 보고"), "본문 == PUBLIC fixture 원문");

  // 감사 체인: send_accepted
  const audit = await dbQuery(
    `SELECT event_type FROM audit_events WHERE request_id = $1 ORDER BY id`,
    [body.request_id]
  );
  const types = audit.rows.map((r) => r.event_type);
  assert.ok(types.includes("pre_recorded"), `pre_recorded 누락: ${types}`);
  assert.ok(types.includes("send_accepted"), `send_accepted 누락: ${types}`);
});

/* ---------- T05-fast: L3 ACK → 검토 → 실행 ---------- */

test("T05-fast: L3 → WAITING_ACK → 실제 witness ACK → REVIEW_WINDOW → fast-forward → EXECUTED", async () => {
  const delegationId = await createDelegation();
  const { res, body } = await createRequest(delegationId, {
    fixture_id: "RESTRICTED_FIXTURE_01",
  });
  assert.equal(res.status, 201);
  assert.equal(body.status, "WAITING_ACK");
  assert.equal(body.level, "L3");

  // ACK 펌프 수렴 (witness 실서비스 — SIGN 검증 포함)
  await waitForStatus(body.request_id, ["REVIEW_WINDOW"], 15000);
  const rw = await dbQuery(
    `SELECT review_until FROM requests WHERE id = $1`,
    [body.request_id]
  );
  const reviewUntil = rw.rows[0].review_until;
  assert.ok(reviewUntil instanceof Date, "review_until 미설정");
  const deltaSec = (reviewUntil.getTime() - Date.now()) / 1000;
  assert.ok(deltaSec > 30 && deltaSec <= 61, `review window ≈60초 기대: ${deltaSec.toFixed(1)}s`);

  // receipt 등록 + 서명 스키마 필드 확인 (서명 검증 자체는 witness.test/S4 T15 CLI)
  const receipt = await dbQuery(
    `SELECT witness_id, action_hash, signature FROM receipts WHERE request_id = $1`,
    [body.request_id]
  );
  assert.equal(receipt.rows.length, 1, "receipt 1행이어야 함");
  assert.match(receipt.rows[0].signature, /^[A-Za-z0-9+/=]+$/);
  const reqHash = await dbQuery(`SELECT action_hash FROM requests WHERE id = $1`, [body.request_id]);
  assert.equal(receipt.rows[0].action_hash, reqHash.rows[0].action_hash, "receipt action_hash 불일치");

  // fast-forward (하네스 주입 — 60초 대기 생략. 권위 60초 실측은 S5 RS_TEST_SLOW)
  await dbQuery(
    `UPDATE requests SET review_until = now() - interval '1 second' WHERE id = $1`,
    [body.request_id]
  );

  await waitForStatus(body.request_id, ["EXECUTED"]);
  const del = await dbQuery(
    `SELECT result, transport_mode FROM smtp_deliveries WHERE request_id = $1`,
    [body.request_id]
  );
  assert.equal(del.rows.length, 1);
  assert.equal(del.rows[0].result, "accepted");

  const audit = await dbQuery(
    `SELECT event_type FROM audit_events WHERE request_id = $1 ORDER BY id`,
    [body.request_id]
  );
  const types = audit.rows.map((r) => r.event_type);
  for (const expected of ["pre_recorded", "ack_received", "review_passed", "send_accepted"]) {
    assert.ok(types.includes(expected), `audit ${expected} 누락: ${types}`);
  }
});

/* ---------- T05-slow: 권위 60초 실측 (RS_TEST_SLOW=1 전용) ---------- */

test("T05-slow: L3 실측 — 검토시간 60초 이상 경과 후 EXECUTED (RS_TEST_SLOW=1)", {
  skip:
    process.env.RS_TEST_SLOW !== "1"
      ? "RS_TEST_SLOW=1 전용 — 60초 권위 실측(PLAN §11.2 정량 목표). fast-forward 경로는 T05-fast가 커버."
      : false,
}, async () => {
  const delegationId = await createDelegation();
  const { res, body } = await createRequest(delegationId, {
    fixture_id: "RESTRICTED_FIXTURE_01",
  });
  assert.equal(res.status, 201);
  assert.equal(body.status, "WAITING_ACK");

  // ACK 수렴 — review_until = ACK시각 + 60초(env 기본)
  const rwAt = Date.now();
  await waitForStatus(body.request_id, ["REVIEW_WINDOW"], 15000);
  const rw = await dbQuery(`SELECT review_until FROM requests WHERE id = $1`, [body.request_id]);
  const reviewUntil = rw.rows[0].review_until;
  assert.ok(reviewUntil instanceof Date, "review_until 미설정");
  const windowSec = (reviewUntil.getTime() - rwAt) / 1000;
  assert.ok(
    windowSec >= 40 && windowSec <= 65,
    `review window ≈60s 기대(관측 오차 포함): ${windowSec.toFixed(1)}s`
  );

  // fast-forward 없이 실제 대기 — PLAN §11.2 "L3에서 ACK부터 최소 60초"
  await waitForStatus(body.request_id, ["EXECUTED"], 100000);
  const elapsedSec = (Date.now() - rwAt) / 1000;
  assert.ok(elapsedSec >= 60, `ACK→EXECUTED 실경과 60초 이상: ${elapsedSec.toFixed(1)}s`);

  const del = await dbQuery(
    `SELECT result, transport_mode FROM smtp_deliveries WHERE request_id = $1`,
    [body.request_id]
  );
  assert.equal(del.rows.length, 1);
  assert.equal(del.rows[0].result, "accepted");
  assert.equal(del.rows[0].transport_mode, "TEST_DOUBLE");

  // veto 기회 실재 검증: REVIEW_WINDOW에서 veto 가능했을 것 (감사 체인에
  // ack_received → review_passed → send_accepted 순서로 기록)
  const audit = await dbQuery(
    `SELECT event_type FROM audit_events WHERE request_id = $1 ORDER BY id`,
    [body.request_id]
  );
  const types = audit.rows.map((r) => r.event_type);
  for (const expected of ["pre_recorded", "ack_received", "review_passed", "send_accepted"]) {
    assert.ok(types.includes(expected), `audit ${expected} 누락: ${types}`);
  }
});

/* ---------- T08: 대기 중 철회 ---------- */

test("T08: WAITING_ACK/REVIEW_WINDOW 중 위임 철회 → REVOKED + 발송 0", async () => {
  const delegationId = await createDelegation();
  const { body } = await createRequest(delegationId, {
    fixture_id: "RESTRICTED_FIXTURE_01",
  });
  // 지체 없이 철회 — ACK 경합 여부와 무관하게 REVOKED로 수렴해야 한다
  const revoke = await rest("POST", `/api/owner/delegations/${delegationId}/revoke`, {
    token: await ownerToken(),
  });
  assert.equal(revoke.status, 200);

  const final = await waitForStatus(body.request_id, ["REVOKED"]);
  assert.equal(final, "REVOKED");
  const del = await dbQuery(
    `SELECT COUNT(*)::int AS n FROM smtp_deliveries WHERE request_id = $1`,
    [body.request_id]
  );
  assert.equal(del.rows[0].n, 0, "철회 후 발송권 선점이 있으면 안 됨");
});

/* ---------- T09: 만료 → EXPIRED ---------- */

test("T09: 요청 만료 주입 → EXPIRED + 발송 0 (ACK 경합 수렴 포함)", async () => {
  const delegationId = await createDelegation();
  const { body } = await createRequest(delegationId, {
    fixture_id: "RESTRICTED_FIXTURE_01",
  });
  // 만료 주입 — ACK 전에 sweep이 태어나면 WAITING_ACK→EXPIRED,
  // ACK 후면 REVIEW_WINDOW→EXPIRED (전이표상 모두 허용 전이).
  await dbQuery(`UPDATE requests SET expires_at = now() - interval '1 second' WHERE id = $1`, [
    body.request_id,
  ]);

  const final = await waitForStatus(body.request_id, ["EXPIRED"]);
  assert.equal(final, "EXPIRED");
  const del = await dbQuery(
    `SELECT COUNT(*)::int AS n FROM smtp_deliveries WHERE request_id = $1`,
    [body.request_id]
  );
  assert.equal(del.rows[0].n, 0, "만료 후 발송권 선점이 있으면 안 됨");
});

/* ---------- T14-stuck: reaper ---------- */

test("T14-stuck: 오래된 claimed_at SENDING → reaper → DELIVERY_UNKNOWN(worker_crash)", async () => {
  const delegationId = await createDelegation();
  const requestId = randomUUID();
  const messageId = `<${randomUUID()}@record-seal.test>`;
  // 하네스 주입: 실행 중 중단된 행 시뮬레이션 (claimed_at 10분 전 — grace 초과)
  const seeded = await dbQuery(
    `INSERT INTO requests
       (id, principal_id, connection_id, delegation_id, idempotency_key,
        action_type, target, fixture_id, action_hash, input_hash,
        policy_version, level, status, expires_at)
     SELECT $1, r.principal_id, r.connection_id, r.delegation_id, $2,
       'send_test_email', $3, 'PUBLIC_FIXTURE_01', $4, $5,
       'rs-policy-v1', 'L2', 'SENDING', now() + interval '30 minutes'
     FROM requests r ORDER BY r.created_at DESC LIMIT 1`,
    [requestId, `stuck-${randomUUID()}`, RECIPIENT, "c".repeat(64), "d".repeat(64)]
  );
  assert.equal(seeded.rowCount, 1, "seed 실패 — 기존 요청 행 없음?");
  await dbQuery(
    `INSERT INTO smtp_deliveries
       (request_id, target, fixture_digest, message_id, claimed_at, transport_mode)
     VALUES ($1, $2, $3, $4, now() - interval '10 minutes', 'TEST_DOUBLE')`,
    [requestId, RECIPIENT, "e".repeat(64), messageId]
  );

  const final = await waitForStatus(requestId, ["DELIVERY_UNKNOWN"]);
  assert.equal(final, "DELIVERY_UNKNOWN");
  const del = await dbQuery(
    `SELECT result, error_category FROM smtp_deliveries WHERE request_id = $1`,
    [requestId]
  );
  assert.equal(del.rows[0].result, "unknown");
  assert.equal(del.rows[0].error_category, "worker_crash");
  // 재선점·재전송 없음: delivery 1행 유지
  const count = await dbQuery(
    `SELECT COUNT(*)::int AS n FROM smtp_deliveries WHERE request_id = $1`,
    [requestId]
  );
  assert.equal(count.rows[0].n, 1);
});

/* ---------- T14-dup: claim UNIQUE 배타 ---------- */

test("T14-dup: delivery 선주입 READY → claim skip (이중 발송 0)", async () => {
  const delegationId = await createDelegation();
  // claim 검증 순서상 해시 불일치는 UNIQUE skip 전에 FAILED로 간다 —
  // 그래서 실제 스냅샷 해시를 계산해 주입한다 (core는 컨테이너 /app 경로).
  const core = await import("/app/node_modules/@rs-dots/core/dist/index.js");
  const delRow = (
    await dbQuery(`SELECT expires_at FROM delegations WHERE id = $1`, [delegationId])
  ).rows[0];
  const fxRow = (
    await dbQuery(`SELECT digest FROM fixtures WHERE id = 'PUBLIC_FIXTURE_01'`)
  ).rows[0];
  const requestId = randomUUID();
  const actionHash = core.computeActionHash({
    action_type: "send_test_email",
    target: RECIPIENT,
    fixture_digest: fxRow.digest,
    policy_version: "rs-policy-v1",
    delegation_id: delegationId,
    request_id: requestId,
    expires_at: delRow.expires_at.toISOString(),
  });
  // 다른 worker가 선점한 상태 시뮬레이션: READY 행 + delivery 존재
  // (principal/connection은 기존 행에서 차용 — FK 충족)
  await dbQuery(
    `INSERT INTO requests
       (id, principal_id, connection_id, delegation_id, idempotency_key,
        action_type, target, fixture_id, action_hash, input_hash,
        policy_version, level, status, expires_at)
     SELECT $1, r.principal_id, r.connection_id, $2, $3,
       'send_test_email', $4, 'PUBLIC_FIXTURE_01', $5, $6,
       'rs-policy-v1', 'L2', 'READY', $7
     FROM requests r ORDER BY r.created_at DESC LIMIT 1`,
    [
      requestId,
      delegationId,
      `dup-${randomUUID()}`,
      RECIPIENT,
      actionHash,
      "0".repeat(64),
      delRow.expires_at,
    ]
  );
  await dbQuery(
    `INSERT INTO smtp_deliveries
       (request_id, target, fixture_digest, message_id, claimed_at, transport_mode)
     VALUES ($1, $2, $3, $4, now(), 'TEST_DOUBLE')`,
    [requestId, RECIPIENT, fxRow.digest, `<${randomUUID()}@record-seal.test>`]
  );

  // worker tick 몇 회 대기 — claim은 UNIQUE 충돌로 skip되어야 한다
  await sleep(4000);
  const st = await dbQuery(`SELECT status FROM requests WHERE id = $1`, [requestId]);
  assert.equal(st.rows[0].status, "READY", "UNIQUE 충돌 시 READY 유지(skip)");
  const count = await dbQuery(
    `SELECT COUNT(*)::int AS n FROM smtp_deliveries WHERE request_id = $1`,
    [requestId]
  );
  assert.equal(count.rows[0].n, 1, "delivery 이중 생성 금지");
});

/* ---------- scratch DB helpers (T18/T19 공용 — 결정 D-8 하네스 범위) ---------- */

/**
 * scratch DB 생성 + Pool 반환 (main 접속으로 DROP/CREATE — rs_api는 superuser).
 * 실패 주입 실행은 main worker와 무관한 자체 worker가 전담한다 (결정론).
 */
async function createScratchPool(name) {
  try {
    await harness.query(`DROP DATABASE IF EXISTS ${name}`);
  } catch {
    // DROP 실패 무시 (없을 수 있음)
  }
  try {
    await harness.query(`CREATE DATABASE ${name}`);
  } catch (err) {
    // 이미 존재(42P04)만 허용 — 그 외 전파
    if (err?.code !== "42P04") {
      throw err;
    }
  }
  // URL 클래스로 pathname만 교체 (정규식 조립은 비밀번호 special case 위험)
  const u = new URL(DATABASE_URL);
  u.pathname = `/${name}`;
  return new Pool({ connectionString: u.toString() });
}

async function dropScratchDb(name) {
  try {
    await harness.query(`DROP DATABASE IF EXISTS ${name}`);
  } catch {
    // best-effort
  }
}

/**
 * scratch DB에 migration + 최소 시드(READY L2 send_test_email 요청) 주입.
 * @returns {{scratch: Pool, requestId: string, core: object, quietLogger: object}}
 */
async function seedScratchReadyL2(name, subjectTag) {
  const { runMigrations } = await import("/app/apps/api/dist/db/migrate.js");
  const { createLogger } = await import("/app/apps/api/dist/log.js");
  const core = await import("/app/node_modules/@rs-dots/core/dist/index.js");
  const quietLogger = createLogger({ service: subjectTag, version: "0" });

  const scratch = await createScratchPool(name);
  const u = new URL(DATABASE_URL);
  u.pathname = `/${name}`;
  await runMigrations(u.toString(), quietLogger);

  const principal = (await scratch.query(
    `INSERT INTO principals (auth_subject, role) VALUES ($1, 'service') RETURNING id`,
    [subjectTag]
  )).rows[0];
  const conn = (await scratch.query(
    `INSERT INTO agent_connections (principal_id, auth_subject) VALUES ($1, $2) RETURNING id`,
    [principal.id, subjectTag]
  )).rows[0];
  const intent = (await scratch.query(
    `INSERT INTO intents (principal_id, description) VALUES ($1, $2) RETURNING id`,
    [principal.id, `${subjectTag} scratch 의도`]
  )).rows[0];
  const expiresAt = new Date(Date.now() + 30 * 60_000);
  const deliv = (await scratch.query(
    `INSERT INTO delegations
       (intent_id, connection_id, action_set, allowed_recipient, policy_version, expires_at)
     VALUES ($1, $2, ARRAY['send_test_email'], $3, 'rs-policy-v1', $4)
     RETURNING id`,
    [intent.id, conn.id, RECIPIENT, expiresAt]
  )).rows[0];
  const fx = (await scratch.query(
    `SELECT digest FROM fixtures WHERE id = 'PUBLIC_FIXTURE_01'`
  )).rows[0];
  const requestId = randomUUID();
  const actionHash = core.computeActionHash({
    action_type: "send_test_email",
    target: RECIPIENT,
    fixture_digest: fx.digest,
    policy_version: "rs-policy-v1",
    delegation_id: deliv.id,
    request_id: requestId,
    expires_at: expiresAt.toISOString(),
  });
  await scratch.query(
    `INSERT INTO requests
       (id, principal_id, connection_id, delegation_id, idempotency_key,
        action_type, target, fixture_id, action_hash, input_hash,
        policy_version, level, status, expires_at)
     VALUES ($1, $2, $3, $4, $5, 'send_test_email', $6, 'PUBLIC_FIXTURE_01',
       $7, $8, 'rs-policy-v1', 'L2', 'READY', $9)`,
    [requestId, principal.id, conn.id, deliv.id, `${subjectTag}-${randomUUID()}`, RECIPIENT, actionHash, "a".repeat(64), expiresAt]
  );
  return { scratch, requestId, core, quietLogger };
}

/* ---------- T18: GMAIL_SMTP 게이트 (RS-T18 — 실행은 suite 내, scratch worker) ---------- */

test("T18: GMAIL_SMTP + 미활성 → READY→FAILED(send_failed_config) + 발송 0", async () => {
  const NAME = "rs_test_gmail_gate";
  const { startWorker } = await import("/app/apps/api/dist/executor/worker.js");
  const { scratch, requestId, quietLogger } = await seedScratchReadyL2(NAME, "t18");
  const worker = startWorker({
    pool: scratch,
    config: {
      witnessUrl: "http://witness:8090",
      witnessSecret: "",
      reviewWindowSeconds: 5,
      workerIntervalMs: 300,
      sendingGraceMs: 60_000,
      // 게이트 대상: GMAIL_SMTP 모드 + 미활성(기본) → transport 구성 오류
      smtpTransportMode: "GMAIL_SMTP",
      smtpEnabled: false,
      testDoubleMode: "accept",
    },
    logger: quietLogger,
  });
  try {
    const final = await (async () => {
      const deadline = Date.now() + 15_000;
      let st = "(none)";
      while (Date.now() < deadline) {
        const r = await scratch.query(`SELECT status FROM requests WHERE id = $1`, [requestId]);
        st = r.rows[0]?.status ?? "(gone)";
        if (st === "FAILED") return st;
        await sleep(300);
      }
      return st;
    })();
    assert.equal(final, "FAILED", "GMAIL 미활성 시 READY→FAILED (종단)");
    // 발송권 소모 없음: delivery 0행
    const del = await scratch.query(
      `SELECT COUNT(*)::int AS n FROM smtp_deliveries WHERE request_id = $1`,
      [requestId]
    );
    assert.equal(del.rows[0].n, 0, "게이트 차단 — 발송권 선점 금지");
    // 감사: send_failed (reason=transport_config_error)
    const audit = await scratch.query(
      `SELECT event_type, details FROM audit_events WHERE request_id = $1`,
      [requestId]
    );
    const ev = audit.rows.find((r) => r.event_type === "send_failed");
    assert.ok(ev !== undefined, `send_failed 감사 누락: ${audit.rows.map((r) => r.event_type)}`);
    assert.match(String(ev.details), /transport_config_error/);
    // 성공으로 표시되지 않음: status FAILED (EXECUTED 아님) 확인됨 — 재전송도 없음(종단)
  } finally {
    worker.stop();
    await scratch.end();
    await dropScratchDb(NAME);
  }
});

/* ---------- T19: ambiguous (RS-T19 — suite 내 실행, scratch worker) ---------- */

test("T19: TEST_DOUBLE ambiguous → DELIVERY_UNKNOWN + 자동 재전송 0", async () => {
  const NAME = "rs_test_ambiguous";
  const { startWorker } = await import("/app/apps/api/dist/executor/worker.js");
  const { scratch, requestId, quietLogger } = await seedScratchReadyL2(NAME, "t19");
  const worker = startWorker({
    pool: scratch,
    config: {
      witnessUrl: "http://witness:8090",
      witnessSecret: "",
      reviewWindowSeconds: 5,
      workerIntervalMs: 300,
      sendingGraceMs: 60_000,
      smtpTransportMode: "TEST_DOUBLE",
      testDoubleMode: "ambiguous",
    },
    logger: quietLogger,
  });
  try {
    const deadline = Date.now() + 20_000;
    let status = "(none)";
    while (Date.now() < deadline) {
      const st = await scratch.query(`SELECT status FROM requests WHERE id = $1`, [requestId]);
      status = st.rows[0]?.status ?? "(gone)";
      if (status === "DELIVERY_UNKNOWN") break;
      await sleep(300);
    }
    assert.equal(status, "DELIVERY_UNKNOWN", `ambiguous → DELIVERY_UNKNOWN 기대: ${status}`);
    const del = await scratch.query(
      `SELECT result, error_category, attempted_at FROM smtp_deliveries WHERE request_id = $1`,
      [requestId]
    );
    assert.equal(del.rows.length, 1);
    assert.equal(del.rows[0].result, "unknown");
    assert.equal(del.rows[0].error_category, "ambiguous");
    assert.ok(del.rows[0].attempted_at instanceof Date, "attempted_at 기록");

    // 자동 재전송 0 — 3초 더 대기 후에도 1행 유지 (PLAN §5.2)
    await sleep(3000);
    const again = await scratch.query(
      `SELECT COUNT(*)::int AS n FROM smtp_deliveries WHERE request_id = $1`,
      [requestId]
    );
    assert.equal(again.rows[0].n, 1, "자동 재전송하면 안 됨");
    const st2 = await scratch.query(`SELECT status FROM requests WHERE id = $1`, [requestId]);
    assert.equal(st2.rows[0].status, "DELIVERY_UNKNOWN");
  } finally {
    worker.stop();
    await scratch.end();
    await dropScratchDb(NAME);
  }
});