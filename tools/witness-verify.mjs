#!/usr/bin/env node
/**
 * Witness 독립 증거 대조 CLI (RS-D3 S2, RS-T15 — 읽기 전용).
 *
 * 검증 항목 (PLAN §11.1 RS-T15 "저장된 request snapshot 변경/누락 탐지,
 * receipt 서명 검증"):
 * 1. receipt 서명 검증 — Ed25519, 공개키는 Witness /public-key에서 조회
 *    (core verifyReceiptSignature — api와 동일 스키마, PLAN §5.1)
 * 2. action_hash 3자 대조 — api requests 행 vs Witness 보관 기록 vs receipt
 * 3. 스냅샷 필드 대조 — witness 기록의 target/fixture/정책버전/위임 vs api 행
 * 4. witness_id 대조 — receipt vs /public-key 응답
 *
 * 실행 (api 컨테이너 안 — DATABASE_URL/WITNESS env 상속):
 *   docker compose -p rs-dots-poc exec -T api node /app/tools/witness-verify.mjs <request_id>
 *   docker compose -p rs-dots-poc exec -T -e REQUEST_ID=<uuid> api node /app/tools/witness-verify.mjs
 *
 * 한계(PLAN §5.2): 이 대조는 "api·Witness 간 불일치 탐지"다. Witness 보관소
 * 자체의 운영자 재작성은 탐하지 못한다(독립 장치 오프라인 대조는 D5 이후).
 */

import { Pool } from "pg";
import { verifyReceiptSignature, WITNESS_ACK_DOMAIN } from "@rs-dots/core";

const databaseUrl = process.env.DATABASE_URL;
const witnessUrl = process.env.WITNESS_INTERNAL_URL ?? "http://witness:8090";
const witnessSecret = process.env.WITNESS_INTERNAL_SECRET ?? "";

if (databaseUrl === undefined || databaseUrl === "") {
  console.error("DATABASE_URL 이 필요합니다 (컨테이너 exec로 실행하세요).");
  process.exit(2);
}
if (witnessSecret === "") {
  console.error("WITNESS_INTERNAL_SECRET 이 필요합니다 (.env 확인 — 계획서 §4.9).");
  process.exit(2);
}

const requestId = process.argv[2] ?? process.env.REQUEST_ID;
if (typeof requestId !== "string" || requestId === "") {
  console.error("사용법: node witness-verify.mjs <request_id>");
  process.exit(2);
}

let failures = 0;
function check(name, ok, detail) {
  if (ok) {
    console.log(`  PASS  ${name}`);
  } else {
    failures += 1;
    console.log(`  FAIL  ${name}${detail === undefined ? "" : ` — ${detail}`}`);
  }
}

const pool = new Pool({ connectionString: databaseUrl });
const authHeaders = {
  authorization: `Bearer ${witnessSecret}`,
  "content-type": "application/json",
};

try {
  // 1. api 측 행 조회
  const reqRes = await pool.query(
    `SELECT id, action_type, target, fixture_id, action_hash, policy_version,
       delegation_id, status
     FROM requests WHERE id = $1`,
    [requestId]
  );
  const request = reqRes.rows[0];
  if (request === undefined) {
    console.error(`requests 행 없음: ${requestId}`);
    process.exit(1);
  }
  const receiptRes = await pool.query(
    `SELECT witness_id, action_hash, signed_at, signature
     FROM receipts WHERE request_id = $1`,
    [requestId]
  );
  const receipt = receiptRes.rows[0];
  console.log(`[request] ${request.id} status=${request.status}`);
  if (receipt === undefined) {
    check("receipt 존재", false, "receipts 행 없음 — ACK 전이거나 ACK 검증 실패(RS-T09 경로)");
    console.log(`\n결과: ${failures === 0 ? "VERIFY_OK" : `VERIFY_FAIL (${failures})`}`);
    process.exit(failures === 0 ? 0 : 1);
  }
  check("receipt 존재", true);
  console.log(`  witness_id=${receipt.witness_id} signed_at=${receipt.signed_at.toISOString()}`);

  // 2. Witness 공개키 + 보관 기록 조회
  const pkRes = await fetch(`${witnessUrl}/public-key`);
  if (!pkRes.ok) {
    console.error(`witness /public-key 조회 실패: ${pkRes.status}`);
    process.exit(1);
  }
  const pk = await pkRes.json();
  check("공개키 조회 (ed25519)", pk.algorithm === "ed25519" && typeof pk.public_key === "string");
  check(
    "witness_id 대조 (receipt vs witness)",
    pk.witness_id === receipt.witness_id,
    `public-key=${pk.witness_id} receipt=${receipt.witness_id}`
  );

  const recRes = await fetch(`${witnessUrl}/records/${encodeURIComponent(requestId)}`, {
    headers: authHeaders,
  });
  if (!recRes.ok) {
    check("Witness 보관 기록 조회", false, `HTTP ${recRes.status} — 누락 탐지 대상(RS-T15)`);
    console.log(`\n결과: ${failures === 0 ? "VERIFY_OK" : `VERIFY_FAIL (${failures})`}`);
    process.exit(failures === 0 ? 0 : 1);
  }
  const witnessRecord = await recRes.json();
  check("Witness 보관 기록 존재", true);

  // 3. 서명 검증 (receipt 원본 형태 — signed_at은 DB TIMESTAMPTZ → ISO 문자열)
  const receiptForVerify = {
    witness_id: receipt.witness_id,
    request_id: requestId,
    action_hash: receipt.action_hash,
    signed_at: receipt.signed_at.toISOString(),
    signature: receipt.signature,
  };
  check(
    "receipt 서명 검증 (Ed25519)",
    verifyReceiptSignature(pk.public_key, receiptForVerify)
  );
  // 도메인 상수 대조 (서명 대상에 포함 — 상수 변경이면 전 행 검증 실패가 정상이 않음)
  check("서명 도메인 상수", WITNESS_ACK_DOMAIN === "rs-witness-ack-v1", WITNESS_ACK_DOMAIN);

  // 4. action_hash 3자 대조 + 스냅샷 필드 대조
  check(
    "action_hash 3자 대조 (api vs witness vs receipt)",
    request.action_hash === receipt.action_hash &&
      witnessRecord.action_hash === receipt.action_hash,
    `api=${request.action_hash.slice(0, 12)}… witness=${witnessRecord.action_hash.slice(0, 12)}… receipt=${receipt.action_hash.slice(0, 12)}…`
  );
  check(
    "스냅샷 필드 대조 (target/fixture/policy/위임)",
    witnessRecord.target === request.target &&
      (witnessRecord.fixture_id ?? null) === (request.fixture_id ?? null) &&
      witnessRecord.policy_version === request.policy_version &&
      witnessRecord.delegation_id === request.delegation_id
  );
} finally {
  await pool.end();
}

console.log(`\n결과: ${failures === 0 ? "VERIFY_OK" : `VERIFY_FAIL (${failures})`}`);
process.exit(failures === 0 ? 0 : 1);