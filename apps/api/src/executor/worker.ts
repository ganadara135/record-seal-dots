/**
 * Executor worker (RS-D3 S3, 계획서 §4.4).
 *
 * api 프로세스 내 주기 루프 (기본 1s tick — 결정 D-4). 매 tick 순차 수행:
 * 1. 철회/만료 sweep — WAITING_ACK/REVIEW_WINDOW/READY + 위임철회→REVOKED,
 *    위임/요청 만료→EXPIRED (진행 중 전이 — D3 범위)
 * 2. ACK 펌프 — WAITING_ACK + receipt 없음 → witness 전송 → 서명 검증된
 *    receipt면 REVIEW_WINDOW(review_until = min(now+window, 요청 만료))
 * 3. 검토만료 — REVIEW_WINDOW + review_until ≤ now → READY
 * 4. 선점+전송 — L2/L3 READY → claim(원자적) → transport.send 1회 →
 *    EXECUTED/FAILED/DELIVERY_UNKNOWN 기록 (자동 재시도 없음)
 * 5. stuck 회수 — SENDING + claimed_at < now-grace → DELIVERY_UNKNOWN
 *    (error_category=worker_crash)
 *
 * 안전 원칙:
 * - 각 단계는 try/catch — tick 하나가 죽어도 다음 tick 복구 (무한루프 방지).
 * - 전 tick 중복 실행 방지 (running 플래그).
 * - 조건부 UPDATE(상태 가드) + 잠금 순서(delegation→request)로 경합 처리
 *   (ADR-003 불변식 7) — 여러 worker가 떠도 선점은 UNIQUE로 배타.
 * - 감사 actor는 "worker". owner 행위(veto) actor는 routes/owner가 기록.
 */

import type { Pool, PoolClient } from "pg";
import type { WitnessReceipt } from "@rs-dots/core";
import { computeReviewUntil } from "@rs-dots/core";
import type { Logger } from "../log.js";
import { appendAudit } from "../db/repositories.js";
import { WitnessClient, type PreRecordPayload } from "./witness-client.js";
import { claimRequest, failForConfig, type ClaimedDelivery } from "./claim.js";
import { createTransport, type SendOutcome, type Transport } from "./transport.js";

const ACTOR_WORKER = "worker";
/** ACK 펌프 실패 로그 스로틀 — 매 tick warn 도배 방지 (첫 실패 + 30 tick마다). */
const ACK_FAIL_LOG_EVERY = 30;

export interface WorkerConfig {
  witnessUrl: string;
  witnessSecret: string;
  reviewWindowSeconds: number;
  workerIntervalMs: number;
  sendingGraceMs: number;
  smtpTransportMode: "TEST_DOUBLE" | "GMAIL_SMTP";
  testDoubleMode: "accept" | "reject" | "ambiguous" | "crash";
  /** GMAIL_SMTP 게이트 (RS-T18) — false 기본이면 발송권 소모 없이 FAILED. */
  smtpEnabled?: boolean;
  gmail?: { host: string; port: number; user: string; pass: string };
}

export interface WorkerDeps {
  pool: Pool;
  config: WorkerConfig;
  logger: Logger;
}

export interface WorkerHandle {
  stop(): void;
  /** 테스트용 — 1회 tick 수행 (stop과 독립). */
  tickOnce(): Promise<void>;
}

interface RequestSnapshot {
  id: string;
  delegation_id: string;
  action_type: string;
  target: string | null;
  fixture_id: string | null;
  action_hash: string;
  policy_version: string | null;
  level: string | null;
  status: string;
  review_until: Date | null;
  expires_at: Date | null;
}

export function startWorker(deps: WorkerDeps): WorkerHandle {
  const { pool, config, logger } = deps;
  const workerLogger = logger.child({ component: "worker" });
  const witness = new WitnessClient({
    url: config.witnessUrl,
    secret: config.witnessSecret,
  });
  const transportOrError = createTransport({
    mode: config.smtpTransportMode,
    testDoubleMode: config.testDoubleMode,
    smtpEnabled: config.smtpEnabled,
    gmail: config.gmail,
  });
  const transport: Transport | null =
    "configError" in transportOrError ? null : transportOrError;
  if (transport === null) {
    workerLogger.error("worker transport config error — send phase disabled", {
      error: (transportOrError as { configError: string }).configError,
    });
  }

  let running = false;
  let ackFailCount = 0;

  async function tickOnce(): Promise<void> {
    if (running) {
      return; // 이전 tick 완료 대기 (중복 실행 방지)
    }
    running = true;
    try {
      await phaseSweep();
      await phaseAckPump();
      await phaseReviewExpiry();
      await phaseExecute();
      await phaseReapStuck();
    } catch (err) {
      workerLogger.error("worker tick failed", {
        error: err instanceof Error ? err.name : "Error",
      });
    } finally {
      running = false;
    }
  }

  /* ---------- 1. 철회/만료 sweep ---------- */

  async function phaseSweep(): Promise<void> {
    const now = new Date();
    // 철회 우선 (중복 위반 시 REVOKED가 사유가 된다)
    const revoked = await pool.query<{ id: string }>(
      `SELECT r.id FROM requests r
       JOIN delegations d ON d.id = r.delegation_id
       WHERE r.status IN ('WAITING_ACK', 'REVIEW_WINDOW', 'READY')
         AND d.revoked_at IS NOT NULL`
    );
    for (const row of revoked.rows) {
      await transitionWithAudit(row.id, "REVOKED", "revoked", {
        triggered_by: "delegation_revoked",
      });
    }
    const expired = await pool.query<{ id: string }>(
      `SELECT r.id FROM requests r
       JOIN delegations d ON d.id = r.delegation_id
       WHERE r.status IN ('WAITING_ACK', 'REVIEW_WINDOW', 'READY')
         AND (d.expires_at <= $1 OR (r.expires_at IS NOT NULL AND r.expires_at <= $1))`,
      [now]
    );
    for (const row of expired.rows) {
      await transitionWithAudit(row.id, "EXPIRED", "expired", {
        triggered_by: "delegation_or_request_expired",
      });
    }
  }

  /* ---------- 2. ACK 펌프 ---------- */

  async function phaseAckPump(): Promise<void> {
    if (!witness.available) {
      return; // 시크릿 미설정 — RS-T09 경로: WAITING_ACK 유지 → 만료 EXPIRED
    }
    const candidates = await pool.query<RequestSnapshot>(
      `SELECT r.id, r.delegation_id, r.action_type, r.target, r.fixture_id,
       r.action_hash, r.policy_version, r.level, r.status, r.review_until, r.expires_at
       FROM requests r
       LEFT JOIN receipts rc ON rc.request_id = r.id
       WHERE r.status = 'WAITING_ACK' AND rc.request_id IS NULL
       ORDER BY r.created_at
       LIMIT 20`
    );
    for (const req of candidates.rows) {
      const preRecord = await buildPreRecord(req);
      if (preRecord === null) {
        continue; // 위임/fixture 조인 실패 — 다음 tick 재시도 (스냅샷 불변)
      }
      const receipt = await witness.sendPreRecord(preRecord);
      if (receipt === null) {
        ackFailCount += 1;
        if (ackFailCount === 1 || ackFailCount % ACK_FAIL_LOG_EVERY === 0) {
          workerLogger.warn("witness ACK failed — request stays WAITING_ACK", {
            request: req.id.slice(0, 8),
            consecutive_failures: ackFailCount,
          });
        }
        continue;
      }
      ackFailCount = 0;
      await applyReceipt(req, receipt);
    }
  }

  async function buildPreRecord(
    req: RequestSnapshot
  ): Promise<PreRecordPayload | null> {
    const del = await pool.query<{ policy_version: string }>(
      `SELECT policy_version FROM delegations WHERE id = $1`,
      [req.delegation_id]
    );
    if (del.rows[0] === undefined) {
      return null;
    }
    let fixtureDigest = "";
    if (req.fixture_id !== null) {
      const fx = await pool.query<{ digest: string }>(
        `SELECT digest FROM fixtures WHERE id = $1`,
        [req.fixture_id]
      );
      if (fx.rows[0] === undefined) {
        return null;
      }
      fixtureDigest = fx.rows[0].digest;
    }
    return {
      request_id: req.id,
      action_type: req.action_type,
      target: req.target ?? "",
      fixture_id: req.fixture_id,
      fixture_digest: fixtureDigest,
      action_hash: req.action_hash,
      policy_version: del.rows[0].policy_version,
      delegation_id: req.delegation_id,
    };
  }

  async function applyReceipt(req: RequestSnapshot, receipt: WitnessReceipt): Promise<void> {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      // receipt 등록 (PK — 중복은 skip)
      const ins = await client.query(
        `INSERT INTO receipts (request_id, witness_id, action_hash, signed_at, signature)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (request_id) DO NOTHING`,
        [
          req.id,
          receipt.witness_id,
          receipt.action_hash,
          receipt.signed_at,
          receipt.signature,
        ]
      );
      if ((ins.rowCount ?? 0) === 0) {
        await client.query("ROLLBACK");
        return; // 이미 등록됨 (경합) — 상태 전이는 다음 tick sweep이 수렴
      }
      // WAITING_ACK → REVIEW_WINDOW (조건부) + review_until 설정
      const reviewUntil = computeReviewUntil(
        new Date(),
        deps.config.reviewWindowSeconds,
        req.expires_at
      );
      const upd = await client.query(
        `UPDATE requests
         SET status = 'REVIEW_WINDOW', review_until = $2
         WHERE id = $1 AND status = 'WAITING_ACK'`,
        [req.id, reviewUntil]
      );
      if ((upd.rowCount ?? 0) === 0) {
        await client.query("ROLLBACK");
        return; // 상태 변화 경합 — receipt만 남고 sweep이 수렴시킴
      }
      await appendAudit(client, {
        requestId: req.id,
        eventType: "ack_received",
        actor: ACTOR_WORKER,
        payload: { witness_id: receipt.witness_id },
      });
      await client.query("COMMIT");
      workerLogger.info("L3 ACK received — review window opened", {
        request: req.id.slice(0, 8),
        review_until: reviewUntil.toISOString(),
      });
    } catch (err) {
      try {
        await client.query("ROLLBACK");
      } catch {
        /* ignore */
      }
      workerLogger.error("applyReceipt failed", {
        error: err instanceof Error ? err.name : "Error",
      });
    } finally {
      client.release();
    }
  }

  /* ---------- 3. 검토만료 ---------- */

  async function phaseReviewExpiry(): Promise<void> {
    const now = new Date();
    const due = await pool.query<{ id: string }>(
      `SELECT id FROM requests
       WHERE status = 'REVIEW_WINDOW' AND review_until IS NOT NULL AND review_until <= $1`,
      [now]
    );
    for (const row of due.rows) {
      await transitionWithAudit(row.id, "READY", "review_passed", {});
    }
  }

  /* ---------- 4. 선점+전송 ---------- */

  async function phaseExecute(): Promise<void> {
    const candidates = await pool.query<{ id: string }>(
      `SELECT id FROM requests
       WHERE status = 'READY' AND level IN ('L2', 'L3')
         AND action_type = 'send_test_email'
       ORDER BY created_at
       LIMIT 10`
    );
    for (const row of candidates.rows) {
      // 구성 가드 (RS-T18): transport 없으면 발송권 소모 없이 FAILED
      if (transport === null) {
        await failForConfig(pool, row.id, "transport_config_error");
        continue;
      }
      const claim = await claimRequest(pool, row.id, deps.config.smtpTransportMode);
      if (claim.kind === "skipped") {
        continue; // 경합/비대상 — 다음 tick 또는 수렴
      }
      if (claim.kind === "failed") {
        workerLogger.error("claim failed — snapshot mismatch", {
          request: row.id.slice(0, 8),
        });
        continue;
      }
      await recordSendOutcome(row.id, claim.delivery, transport);
    }
  }

  async function recordSendOutcome(
    requestId: string,
    delivery: ClaimedDelivery,
    tx: Transport
  ): Promise<void> {
    const client = await pool.connect();
    try {
      // 전송 1회 (PLAN §5.2 — 자동 재시도 없음). 전송 중 트랜잭션 미보유:
      // attempted_at/결과는 전송 반환 후 기록 트랜잭션에서 반영한다.
      const outcome: SendOutcome = await tx.send({
        requestId,
        target: delivery.target,
        fixtureContent: delivery.fixtureContent,
        messageIdUuid: delivery.messageIdUuid,
      });
      if (outcome.kind === "crashed") {
        // 결함 주입(crash): 결과 미기록 — 행은 SENDING 유지, reaper가 회수
        workerLogger.error("test-double crash injected — row stays SENDING", {
          request: requestId.slice(0, 8),
        });
        return;
      }
      try {
        if (outcome.kind === "accepted") {
          await client.query(
            `UPDATE smtp_deliveries
             SET attempted_at = now(), accepted_at = now(),
                 result = 'accepted', smtp_response_code = $2
             WHERE request_id = $1`,
            [requestId, outcome.responseCode]
          );
          await conditionalTransition(client, requestId, "SENDING", "EXECUTED");
          await appendAudit(client, {
            requestId,
            eventType: "send_accepted",
            actor: ACTOR_WORKER,
            payload: { message_id: outcome.messageId, transport: tx.mode },
          });
        } else if (outcome.kind === "rejected") {
          await client.query(
            `UPDATE smtp_deliveries
             SET attempted_at = now(), result = 'rejected',
                 smtp_response_code = $2, error_category = $3
             WHERE request_id = $1`,
            [requestId, outcome.responseCode, outcome.errorCategory]
          );
          await conditionalTransition(client, requestId, "SENDING", "FAILED");
          await appendAudit(client, {
            requestId,
            eventType: "send_rejected",
            actor: ACTOR_WORKER,
            payload: { response_code: outcome.responseCode },
          });
        } else {
          // unknown — 접수 여부 불명: DELIVERY_UNKNOWN, 재시도 없음
          await client.query(
            `UPDATE smtp_deliveries
             SET attempted_at = now(), result = 'unknown', error_category = $2
             WHERE request_id = $1`,
            [requestId, outcome.errorCategory]
          );
          await conditionalTransition(client, requestId, "SENDING", "DELIVERY_UNKNOWN");
          await appendAudit(client, {
            requestId,
            eventType: "send_unknown",
            actor: ACTOR_WORKER,
            payload: { reason: outcome.errorCategory },
          });
        }
      } catch (err) {
        // 결과 저장 실패 → DELIVERY_UNKNOWN으로 정리 (자동 재시도 없음)
        try {
          await client.query(
            `UPDATE smtp_deliveries SET result = 'unknown', error_category = 'result_save_failed' WHERE request_id = $1`,
            [requestId]
          );
          await conditionalTransition(client, requestId, "SENDING", "DELIVERY_UNKNOWN");
        } catch {
          /* 재시도 없음 — reaper가 최종 수렴 */
        }
        workerLogger.error("send outcome recording failed", {
          request: requestId.slice(0, 8),
          error: err instanceof Error ? err.name : "Error",
        });
      }
      await client.query("COMMIT");
    } catch (err) {
      try {
        await client.query("ROLLBACK");
      } catch {
        /* ignore */
      }
      // crashed 모드 또는 저장 실패 — 행은 SENDING에 머물 수 있다 → reaper가 회수
      workerLogger.error("recordSendOutcome failed — reaper will converge", {
        request: requestId.slice(0, 8),
        error: err instanceof Error ? err.name : "Error",
      });
    } finally {
      client.release();
    }
  }

  /* ---------- 5. stuck SENDING 회수 ---------- */

  async function phaseReapStuck(): Promise<void> {
    const cutoff = new Date(Date.now() - deps.config.sendingGraceMs);
    const stuck = await pool.query<{ id: string }>(
      `SELECT r.id FROM requests r
       JOIN smtp_deliveries d ON d.request_id = r.id
       WHERE r.status = 'SENDING' AND d.claimed_at < $1`,
      [cutoff]
    );
    for (const row of stuck.rows) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await client.query(
          `UPDATE smtp_deliveries
           SET result = 'unknown', error_category = 'worker_crash'
           WHERE request_id = $1 AND result IS NULL`,
          [row.id]
        );
        await conditionalTransition(client, row.id, "SENDING", "DELIVERY_UNKNOWN");
        await appendAudit(client, {
          requestId: row.id,
          eventType: "send_unknown",
          actor: ACTOR_WORKER,
          payload: { reason: "worker_crash" },
        });
        await client.query("COMMIT");
        workerLogger.warn("stuck SENDING reaped as DELIVERY_UNKNOWN", {
          request: row.id.slice(0, 8),
        });
      } catch (err) {
        try {
          await client.query("ROLLBACK");
        } catch {
          /* ignore */
        }
        workerLogger.error("reap failed", {
          error: err instanceof Error ? err.name : "Error",
        });
      } finally {
        client.release();
      }
    }
  }

  /* ---------- 공통 헬퍼 ---------- */

  /**
   * 조건부 전이 + 감사 (sweep 계열 — WAITING_ACK/REVIEW_WINDOW/READY 중
   * 현재 상태와 무관하게 목표 상태로 수렴). 조건부 UPDATE로 경합 흡수:
   * 0행이면 다른 경로가 이미 전이한 것 — 조용히 반환.
   */
  async function transitionWithAudit(
    requestId: string,
    to: "REVOKED" | "EXPIRED" | "READY",
    eventType: string,
    payload: Record<string, string>
  ): Promise<void> {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const upd = await client.query(
        `UPDATE requests SET status = $2
         WHERE id = $1 AND status IN ('WAITING_ACK', 'REVIEW_WINDOW', 'READY')`,
        [requestId, to]
      );
      if ((upd.rowCount ?? 0) === 0) {
        await client.query("ROLLBACK");
        return; // 경합 — 다른 경로가 수렴시킴
      }
      await appendAudit(client, {
        requestId,
        eventType,
        actor: ACTOR_WORKER,
        payload,
      });
      await client.query("COMMIT");
    } catch (err) {
      try {
        await client.query("ROLLBACK");
      } catch {
        /* ignore */
      }
      workerLogger.error("sweep transition failed", {
        request: requestId.slice(0, 8),
        error: err instanceof Error ? err.name : "Error",
      });
    } finally {
      client.release();
    }
  }

  async function conditionalTransition(
    client: PoolClient,
    requestId: string,
    from: string,
    to: string
  ): Promise<void> {
    const res = await client.query(
      `UPDATE requests SET status = $3 WHERE id = $1 AND status = $2`,
      [requestId, from, to]
    );
    if ((res.rowCount ?? 0) === 0) {
      throw new Error(`conditional transition lost: ${from} → ${to}`);
    }
  }

  const timer = setInterval(() => {
    void tickOnce();
  }, Math.max(200, deps.config.workerIntervalMs));
  timer.unref();

  workerLogger.info("worker started", {
    interval_ms: Math.max(200, deps.config.workerIntervalMs),
    transport: transport === null ? "disabled" : transport.mode,
    witness: witness.available ? "enabled" : "disabled(no secret)",
  });

  return {
    stop() {
      clearInterval(timer);
    },
    tickOnce,
  };
}