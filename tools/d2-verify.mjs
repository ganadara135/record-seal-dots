#!/usr/bin/env node
/**
 * 요청 스냅샷·감사 체인 독립 검증 (RS-D2 S4, 읽기 전용).
 *
 * 검증 항목:
 * 1. requests.action_hash 재계산 대조 — core computeActionHash(스냅샷 7필드:
 *    행위/대상/fixture digest/정책버전/위임ID/요청ID/만료)와 저장값 일치.
 * 2. audit_events 체인 — prev_digest 연결 + details(payload canonical)로
 *    digest 재계산 대조.
 * 3. 행 요약 — status/level/input_hash/만료 등.
 *
 * postgres는 호스트 포트를 노출하지 않으므로(설계 — 계획서 §5) 컨테이너 안에서 실행:
 *   docker compose -p rs-dots-poc exec -T api node /app/tools/d2-verify.mjs <request_id>
 *   docker compose -p rs-dots-poc exec -T -e REQUEST_ID=<uuid> api node /app/tools/d2-verify.mjs
 *
 * 한계(PLAN.md §5.2): 해시 체인만으로 운영자의 전체 기록 재작성은 방지하지
 * 못한다 — 이 도구는 "저장된 스냅샷/체인의 내부 일관성"만 검증한다.
 */

import { Pool } from "pg";
import { computeActionHash, digestOf } from "@rs-dots/core";

const databaseUrl = process.env.DATABASE_URL;
if (databaseUrl === undefined || databaseUrl === "") {
  console.error("DATABASE_URL 이 필요합니다 (컨테이너 exec로 실행하세요).");
  process.exit(2);
}

const requestId = process.argv[2] ?? process.env.REQUEST_ID;
if (typeof requestId !== "string" || requestId === "") {
  console.error("사용법: node d2-verify.mjs <request_id>");
  process.exit(2);
}

const pool = new Pool({ connectionString: databaseUrl });
let failures = 0;

function check(name, ok, detail) {
  if (ok) {
    console.log(`  PASS  ${name}`);
  } else {
    failures += 1;
    console.log(`  FAIL  ${name}${detail === undefined ? "" : ` — ${detail}`}`);
  }
}

try {
  // 1. 요청 행
  const reqRes = await pool.query(
    `SELECT id, principal_id, connection_id, delegation_id, idempotency_key,
       action_type, target, fixture_id, action_hash, input_hash,
       policy_version, level, status, created_at, expires_at, review_until
     FROM requests WHERE id = $1`,
    [requestId]
  );
  const req = reqRes.rows[0];
  if (req === undefined) {
    console.error(`요청을 찾을 수 없음: ${requestId}`);
    process.exit(1);
  }
  console.log(`[request] ${req.id}`);
  console.log(`  status=${req.status} level=${req.level ?? "-"} action=${req.action_type}`);
  console.log(`  target=${req.target ?? "-"} fixture=${req.fixture_id ?? "-"}`);
  console.log(`  created=${req.created_at.toISOString()} expires=${req.expires_at?.toISOString() ?? "-"}`);
  console.log(`  review_until=${req.review_until?.toISOString() ?? "-"}`);

  // 2. action_hash 재계산 (위임·fixture 원본 조회)
  if (req.delegation_id !== null && req.policy_version !== null) {
    const delRes = await pool.query(
      `SELECT id, policy_version, expires_at FROM delegations WHERE id = $1`,
      [req.delegation_id]
    );
    const del = delRes.rows[0];
    const fxRes =
      req.fixture_id === null
        ? { rows: [] }
        : await pool.query(`SELECT id, digest FROM fixtures WHERE id = $1`, [req.fixture_id]);
    const fx = fxRes.rows[0];
    const recomputed = computeActionHash({
      action_type: req.action_type,
      target: req.target ?? "",
      fixture_digest: fx?.digest ?? "",
      policy_version: del?.policy_version ?? req.policy_version,
      delegation_id: req.delegation_id,
      request_id: req.id,
      expires_at: (del?.expires_at ?? req.expires_at).toISOString(),
    });
    check("action_hash 재계산 일치", recomputed === req.action_hash, `기대=${recomputed} 저장=${req.action_hash}`);
  } else {
    check("action_hash 재계산 (위임/정책버전 있음)", false, "delegation_id 또는 policy_version NULL");
  }

  // 위임 만료 == 요청 만료 바인딩 (결정 D-9)
  if (req.delegation_id !== null && req.expires_at !== null) {
    const delRes2 = await pool.query(`SELECT expires_at FROM delegations WHERE id = $1`, [req.delegation_id]);
    const delExp = delRes2.rows[0]?.expires_at;
    check(
      "요청 만료 == 위임 만료 (D-9)",
      delExp !== undefined && delExp.toISOString() === req.expires_at.toISOString(),
      `위임=${delExp?.toISOString()} 요청=${req.expires_at.toISOString()}`
    );
  }

  // 3. 감사 체인
  const auditRes = await pool.query(
    `SELECT id, event_id, event_type, actor, occurred_at, digest, prev_digest, details
     FROM audit_events WHERE request_id = $1 ORDER BY id`,
    [req.id]
  );
  const events = auditRes.rows;
  console.log(`[audit] 이벤트 ${events.length}건`);
  let prevDigest = null;
  let chainOk = true;
  let digestOk = true;
  for (const ev of events) {
    if ((ev.prev_digest ?? null) !== prevDigest) {
      chainOk = false;
      console.log(`  체인 단절: event #${ev.id} (${ev.event_type})`);
    }
    if (ev.details !== null) {
      const recomputed = digestOf({
        event_id: ev.event_id,
        request_id: req.id,
        event_type: ev.event_type,
        actor: ev.actor,
        occurred_at: ev.occurred_at.toISOString(),
        payload: JSON.parse(ev.details),
      });
      if (recomputed !== ev.digest) {
        digestOk = false;
        console.log(`  digest 불일치: event #${ev.id} (${ev.event_type})`);
      }
    }
    console.log(`  #${ev.id} ${ev.event_type} actor=${ev.actor} at=${ev.occurred_at.toISOString()}`);
    prevDigest = ev.digest;
  }
  check("audit prev_digest 체인 연결", chainOk);
  check("audit digest 재계산 일치 (details 기준)", digestOk);
  check("감사 이벤트 최소 1건", events.length >= 1, "요청 상태 변화 기록 부재");

  // 4. 멱등 해시 형식
  check("input_hash 존재(64hex)", typeof req.input_hash === "string" && /^[0-9a-f]{64}$/.test(req.input_hash));
} finally {
  await pool.end();
}

console.log(`\n결과: ${failures === 0 ? "VERIFY_OK" : `VERIFY_FAIL (${failures})`}`);
process.exit(failures === 0 ? 0 : 1);