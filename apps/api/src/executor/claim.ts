/**
 * 단일 발송권 선점 트랜잭션 (RS-D3 S3).
 *
 * ADR-003 불변식 7 / PLAN §5.2:
 * - 잠금 순서: delegation 행 → request 행 (FK 없는 read는 선조회로 허용 —
 *   delegation_id는 INSERT 후 불변이므로 read-then-lock 안전).
 * - smtp_deliveries.request_id PRIMARY KEY(UNIQUE) + READY→SENDING 조건부
 *   UPDATE로 발송권을 한 트랜잭션에서 확정.
 * - 선점 시 재검증: 위임 활성(미철회·미만료·정책버전), L3 검토시간 경과,
 *   수신처 일치, 스냅샷 digest(action_hash) 재계산 일치 — 위조/변조 행은
 *   READY→FAILED(종단)로 honest 처리.
 * - 자동 재시도 없음: UNIQUE 충돌은 skip(선행 worker 존재), 전이 유실은 skip.
 */

import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import {
  buildMessageId,
  computeActionHash,
  POLICY_VERSION,
} from "@rs-dots/core";
import {
  appendAudit,
  isUniqueViolation,
  transitionRequest,
} from "../db/repositories.js";

export type SkipReason =
  | "not_found"
  | "not_ready"
  | "not_sendable"
  | "delegation_missing"
  | "delegation_inactive"
  | "review_not_passed"
  | "recipient_mismatch"
  | "fixture_missing"
  | "unique_conflict"
  | "transition_lost";

export type ClaimResult =
  | { kind: "claimed"; delivery: ClaimedDelivery }
  | { kind: "skipped"; reason: SkipReason }
  | { kind: "failed"; reason: "action_hash_mismatch" };

export interface ClaimedDelivery {
  requestId: string;
  target: string;
  /** fixture seeded_content 원문 (메시지 본문 — RS-T20). */
  fixtureContent: string;
  messageId: string;
  /** Message-ID 원시 UUID — transport가 동일 ID로 메시지 생성 (buildMessageId 결정론). */
  messageIdUuid: string;
  actionType: string;
  level: string;
}

interface RequestPreRow {
  id: string;
  delegation_id: string | null;
  status: string;
  level: string | null;
  action_type: string;
  target: string | null;
  fixture_id: string | null;
  action_hash: string;
}

const ACTOR_WORKER = "worker";

/**
 * 선점 시도 — 성공 시 claimed(전송 1회 호출 책임은 worker), 그 외 skip/failed.
 * transportMode는 smtp_deliveries.transport_mode 기록용 (실제 전송은
 * worker가 transport.send로 수행 — 이 함수는 DB만 건드린다).
 */
export async function claimRequest(
  pool: Pool,
  requestId: string,
  transportMode: "TEST_DOUBLE" | "GMAIL_SMTP"
): Promise<ClaimResult> {
  const client = await pool.connect();
  try {
    // 0. 선조회 (무잠금) — status/delegation_id/action_hash 확인
    const pre = await client.query<RequestPreRow>(
      `SELECT id, delegation_id, status, level, action_type, target, fixture_id,
       action_hash
       FROM requests WHERE id = $1`,
      [requestId]
    );
    const preRow = pre.rows[0];
    if (preRow === undefined) {
      return { kind: "skipped", reason: "not_found" };
    }
    if (preRow.status !== "READY") {
      return { kind: "skipped", reason: "not_ready" };
    }
    if (
      (preRow.level !== "L2" && preRow.level !== "L3") ||
      preRow.action_type !== "send_test_email" ||
      preRow.delegation_id === null
    ) {
      return { kind: "skipped", reason: "not_sendable" };
    }

    // 1. delegation 행 선잠금 (불변식 7 — delegation → request 순서)
    const delRes = await client.query<{
      id: string;
      revoked_at: Date | null;
      expires_at: Date;
      policy_version: string;
      allowed_recipient: string | null;
    }>(
      `SELECT id, revoked_at, expires_at, policy_version, allowed_recipient
       FROM delegations WHERE id = $1 FOR UPDATE`,
      [preRow.delegation_id]
    );
    const delegation = delRes.rows[0];
    if (delegation === undefined) {
      return { kind: "skipped", reason: "delegation_missing" };
    }

    // 2. request 행 잠금 (조건부 — READY만)
    const reqRes = await client.query<{
      id: string;
      action_type: string;
      target: string | null;
      fixture_id: string | null;
      level: string | null;
      review_until: Date | null;
    }>(
      `SELECT id, action_type, target, fixture_id, level, review_until
       FROM requests WHERE id = $1 AND status = 'READY' FOR UPDATE`,
      [requestId]
    );
    const req = reqRes.rows[0];
    if (req === undefined) {
      // 선점 경합 — 다른 트랜잭션이 상태를 바꿨음
      return { kind: "skipped", reason: "not_ready" };
    }

    const now = new Date();
    // 3. 재검증 (PLAN §5.2 — 권한·만료·veto·검토시간·digest·수신처)
    if (
      delegation.revoked_at !== null ||
      delegation.expires_at.getTime() <= now.getTime() ||
      delegation.policy_version !== POLICY_VERSION
    ) {
      return { kind: "skipped", reason: "delegation_inactive" };
    }
    if (
      req.level === "L3" &&
      req.review_until !== null &&
      req.review_until.getTime() > now.getTime()
    ) {
      return { kind: "skipped", reason: "review_not_passed" };
    }
    if (req.target === null || req.target !== delegation.allowed_recipient) {
      return { kind: "skipped", reason: "recipient_mismatch" };
    }

    // 4. fixture 로딩 + 스냅샷 digest 재계산 (변조 탐지)
    const fxRes = await client.query<{
      id: string;
      digest: string;
      seeded_content: string;
    }>(
      `SELECT id, digest, seeded_content FROM fixtures WHERE id = $1`,
      [req.fixture_id]
    );
    const fixture = fxRes.rows[0];
    if (fixture === undefined) {
      return { kind: "skipped", reason: "fixture_missing" };
    }
    const recomputed = computeActionHash({
      action_type: req.action_type as "send_test_email",
      target: req.target,
      fixture_digest: fixture.digest,
      policy_version: delegation.policy_version,
      delegation_id: delegation.id,
      request_id: req.id,
      expires_at: delegation.expires_at.toISOString(),
    });
    if (recomputed !== preRow.action_hash) {
      // 스냅샷 불일치 = 데이터 무결성 위반 — 정직하게 종단 처리
      await transitionRequest(client, req.id, "READY", "FAILED");
      await appendAudit(client, {
        requestId: req.id,
        eventType: "send_failed",
        actor: ACTOR_WORKER,
        payload: { reason: "action_hash_mismatch" },
      });
      await client.query("COMMIT");
      return { kind: "failed", reason: "action_hash_mismatch" };
    }

    // 5. 발송권 선점 — delivery INSERT(UNIQUE) + READY→SENDING 조건부 UPDATE
    const messageIdUuid = randomUUID();
    const messageId = buildMessageId(messageIdUuid);
    try {
      await client.query(
        `INSERT INTO smtp_deliveries
           (request_id, target, fixture_digest, message_id, claimed_at, transport_mode)
         VALUES ($1, $2, $3, $4, now(), $5)`,
        [req.id, req.target, fixture.digest, messageId, transportMode]
      );
    } catch (err) {
      if (isUniqueViolation(err)) {
        await rollbackQuietly(client);
        return { kind: "skipped", reason: "unique_conflict" };
      }
      throw err;
    }
    const upd = await client.query(
      `UPDATE requests SET status = 'SENDING' WHERE id = $1 AND status = 'READY'`,
      [req.id]
    );
    if ((upd.rowCount ?? 0) === 0) {
      await rollbackQuietly(client);
      return { kind: "skipped", reason: "transition_lost" };
    }
    await client.query("COMMIT");
    return {
      kind: "claimed",
      delivery: {
        requestId: req.id,
        target: req.target as string,
        fixtureContent: fixture.seeded_content,
        messageId,
        messageIdUuid,
        actionType: req.action_type,
        level: req.level as string,
      },
    };
  } catch (err) {
    await rollbackQuietly(client);
    throw err;
  } finally {
    client.release();
  }
}

/**
 * GMAIL_SMTP 구성 오류 가드 (RS-T18) — 선점 전에 호출.
 * 발송권을 소모하지 않고 READY→FAILED(종단) + audit send_failed_config.
 * 조건부 UPDATE라 경합(다른 worker 선점) 시 0행 → 조용히 반환.
 */
export async function failForConfig(
  pool: Pool,
  requestId: string,
  reason: string
): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const upd = await client.query(
      `UPDATE requests SET status = 'FAILED' WHERE id = $1 AND status = 'READY'`,
      [requestId]
    );
    if ((upd.rowCount ?? 0) === 0) {
      await rollbackQuietly(client);
      return;
    }
    await appendAudit(client, {
      requestId,
      eventType: "send_failed",
      actor: ACTOR_WORKER,
      payload: { reason },
    });
    await client.query("COMMIT");
  } catch (err) {
    await rollbackQuietly(client);
    throw err;
  } finally {
    client.release();
  }
}

async function rollbackQuietly(client: PoolClient): Promise<void> {
  try {
    await client.query("ROLLBACK");
  } catch {
    // 이미 종료된 트랜잭션
  }
}