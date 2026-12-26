/**
 * 운영 스키마 저장소 계층 (RS-D2 S2 — 세부 계획서 §4.3).
 *
 * ADR-003 불변식 준수:
 * - 1(결정론적 Core): 판정/전이는 @rs-dots/core 순수 함수 호출 — 이 계층은
 *   조회/저장/트랜잭션 구성만 담당한다.
 * - 3(소유권 격리): 모든 조회에 connection/principal 범위를 WHERE로 포함.
 * - 4(멱등성): UNIQUE(connection_id, idempotency_key) + input_hash 비교.
 * - 5(digest 바인딩): action_hash는 core computeActionHash(스냅샷 7필드).
 * - 7(잠금 순서): 요청 생성 트랜잭션은 delegation 행을 먼저 FOR UPDATE 잠근다.
 * - 9(감사): audit_events prev_digest 체인 (한계: 체인만으로 재작성 방지
 *   불가 — PLAN.md §5.2 문서화 의무).
 *
 * D2 감사 actor: 시스템 생성 이벤트는 "server" — owner 행위(veto 등) actor는
 * D3/D4에서 정교화 (계획서 §4.3).
 */

import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import {
  assertTransition,
  canonicalJson,
  computeActionHash,
  computeInputHash,
  digestOf,
  evaluateRequest,
  type DenyReason,
  type PolicyDecision,
} from "@rs-dots/core";
import type { ActionType, RequestStatus } from "@rs-dots/contracts";

/* ---------- 행 타입 ---------- */

export interface DelegationRow {
  id: string;
  intent_id: string;
  connection_id: string;
  action_set: string[];
  allowed_recipient: string | null;
  policy_version: string;
  expires_at: Date;
  action_limit: number | null;
  revoked_at: Date | null;
  created_at: Date;
}

export interface FixtureRow {
  id: string;
  type: string;
  data_classification: "PUBLIC" | "RESTRICTED_FIXTURE";
  digest: string;
}

export interface RequestRow {
  id: string;
  principal_id: string;
  connection_id: string;
  delegation_id: string | null;
  idempotency_key: string;
  action_type: string;
  target: string | null;
  fixture_id: string | null;
  action_hash: string;
  input_hash: string | null;
  policy_version: string | null;
  level: string | null;
  status: string;
  created_at: Date;
  expires_at: Date | null;
  review_until: Date | null;
}

export interface AuditEventRow {
  id: number;
  event_id: string;
  request_id: string;
  event_type: string;
  actor: string;
  occurred_at: Date;
  digest: string;
  prev_digest: string | null;
  /** 이벤트 payload canonical JSON (003 추가 — 거부 사유 등 재열람 가능). */
  details: string | null;
}

/* ---------- 에러 (라우트가 HTTP 코드로 매핑) ---------- */

/** 스코핑 실패/미존재 — 존재 비노출(404). 타인 자료 열거 방지(계획서 D-8). */
export class NotFoundError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(code);
    this.name = "NotFoundError";
    this.code = code;
  }
}

/** 멱등 충돌 — 같은 key에 다른 payload(409). 기존 request_id는 응답에 포함. */
export class InputConflictError extends Error {
  readonly existingRequestId: string;
  constructor(existingRequestId: string) {
    super("idempotency_conflict");
    this.name = "InputConflictError";
    this.existingRequestId = existingRequestId;
  }
}

/* ---------- 행 매핑 헬퍼 ---------- */

const REQUEST_COLUMNS = `id, principal_id, connection_id, delegation_id, idempotency_key,
  action_type, target, fixture_id, action_hash, input_hash, policy_version,
  level, status, created_at, expires_at, review_until`;

/* ---------- Intent ---------- */

export class IntentRepo {
  private readonly pool: Pool;
  constructor(pool: Pool) {
    this.pool = pool;
  }

  async create(
    principalId: string,
    description: string
  ): Promise<{ id: string; version: number }> {
    const res = await this.pool.query<{ id: string; version: number }>(
      `INSERT INTO intents (principal_id, description)
       VALUES ($1, $2)
       RETURNING id, version`,
      [principalId, description]
    );
    const row = res.rows[0];
    if (row === undefined) {
      throw new Error("intent insert returned no row");
    }
    return row;
  }

  /** 소유권 스코핑 포함 조회 — 남의 intent는 null(404 매핑). */
  async getOwned(
    id: string,
    principalId: string
  ): Promise<{ id: string; description: string; version: number } | null> {
    const res = await this.pool.query<{
      id: string;
      description: string;
      version: number;
    }>(
      `SELECT id, description, version FROM intents
       WHERE id = $1 AND principal_id = $2`,
      [id, principalId]
    );
    return res.rows[0] ?? null;
  }
}

/* ---------- Delegation ---------- */

export class DelegationRepo {
  private readonly pool: Pool;
  constructor(pool: Pool) {
    this.pool = pool;
  }

  async create(input: {
    intentId: string;
    connectionId: string;
    actionSet: readonly string[];
    allowedRecipient: string;
    expiresAt: Date;
    actionLimit: number | null;
    policyVersion: string;
  }): Promise<DelegationRow> {
    const res = await this.pool.query<DelegationRow>(
      `INSERT INTO delegations
         (intent_id, connection_id, action_set, allowed_recipient,
          policy_version, expires_at, action_limit)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING id, intent_id, connection_id, action_set, allowed_recipient,
         policy_version, expires_at, action_limit, revoked_at, created_at`,
      [
        input.intentId,
        input.connectionId,
        [...input.actionSet],
        input.allowedRecipient,
        input.policyVersion,
        input.expiresAt,
        input.actionLimit,
      ]
    );
    const row = res.rows[0];
    if (row === undefined) {
      throw new Error("delegation insert returned no row");
    }
    return row;
  }

  /**
   * 철회 — owner principal 범위(intents 조인) 내 위임만.
   * 이미 철회된 위임은 no-op으로 현재 행 반환(멱등), 범위 밖/미존재는 null(404).
   */
  async revoke(id: string, principalId: string): Promise<DelegationRow | null> {
    const scope = await this.pool.query<{ id: string }>(
      `SELECT d.id FROM delegations d
       JOIN intents i ON i.id = d.intent_id
       WHERE d.id = $1 AND i.principal_id = $2`,
      [id, principalId]
    );
    if (scope.rows[0] === undefined) {
      return null;
    }
    const res = await this.pool.query<DelegationRow>(
      `UPDATE delegations SET revoked_at = now()
       WHERE id = $1 AND revoked_at IS NULL
       RETURNING id, intent_id, connection_id, action_set, allowed_recipient,
         policy_version, expires_at, action_limit, revoked_at, created_at`,
      [id]
    );
    if (res.rows[0] !== undefined) {
      return res.rows[0];
    }
    // 이미 철회됨 — 현재 행 반환
    const current = await this.pool.query<DelegationRow>(
      `SELECT id, intent_id, connection_id, action_set, allowed_recipient,
         policy_version, expires_at, action_limit, revoked_at, created_at
       FROM delegations WHERE id = $1`,
      [id]
    );
    return current.rows[0] ?? null;
  }

  /** 연결 스코핑 포함 조회 — 다른 연결의 위임은 null(404, 존재 비노출). */
  async findForConnection(
    id: string,
    connectionId: string
  ): Promise<DelegationRow | null> {
    const res = await this.pool.query<DelegationRow>(
      `SELECT id, intent_id, connection_id, action_set, allowed_recipient,
         policy_version, expires_at, action_limit, revoked_at, created_at
       FROM delegations WHERE id = $1 AND connection_id = $2`,
      [id, connectionId]
    );
    return res.rows[0] ?? null;
  }

  /** 활성 위임 목록 — 철회·만료 제외 (PLAN §6.1 rs_get_scope). */
  async listActiveByConnection(connectionId: string): Promise<DelegationRow[]> {
    const res = await this.pool.query<DelegationRow>(
      `SELECT id, intent_id, connection_id, action_set, allowed_recipient,
         policy_version, expires_at, action_limit, revoked_at, created_at
       FROM delegations
       WHERE connection_id = $1 AND revoked_at IS NULL AND expires_at > now()
       ORDER BY created_at`,
      [connectionId]
    );
    return res.rows;
  }

  /**
   * Owner 위임 목록 (RS-D4 S1 — GET /api/owner/delegations).
   * intent 조인(스코핑 + 설명 표시), 철회·만료 포함(감사 열람 — PLAN §7 화면 1).
   */
  async listByPrincipal(
    principalId: string,
    limit = 200
  ): Promise<OwnerDelegationListItem[]> {
    const res = await this.pool.query<OwnerDelegationListItem>(
      `SELECT d.id, d.intent_id, i.description AS intent_description,
          d.connection_id, d.action_set, d.allowed_recipient, d.policy_version,
          d.expires_at, d.action_limit, d.revoked_at, d.created_at
       FROM delegations d
       JOIN intents i ON i.id = d.intent_id
       WHERE i.principal_id = $1
       ORDER BY d.created_at DESC
       LIMIT $2`,
      [principalId, limit]
    );
    return res.rows;
  }
}

/** Owner 위임 목록 행 — DelegationRow + intent 설명 (listByPrincipal 전용). */
export interface OwnerDelegationListItem extends DelegationRow {
  intent_description: string;
}

/* ---------- Request / Draft / Audit (트랜잭션client 주입) ---------- */

async function insertRequest(
  client: PoolClient,
  input: {
    id: string;
    principalId: string;
    connectionId: string;
    delegationId: string;
    idempotencyKey: string;
    actionType: string;
    target: string;
    fixtureId: string | null;
    actionHash: string;
    inputHash: string;
    policyVersion: string;
    level: string | null;
    expiresAt: Date;
  }
): Promise<RequestRow> {
  const res = await client.query<RequestRow>(
    `INSERT INTO requests
       (id, principal_id, connection_id, delegation_id, idempotency_key,
        action_type, target, fixture_id, action_hash, input_hash,
        policy_version, level, status, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 'RECEIVED', $13)
     RETURNING ${REQUEST_COLUMNS}`,
    [
      input.id,
      input.principalId,
      input.connectionId,
      input.delegationId,
      input.idempotencyKey,
      input.actionType,
      input.target,
      input.fixtureId,
      input.actionHash,
      input.inputHash,
      input.policyVersion,
      input.level,
      input.expiresAt,
    ]
  );
  const row = res.rows[0];
  if (row === undefined) {
    throw new Error("request insert returned no row");
  }
  return row;
}

/** 상태 전이 — core assertTransition 검증 후 조건부 UPDATE(경합 시 0행 → 오류). */
export async function transitionRequest(
  client: PoolClient,
  requestId: string,
  from: RequestStatus,
  to: RequestStatus
): Promise<void> {
  assertTransition(from, to);
  const res = await client.query(
    `UPDATE requests SET status = $3 WHERE id = $1 AND status = $2`,
    [requestId, from, to]
  );
  if ((res.rowCount ?? 0) === 0) {
    throw new Error(`request transition lost race: ${from} → ${to}`);
  }
}

/** 감사 이벤트 append — prev_digest 체인 (해당 request의 직전 이벤트 기준). */
export async function appendAudit(
  client: PoolClient,
  input: {
    requestId: string;
    eventType: string;
    actor: string;
    payload: Record<string, string>;
  }
): Promise<AuditEventRow> {
  const prev = await client.query<{ digest: string }>(
    `SELECT digest FROM audit_events
     WHERE request_id = $1 ORDER BY id DESC LIMIT 1`,
    [input.requestId]
  );
  const prevDigest = prev.rows[0]?.digest ?? null;
  const eventId = randomUUID();
  const occurredAt = new Date().toISOString();
  const details = canonicalJson(input.payload);
  // digest = SHA-256(canonicalJson(이벤트 본체 + payload)) — prev_digest로 체인 형성.
  // payload는 details에 canonical 그대로 보관(재열람·재계산 가능 — 003).
  const digest = digestOf({
    event_id: eventId,
    request_id: input.requestId,
    event_type: input.eventType,
    actor: input.actor,
    occurred_at: occurredAt,
    payload: input.payload,
  });
  const res = await client.query<AuditEventRow>(
    `INSERT INTO audit_events
       (event_id, request_id, event_type, actor, occurred_at, digest, prev_digest, details)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     RETURNING id, event_id, request_id, event_type, actor, occurred_at,
       digest, prev_digest, details`,
    [
      eventId,
      input.requestId,
      input.eventType,
      input.actor,
      occurredAt,
      digest,
      prevDigest,
      details,
    ]
  );
  const row = res.rows[0];
  if (row === undefined) {
    throw new Error("audit insert returned no row");
  }
  return row;
}

export class AuditRepo {
  private readonly pool: Pool;
  constructor(pool: Pool) {
    this.pool = pool;
  }

  /** 요청의 감사 이벤트 체인 조회 (증거 대조/검증 CLI용 — D3 Witness 검증과 동일 스키마). */
  async listForRequest(requestId: string): Promise<AuditEventRow[]> {
    const res = await this.pool.query<AuditEventRow>(
      `SELECT id, event_id, request_id, event_type, actor, occurred_at,
         digest, prev_digest, details
       FROM audit_events WHERE request_id = $1 ORDER BY id`,
      [requestId]
    );
    return res.rows;
  }

  /**
   * 체인 무결성 검증 — prev_digest 연결 + digest 재계산 대조.
   * details(payload canonical)가 보관되므로 digest를 독립 재계산할 수 있다.
   * 한계: 해시 체인만으로 운영자의 전체 기록 재작성은 방지하지 못한다(PLAN §5.2).
   */
  async verifyChain(requestId: string): Promise<{ ok: boolean; brokenAt?: number; reason?: string }> {
    const events = await this.listForRequest(requestId);
    let prevDigest: string | null = null;
    for (const ev of events) {
      if ((ev.prev_digest ?? null) !== prevDigest) {
        return { ok: false, brokenAt: Number(ev.id), reason: "prev_digest_mismatch" };
      }
      if (ev.details !== null) {
        const recomputed = digestOf({
          event_id: ev.event_id,
          request_id: ev.request_id,
          event_type: ev.event_type,
          actor: ev.actor,
          occurred_at: ev.occurred_at.toISOString(),
          payload: JSON.parse(ev.details) as Record<string, string>,
        });
        if (recomputed !== ev.digest) {
          return { ok: false, brokenAt: Number(ev.id), reason: "digest_mismatch" };
        }
      }
      prevDigest = ev.digest;
    }
    return { ok: true };
  }
}

export class RequestRepo {
  private readonly pool: Pool;
  constructor(pool: Pool) {
    this.pool = pool;
  }

  /** 멱등 사전 조회 — (connection, key) UNIQUE 기반. */
  async findByConnectionAndKey(
    connectionId: string,
    idempotencyKey: string
  ): Promise<RequestRow | null> {
    const res = await this.pool.query<RequestRow>(
      `SELECT ${REQUEST_COLUMNS} FROM requests
       WHERE connection_id = $1 AND idempotency_key = $2`,
      [connectionId, idempotencyKey]
    );
    return res.rows[0] ?? null;
  }

  /** 소유권 스코핑 조회 — 다른 연결의 요청은 null(404). */
  async findOwnedById(id: string, connectionId: string): Promise<RequestRow | null> {
    const res = await this.pool.query<RequestRow>(
      `SELECT ${REQUEST_COLUMNS} FROM requests
       WHERE id = $1 AND connection_id = $2`,
      [id, connectionId]
    );
    return res.rows[0] ?? null;
  }

  /** owner principal 범위 요청 목록 (GET /api/owner/requests). */
  async listByPrincipal(principalId: string, limit = 100): Promise<RequestRow[]> {
    const res = await this.pool.query<RequestRow>(
      `SELECT ${REQUEST_COLUMNS} FROM requests
       WHERE principal_id = $1 ORDER BY created_at DESC LIMIT $2`,
      [principalId, limit]
    );
    return res.rows;
  }

  /**
   * 실행 시각 — 감사 이벤트에서 파생 (requests에 executed_at 컬럼 없음, §5.1).
   * D2: draft_executed(L1). agent 노출 엔드포인트(rs_get_request_status 등)는
   * 이 파생만 사용한다 — M-7 계약("L2 executed_at null") 고정. Owner 상세는
   * loadOwnerRequestDetail의 조립 파생(send_accepted 포함)을 쓴다(RS-D4 세분화).
   */
  async executedAtFromAudit(
    client: PoolClient | Pool,
    requestId: string
  ): Promise<string | null> {
    const res = await client.query<{ occurred_at: Date }>(
      `SELECT occurred_at FROM audit_events
       WHERE request_id = $1 AND event_type = 'draft_executed'
       ORDER BY id DESC LIMIT 1`,
      [requestId]
    );
    const row = res.rows[0];
    return row === undefined ? null : row.occurred_at.toISOString();
  }

  /**
   * Owner 요청 상세 행 (RS-D4 S1 — principal 스코핑, 밖이면 null→404).
   * 목록(findOwnedById는 connection 스코핑)과 구분 — Owner는 principal 범위.
   */
  async findDetailById(id: string, principalId: string): Promise<RequestRow | null> {
    const res = await this.pool.query<RequestRow>(
      `SELECT ${REQUEST_COLUMNS} FROM requests
       WHERE id = $1 AND principal_id = $2`,
      [id, principalId]
    );
    return res.rows[0] ?? null;
  }

  /** 발송 이력 행 (smtp_deliveries — request_id PK, 없음 null). */
  async findDelivery(requestId: string): Promise<DeliveryRow | null> {
    const res = await this.pool.query<DeliveryRow>(
      `SELECT request_id, target, message_id, claimed_at, attempted_at,
          accepted_at, result, error_category, transport_mode
       FROM smtp_deliveries WHERE request_id = $1`,
      [requestId]
    );
    return res.rows[0] ?? null;
  }

  /**
   * receipt 원본 행 (RS-D4 S1 — 다운로드 엔드포인트).
   * requests 조인으로 principal 스코핑 — 타인 요청의 receipt는 null(404).
   */
  async findReceipt(requestId: string, principalId: string): Promise<ReceiptRow | null> {
    const res = await this.pool.query<ReceiptRow>(
      `SELECT rc.request_id, rc.witness_id, rc.action_hash, rc.signed_at, rc.signature
       FROM receipts rc
       JOIN requests r ON r.id = rc.request_id
       WHERE rc.request_id = $1 AND r.principal_id = $2`,
      [requestId, principalId]
    );
    return res.rows[0] ?? null;
  }

  /** fixture 분류 (Audit 화면 표시 — 미등록 fixture는 null). */
  async findFixtureClassification(fixtureId: string): Promise<string | null> {
    const res = await this.pool.query<{ data_classification: string }>(
      `SELECT data_classification FROM fixtures WHERE id = $1`,
      [fixtureId]
    );
    return res.rows[0]?.data_classification ?? null;
  }
}

/* ---------- Owner 상세 조합 (RS-D4 S1 — 계획서 §4.2) ---------- */

export interface DeliveryRow {
  request_id: string;
  target: string;
  message_id: string;
  claimed_at: Date;
  attempted_at: Date | null;
  accepted_at: Date | null;
  result: "accepted" | "rejected" | "unknown" | null;
  error_category: string | null;
  transport_mode: "TEST_DOUBLE" | "GMAIL_SMTP";
}

export interface ReceiptRow {
  request_id: string;
  witness_id: string;
  action_hash: string;
  signed_at: Date;
  signature: string;
}

export interface OwnerRequestDetail {
  request: RequestRow;
  fixtureClassification: string | null;
  auditEvents: AuditEventRow[];
  delivery: DeliveryRow | null;
  receipt: ReceiptRow | null;
  executedAt: string | null;
}

/**
 * Owner 요청 상세 조합 — 스코핑 실패는 null(라우트 404 매핑, 존재 비노출).
 * 조회만 수행(쓰기 없음) — 감사 체인/delivery/receipt를 증거 열람용으로 조립한다.
 */
export async function loadOwnerRequestDetail(
  pool: Pool,
  requestId: string,
  principalId: string
): Promise<OwnerRequestDetail | null> {
  const requests = new RequestRepo(pool);
  const request = await requests.findDetailById(requestId, principalId);
  if (request === null) {
    return null;
  }
  const [fixtureClassification, auditEvents, delivery, receipt] = await Promise.all([
    request.fixture_id === null
      ? Promise.resolve(null)
      : requests.findFixtureClassification(request.fixture_id),
    new AuditRepo(pool).listForRequest(requestId),
    requests.findDelivery(requestId),
    requests.findReceipt(requestId, principalId),
  ]);
  // executed_at 조립 파생 — draft_executed(L1) 또는 send_accepted(L2/L3 SMTP).
  // agent 노출 엔드포인트(executedAtFromAudit, L1 전용)와 분리 — M-7 계약 고정.
  const executedEvent = [...auditEvents]
    .reverse()
    .find((ev) => ev.event_type === "draft_executed" || ev.event_type === "send_accepted");
  return {
    request,
    fixtureClassification,
    auditEvents,
    delivery,
    receipt,
    executedAt: executedEvent?.occurred_at.toISOString() ?? null,
  };
}

/* ---------- 요청 생성 플로우 (계획서 §4.3 createRequestFlow) ---------- */

export interface CreateRequestInput {
  principalId: string;
  connectionId: string;
  delegationId: string;
  actionType: ActionType;
  recipient: string;
  fixtureId: string;
  idempotencyKey: string;
}

export type CreateRequestResult =
  | { kind: "created"; request: RequestRow; replay: false; decision: PolicyDecision }
  | { kind: "denied"; request: RequestRow; denyReason: DenyReason; decision: PolicyDecision }
  | { kind: "replay"; request: RequestRow };

const ACTOR_SERVER = "server";

/**
 * 요청 생성 — 단일 트랜잭션:
 *   delegation FOR UPDATE(스코핑) → fixture 로딩 → core 판정 →
 *   RECEIVED INSERT → 등급별 분기(전이+drafts+audit) → COMMIT.
 * 멱등: 사전 조회 + 23505 캐치 → input_hash 비교(동일: replay, 다름: 409).
 * DENIED도 행을 남긴다(거부 기록 — PLAN §4.2).
 */
export async function createRequestFlow(
  pool: Pool,
  input: CreateRequestInput
): Promise<CreateRequestResult> {
  const inputHash = computeInputHash({
    delegation_id: input.delegationId,
    action_type: input.actionType,
    recipient: input.recipient,
    fixture_id: input.fixtureId,
  });

  // 0. 멱등 사전 조회 (일반 경로 — UNIQUE 경합은 아래 23505에서 처리)
  const preExisting = await findByKey(pool, input.connectionId, input.idempotencyKey);
  if (preExisting !== null) {
    return resolveIdempotent(pool, preExisting, inputHash);
  }

  const client = await pool.connect();
  try {
    // 1. delegation 행 선잠금 (ADR-003 불변식 7 — delegation→request 순서)
    //    + 연결 스코핑 (다른 연결 위임은 미존재 처리 — 존재 비노출)
    const delRes = await client.query<DelegationRow>(
      `SELECT id, intent_id, connection_id, action_set, allowed_recipient,
         policy_version, expires_at, action_limit, revoked_at, created_at
       FROM delegations WHERE id = $1 AND connection_id = $2
       FOR UPDATE`,
      [input.delegationId, input.connectionId]
    );
    const delegation = delRes.rows[0] ?? null;
    if (delegation === null) {
      throw new NotFoundError("delegation_not_found");
    }

    // 2. fixture 로딩 (불변 시드 — 락 불필요). 미등록이면 null.
    const fxRes = await client.query<FixtureRow>(
      `SELECT id, type, data_classification, digest FROM fixtures WHERE id = $1`,
      [input.fixtureId]
    );
    const fixture = fxRes.rows[0] ?? null;

    // 3. core 판정 (결정론적 — now 주입)
    const decision = evaluateRequest({
      action_type: input.actionType,
      recipient: input.recipient,
      fixture,
      delegation: {
        policy_version: delegation.policy_version,
        revoked_at: delegation.revoked_at,
        expires_at: delegation.expires_at,
        action_set: delegation.action_set,
        allowed_recipient: delegation.allowed_recipient,
      },
      now: new Date(),
    });

    // 4. 스냅샷 해시 — request_id 선발급으로 INSERT 전 계산 (불변식 5)
    const requestId = randomUUID();
    const expiresAt = delegation.expires_at; // D-9 — 요청은 위임보다 오래 살 수 없음
    const actionHash = computeActionHash({
      action_type: input.actionType,
      target: input.recipient,
      // fixture_unknown DENY 행은 fixture 미존재 — 빈 문자열로 기록(스키마 NOT NULL).
      fixture_digest: fixture?.digest ?? "",
      policy_version: delegation.policy_version,
      delegation_id: delegation.id,
      request_id: requestId,
      expires_at: expiresAt.toISOString(),
    });

    // 5. RECEIVED INSERT ([*]→RECEIVED, PLAN §5.2)
    const request = await insertRequest(client, {
      id: requestId,
      principalId: input.principalId,
      connectionId: input.connectionId,
      delegationId: delegation.id,
      idempotencyKey: input.idempotencyKey,
      actionType: input.actionType,
      target: input.recipient,
      fixtureId: fixture?.id ?? null,
      actionHash,
      inputHash,
      policyVersion: delegation.policy_version,
      level: decision.outcome === "ALLOW" ? decision.level : null,
      expiresAt,
    });

    // 6. 등급별 분기 — 전이는 core 검증 통과 후 조건부 UPDATE
    if (decision.outcome === "DENY") {
      await transitionRequest(client, requestId, "RECEIVED", "DENIED");
      await appendAudit(client, {
        requestId,
        eventType: "request_denied",
        actor: ACTOR_SERVER,
        payload: { deny_reason: decision.denyReason },
      });
      await client.query("COMMIT");
      return { kind: "denied", request, denyReason: decision.denyReason, decision };
    }

    if (decision.level === "L1") {
      // L1 초안: RECEIVED→READY→(drafts)→EXECUTED 단일 트랜잭션 (PLAN §5.2)
      await transitionRequest(client, requestId, "RECEIVED", "READY");
      await client.query(
        `INSERT INTO drafts (request_id, fixture_id, content_ref)
         VALUES ($1, $2, $3)`,
        [requestId, input.fixtureId, `fixture:${input.fixtureId}:seeded_content`]
      );
      await transitionRequest(client, requestId, "READY", "EXECUTED");
      await appendAudit(client, {
        requestId,
        eventType: "draft_executed",
        actor: ACTOR_SERVER,
        payload: { fixture_id: input.fixtureId, level: "L1" },
      });
      await client.query("COMMIT");
      return { kind: "created", request: { ...request, status: "EXECUTED" }, replay: false, decision };
    }

    if (decision.level === "L2") {
      // L2: 사전 기록 완료 → READY (검토시간 없음 — PLAN §4.2). 실행은 D3.
      await transitionRequest(client, requestId, "RECEIVED", "READY");
      await appendAudit(client, {
        requestId,
        eventType: "pre_recorded",
        actor: ACTOR_SERVER,
        payload: { level: "L2", fixture_digest: fixture?.digest ?? "" },
      });
      await client.query("COMMIT");
      return { kind: "created", request: { ...request, status: "READY" }, replay: false, decision };
    }

    // L3: 사전 기록 완료 → WAITING_ACK (review_until은 D3 Witness에서 설정)
    await transitionRequest(client, requestId, "RECEIVED", "WAITING_ACK");
    await appendAudit(client, {
      requestId,
      eventType: "pre_recorded",
      actor: ACTOR_SERVER,
      payload: { level: "L3", fixture_digest: fixture?.digest ?? "" },
    });
    await client.query("COMMIT");
    return {
      kind: "created",
      request: { ...request, status: "WAITING_ACK" },
      replay: false,
      decision,
    };
  } catch (err) {
    await rollbackQuietly(client);
    // 멱등 경합: 동시 동일 key INSERT → UNIQUE 위반(23505)
    if (isUniqueViolation(err)) {
      const existing = await findByKey(pool, input.connectionId, input.idempotencyKey);
      if (existing !== null) {
        return resolveIdempotent(pool, existing, inputHash);
      }
    }
    throw err;
  } finally {
    client.release();
  }
}

/** 멱등 해석 — input_hash 동일: replay, 다름: 409. */
async function resolveIdempotent(
  pool: Pool,
  existing: RequestRow,
  inputHash: string
): Promise<CreateRequestResult> {
  if (existing.input_hash === inputHash) {
    return { kind: "replay", request: existing };
  }
  throw new InputConflictError(existing.id);
}

async function findByKey(
  pool: Pool,
  connectionId: string,
  idempotencyKey: string
): Promise<RequestRow | null> {
  const res = await pool.query<RequestRow>(
    `SELECT ${REQUEST_COLUMNS} FROM requests
     WHERE connection_id = $1 AND idempotency_key = $2`,
    [connectionId, idempotencyKey]
  );
  return res.rows[0] ?? null;
}

function isUniqueViolation(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    (err as { code?: unknown }).code === "23505"
  );
}

export { isUniqueViolation };

async function rollbackQuietly(client: PoolClient): Promise<void> {
  try {
    await client.query("ROLLBACK");
  } catch {
    // 이미 종료된 트랜잭션 — 무시
  }
}