/**
 * Witness 서비스 엔트리포인트 (RS-D3 S2, 계획서 §4.2).
 *
 * 역할: api가 전송하는 사전기록(요청 스냅샷)을 **독립 보관소**에 기록하고
 * Ed25519 서명 receipt를 반환한다. 실행 판단은 일절 하지 않는다(결정론적
 * 기록+서명만 — PLAN §4.3 step 4).
 *
 * 엔드포인트 (내부 네트워크 전용 — 터널/호스트 미노출, PLAN §12):
 * - GET  /healthz              공개(컨테이너 헬스체크) — 상태만
 * - GET  /public-key           공개 — {witness_id, algorithm, public_key(pem)}
 * - POST /ack                  시크릿 필요 — 사전기록 기록 + receipt 반환
 * - GET  /records/:request_id  시크릿 필요 — 보관 원본 (RS-T15 대조)
 *
 * 내부 인증: 공유 bearer 시크릿(WITNESS_INTERNAL_SECRET, .env 전용).
 * 시크릿 미설정/빈 값이면 기동을 거부한다(fail-fast — 계획서 §4.9).
 * 비밀은 어떤 로그에도 남기지 않는다(ADR-003 불변식 10).
 */

import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { receiptCanonical, type WitnessReceipt } from "@rs-dots/core";
import { loadOrCreateKeys, signCanonical, type WitnessKeys } from "./keys.js";
import { RecordStore, type PreRecord, type StoredEntry } from "./records.js";

const PORT = Number(process.env.WITNESS_PORT ?? "8090");
const DATA_DIR = process.env.WITNESS_DATA_DIR ?? "/witness-data";
const SECRET = process.env.WITNESS_INTERNAL_SECRET ?? "";
const BODY_LIMIT_BYTES = 64 * 1024;
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[4][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const HEX64_RE = /^[0-9a-f]{64}$/;

if (SECRET === "") {
  // 계획서 §4.9 — 시크릿 없이 기동하면 내부 인증이 무의미해진다.
  console.error(
    "WITNESS_INTERNAL_SECRET not set — refusing to start. Add it to .env (RS-D3 plan §4.9)."
  );
  process.exit(1);
}

const keys: WitnessKeys = loadOrCreateKeys(DATA_DIR);
const store = new RecordStore(DATA_DIR);

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(payload),
  });
  res.end(payload);
}

function readBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > BODY_LIMIT_BYTES) {
        reject(new Error("body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      try {
        const text = Buffer.concat(chunks).toString("utf8");
        resolve(text === "" ? {} : JSON.parse(text));
      } catch {
        reject(new Error("invalid json"));
      }
    });
    req.on("error", reject);
  });
}

function authorized(req: IncomingMessage): boolean {
  const header = req.headers.authorization;
  return typeof header === "string" && header === `Bearer ${SECRET}`;
}

/** 사전기록 본문 검증 — 모든 필드 필수, 형식 강제 (400 invalid_record). */
function validatePreRecord(body: unknown): PreRecord | null {
  if (typeof body !== "object" || body === null) {
    return null;
  }
  const b = body as Record<string, unknown>;
  const str = (v: unknown): v is string => typeof v === "string" && v !== "";
  if (!str(b.request_id) || !UUID_RE.test(b.request_id)) return null;
  if (!str(b.action_type)) return null;
  if (!str(b.target)) return null;
  if (!(b.fixture_id === null || str(b.fixture_id))) return null;
  if (!str(b.fixture_digest) || !HEX64_RE.test(b.fixture_digest)) return null;
  if (!str(b.action_hash) || !HEX64_RE.test(b.action_hash)) return null;
  if (!str(b.policy_version)) return null;
  if (!str(b.delegation_id) || !UUID_RE.test(b.delegation_id)) return null;
  return {
    request_id: b.request_id,
    action_type: b.action_type,
    target: b.target,
    fixture_id: (b.fixture_id as string | null) ?? null,
    fixture_digest: b.fixture_digest,
    action_hash: b.action_hash,
    policy_version: b.policy_version,
    delegation_id: b.delegation_id,
  };
}

const server = createServer(async (req, res) => {
  const url = (req.url ?? "").split("?")[0] ?? "";
  try {
    // 공개: 헬스체크 (상태만 — 내부 연결/데이터 미노출)
    if (req.method === "GET" && url === "/healthz") {
      sendJson(res, 200, {
        status: "ok",
        service: "record-seal-witness",
        uptime_s: Math.round(process.uptime()),
      });
      return;
    }
    // 공개: 검증용 공개키 (개인 키는 볼륨 밖으로 나가지 않는다 — PLAN §12)
    if (req.method === "GET" && url === "/public-key") {
      sendJson(res, 200, {
        witness_id: keys.witnessId,
        algorithm: "ed25519",
        public_key: keys.publicKeyPem,
      });
      return;
    }
    // 이하 시크릿 필요
    if (!authorized(req)) {
      sendJson(res, 401, { error: "unauthorized", message: "Internal secret이 필요합니다." });
      return;
    }

    if (req.method === "POST" && url === "/ack") {
      let body: unknown;
      try {
        body = await readBody(req);
      } catch {
        sendJson(res, 400, { error: "invalid_request", message: "본문을 읽을 수 없습니다." });
        return;
      }
      const record = validatePreRecord(body);
      if (record === null) {
        sendJson(res, 400, { error: "invalid_record", message: "사전기록 형식이 올바르지 않습니다." });
        return;
      }
      // 멱등/불변: 기존 기록과 action_hash 대조 (다르면 conflict — PLAN §4.4)
      const existing = store.get(record.request_id);
      if (existing !== null && existing.record.action_hash !== record.action_hash) {
        sendJson(res, 409, {
          error: "record_conflict",
          message: "동일 request_id로 다른 스냅샷이 이미 기록되어 있습니다.",
        });
        return;
      }
      const signedAt = existing?.signed_at ?? new Date().toISOString();
      const { created } = store.appendIfAbsent({ record, signed_at: signedAt });
      // receipt — Ed25519 결정론적 서명: 멱등 재요청이면 동일 바이트 재반환
      const receiptBody: Omit<WitnessReceipt, "signature"> = {
        witness_id: keys.witnessId,
        request_id: record.request_id,
        action_hash: record.action_hash,
        signed_at: signedAt,
      };
      const receipt: WitnessReceipt = {
        ...receiptBody,
        signature: signCanonical(keys, receiptCanonical(receiptBody)),
      };
      sendJson(res, created ? 201 : 200, { receipt });
      return;
    }

    const recordMatch = url.match(/^\/records\/([^/]+)$/);
    if (req.method === "GET" && recordMatch !== null) {
      const requestId = decodeURIComponent(recordMatch[1] as string);
      const entry = store.get(requestId);
      if (entry === null) {
        sendJson(res, 404, { error: "not_found" });
        return;
      }
      sendJson(res, 200, entry.record);
      return;
    }

    sendJson(res, 404, { error: "not_found" });
  } catch (err) {
    // 에러는 name+축약 message만 (ADR-003 불변식 10) — 본문/비밀 미포함
    const name = err instanceof Error ? err.name : "Error";
    console.error(JSON.stringify({ level: "error", msg: "witness request error", error: name }));
    if (!res.headersSent) {
      sendJson(res, 500, { error: "internal_error" });
    }
  }
});

server.listen(PORT, () => {
  console.log(
    JSON.stringify({
      level: "info",
      msg: "witness started",
      service: "record-seal-witness",
      port: PORT,
      data_dir: DATA_DIR,
      witness_id: keys.witnessId,
      algorithm: "ed25519",
    })
  );
});