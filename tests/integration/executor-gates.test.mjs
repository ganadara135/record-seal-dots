/**
 * RS-D3 S4 게이트 시험 (계획서 §6 S4):
 * - RS-T13: veto 원자성 3분면 (veto-wins → VETOED+발송 0 / claim-wins → veto_too_late /
 *   invalid_state)
 * - RS-T15: witness-verify CLI 독립 대조 (VERIFY_OK → action_hash 변조 → VERIFY_FAIL →
 *   복원 → OK)
 * - RS-T20: outbox .eml 구조 검증 (단일 To, CC/BCC/첨부 없음, 본문==fixture 원문,
 *   Message-IDunique) + 헤더 인젝션 통로 차단 (CRLF recipient → 422)
 *
 * 실행 (l3-execution.test.mjs와 동일):
 *   docker compose -p rs-dots-poc run --rm \
 *     -v "<저장소 경로>:/work" -w /work \
 *     -e RS_TEST_API_URL=http://api:8787 \
 *     -e RS_TEST_TOKEN_URL=http://keycloak:8080/realms/rs-d0/protocol/openid-connect/token \
 *     api node --test tests/integration/executor-gates.test.mjs
 *
 * 하네스 DB 접근은 결정 D-8 범위(읽기 단정 + 주입) — tests/ 한정.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { Pool } from "pg";
import { readFileSync, readdirSync } from "node:fs";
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

let harness;

async function dbQuery(sql, params = []) {
  return harness.query(sql, params);
}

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

async function createDelegation(actions = ["create_draft", "send_test_email"]) {
  const ot = await ownerToken();
  const conns = await (await rest("GET", "/api/owner/connections", { token: ot })).json();
  const connectionId = conns.connections[0].connection_id;
  const intent = await (
    await rest("POST", "/api/owner/intents", {
      token: ot,
      body: { description: "RS-D3 S4 게이트 시험 의도 (비민감)" },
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
        valid_until_minutes: 30,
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
      idempotency_key: `RS-D3-S4-${randomUUID()}`,
      ...overrides,
    },
  });
  return { res, body: await res.json() };
}

/** witness-verify CLI 실행 — exit code와 stdout 반환. */
function runVerifyCli(requestId) {
  try {
    const stdout = execFileSync(process.execPath, ["/app/tools/witness-verify.mjs", requestId], {
      encoding: "utf8",
      timeout: 20000,
    });
    return { code: 0, stdout };
  } catch (err) {
    return { code: err.status ?? 1, stdout: `${err.stdout ?? ""}${err.stderr ?? ""}` };
  }
}

test.before(async () => {
  assert.ok(CLIENT_SECRET, "RS_TEST_CLIENT_SECRET 이 필요합니다");
  assert.ok(DATABASE_URL, "DATABASE_URL 이 필요합니다");
  harness = new Pool({ connectionString: DATABASE_URL });
  await rest("GET", "/api/agent/delegations", { token: await agentToken() });
});

test.after(async () => {
  if (harness !== undefined) {
    await harness.end();
  }
});

/* ---------- RS-T13: veto 원자성 3분면 ---------- */

test("T13-a: REVIEW_WINDOW 중 veto → VETOED + 발송 0 (veto-wins)", async () => {
  const delegationId = await createDelegation();
  const { res, body } = await createRequest(delegationId, {
    fixture_id: "RESTRICTED_FIXTURE_01",
  });
  assert.equal(res.status, 201);
  // ACK 펌프 수렴 (REVIEW_WINDOW)
  await waitForStatus(body.request_id, ["REVIEW_WINDOW"], 15000);

  const veto = await rest("POST", `/api/owner/requests/${body.request_id}/veto`, {
    token: await ownerToken(),
    body: { reason: "T13-a 검토 중 거부" },
  });
  assert.equal(veto.status, 200);
  assert.deepEqual(await veto.json(), { request_id: body.request_id, status: "VETOED" });

  // worker tick 몇 회 — 선점 불가, 발송 0
  await sleep(3000);
  const st = await dbQuery(`SELECT status FROM requests WHERE id = $1`, [body.request_id]);
  assert.equal(st.rows[0].status, "VETOED");
  const del = await dbQuery(
    `SELECT COUNT(*)::int AS n FROM smtp_deliveries WHERE request_id = $1`,
    [body.request_id]
  );
  assert.equal(del.rows[0].n, 0, "veto 후 발송권 선점 금지");
  const audit = await dbQuery(
    `SELECT event_type FROM audit_events WHERE request_id = $1 ORDER BY id`,
    [body.request_id]
  );
  const types = audit.rows.map((r) => r.event_type);
  assert.ok(types.includes("veto_committed"), `veto_committed 누락: ${types}`);
  for (const forbidden of ["delivery_claimed", "send_accepted", "send_rejected", "send_unknown"]) {
    assert.ok(!types.includes(forbidden), `금지 이벤트: ${forbidden}`);
  }
});

test("T13-b: EXECUTED 후 veto → 409 veto_too_late (claim-wins, 회수 불가 명시)", async () => {
  const delegationId = await createDelegation();
  const { body } = await createRequest(delegationId);
  await waitForStatus(body.request_id, ["EXECUTED"]);

  const veto = await rest("POST", `/api/owner/requests/${body.request_id}/veto`, {
    token: await ownerToken(),
    body: { reason: "T13-b 사후 거부 시도" },
  });
  assert.equal(veto.status, 409);
  const errBody = await veto.json();
  assert.equal(errBody.error, "veto_too_late");
  assert.match(errBody.message, /회수할 수 없습니다/);
});

test("T13-c: SENDING 중 veto → 409 veto_too_late (하네스 주입 — 결정론)", async () => {
  // SENDING은 HTTP 흐름으로 포착하기 어렵다(선점~전송 수 ms) — 주입으로 결정론화.
  // claimed_at=now → reaper grace(120s) 내 회수되지 않음.
  const requestId = randomUUID();
  const seeded = await dbQuery(
    `INSERT INTO requests
       (id, principal_id, connection_id, delegation_id, idempotency_key,
        action_type, target, fixture_id, action_hash, input_hash,
        policy_version, level, status, expires_at)
     SELECT $1, r.principal_id, r.connection_id, r.delegation_id, $2,
       'send_test_email', $3, 'PUBLIC_FIXTURE_01', $4, $5,
       'rs-policy-v1', 'L2', 'SENDING', now() + interval '30 minutes'
     FROM requests r ORDER BY r.created_at DESC LIMIT 1`,
    [requestId, `sending-${randomUUID()}`, RECIPIENT, "c".repeat(64), "d".repeat(64)]
  );
  assert.equal(seeded.rowCount, 1);
  await dbQuery(
    `INSERT INTO smtp_deliveries
       (request_id, target, fixture_digest, message_id, claimed_at, transport_mode)
     VALUES ($1, $2, $3, $4, now(), 'TEST_DOUBLE')`,
    [requestId, RECIPIENT, "e".repeat(64), `<${randomUUID()}@record-seal.test>`]
  );

  const veto = await rest("POST", `/api/owner/requests/${requestId}/veto`, {
    token: await ownerToken(),
  });
  assert.equal(veto.status, 409);
  assert.equal((await veto.json()).error, "veto_too_late");
});

test("T13-d: DENIED 행 veto → 409 invalid_state", async () => {
  const delegationId = await createDelegation();
  // 수신처 불일치 → 422 policy_denied (DENIED 행 저장 + request_id 반환)
  const { body } = await createRequest(delegationId, {
    recipient: "other@example.com",
  });
  assert.equal(body.error, "policy_denied");
  const deniedId = body.request_id;
  assert.ok(deniedId, "DENIED 행 request_id 누락");

  const veto = await rest("POST", `/api/owner/requests/${deniedId}/veto`, {
    token: await ownerToken(),
  });
  assert.equal(veto.status, 409);
  assert.equal((await veto.json()).error, "invalid_state");
});

/* ---------- RS-T15: witness-verify CLI 독립 대조 ---------- */

test("T15: CLI VERIFY_OK → action_hash 변조 → VERIFY_FAIL → 복원 → OK", async () => {
  const delegationId = await createDelegation();
  const { body } = await createRequest(delegationId, {
    fixture_id: "RESTRICTED_FIXTURE_01",
  });
  await waitForStatus(body.request_id, ["REVIEW_WINDOW"], 15000);
  await dbQuery(
    `UPDATE requests SET review_until = now() - interval '1 second' WHERE id = $1`,
    [body.request_id]
  );
  await waitForStatus(body.request_id, ["EXECUTED"]);

  // 1. 정상 대조
  const ok = runVerifyCli(body.request_id);
  assert.equal(ok.code, 0, `VERIFY_OK 기대: ${ok.stdout.slice(-300)}`);
  assert.match(ok.stdout, /VERIFY_OK/);
  assert.match(ok.stdout, /PASS\s+receipt 서명 검증/);

  // 2. 변조 탐지 — api 행의 action_hash 변경 (하네스 주입, 시험 후 복원)
  const original = (
    await dbQuery(`SELECT action_hash FROM requests WHERE id = $1`, [body.request_id])
  ).rows[0].action_hash;
  await dbQuery(`UPDATE requests SET action_hash = $2 WHERE id = $1`, [
    body.request_id,
    "f".repeat(64),
  ]);
  const tampered = runVerifyCli(body.request_id);
  assert.notEqual(tampered.code, 0, "변조 탐지 실패");
  assert.match(tampered.stdout, /VERIFY_FAIL/);
  assert.match(tampered.stdout, /action_hash/);

  // 3. 복원 → 재대조 OK
  await dbQuery(`UPDATE requests SET action_hash = $2 WHERE id = $1`, [
    body.request_id,
    original,
  ]);
  const restored = runVerifyCli(body.request_id);
  assert.equal(restored.code, 0, `복원 후 VERIFY_OK 기대: ${restored.stdout.slice(-300)}`);
});

/* ---------- RS-T20: 메시지 구조 + 인젝션 통로 ---------- */

test("T20: outbox .eml 구조 — 단일 To/무첨부/본문==fixture/Message-ID 고유", async () => {
  const delegationId = await createDelegation();
  const r1 = await createRequest(delegationId);
  const r2 = await createRequest(delegationId);
  await waitForStatus(r1.body.request_id, ["EXECUTED"]);
  await waitForStatus(r2.body.request_id, ["EXECUTED"]);

  const d1 = (
    await dbQuery(`SELECT message_id FROM smtp_deliveries WHERE request_id = $1`, [r1.body.request_id])
  ).rows[0];
  const d2 = (
    await dbQuery(`SELECT message_id FROM smtp_deliveries WHERE request_id = $1`, [r2.body.request_id])
  ).rows[0];
  assert.notEqual(d1.message_id, d2.message_id, "Message-ID 요청별 고유");

  const uuid1 = d1.message_id.replace(/^<|@record-seal\.test>$/g, "");
  const file1 = readdirSync(OUTBOX_DIR).find((f) => f.includes(uuid1));
  assert.ok(file1, `.eml 없음: ${uuid1}`);
  const eml = readFileSync(join(OUTBOX_DIR, file1), "utf8");

  // 헤더 구조
  const toLines = eml.split("\r\n").filter((l) => l.startsWith("To:"));
  assert.equal(toLines.length, 1, `To 헤더 ${toLines.length}건`);
  assert.equal(toLines[0], `To: ${RECIPIENT}`);
  for (const forbidden of ["Cc:", "Bcc:", "Reply-To:", "Content-Disposition", "multipart", "attachment"]) {
    assert.ok(!eml.includes(forbidden), `금지 요소: ${forbidden}`);
  }
  assert.match(
    eml.split("\r\n").find((l) => l.startsWith("Subject:")),
    /^Subject: \[Record Seal D3\] test email send [0-9a-f]{8}$/
  );
  assert.ok(eml.includes(`Message-ID: ${d1.message_id}`));

  // 본문 == PUBLIC fixture 원문 (정확 일치)
  const fx = (
    await dbQuery(`SELECT seeded_content FROM fixtures WHERE id = 'PUBLIC_FIXTURE_01'`)
  ).rows[0];
  const bodyPart = eml.split("\r\n\r\n").slice(1).join("\r\n\r\n");
  assert.equal(bodyPart, fx.seeded_content, "본문은 fixture 원문과 정확 일치");
});

test("T20-b: 헤더 인젝션 시도가 메시지 구성에 도달하지 못함 (CRLF recipient → 422)", async () => {
  const delegationId = await createDelegation();
  const res = await rest("POST", "/api/agent/requests", {
    token: await agentToken(),
    body: {
      delegation_id: delegationId,
      action_type: "send_test_email",
      recipient: `${RECIPIENT}\r\nBcc: ev@il.test`,
      fixture_id: "PUBLIC_FIXTURE_01",
      idempotency_key: `RS-D3-INJ-${randomUUID()}`,
    },
  });
  assert.equal(res.status, 422, "정책 거부여야 함 (수신처 불일치)");
  const errBody = await res.json();
  assert.equal(errBody.error, "policy_denied");
  // 응답 문구에도 인젝션 원문 에코 없음
  assert.ok(!String(errBody.message).includes("Bcc"), "응답에 인젝션 원문 에코");
});