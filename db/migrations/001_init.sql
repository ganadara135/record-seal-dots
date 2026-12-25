-- Up Migration

-- RS-D1 초기 스키마 (PLAN.md §5.1 최소 관계 모델, RS-D1 세부 계획서 §4 D1-3)
-- 집행 로직은 D2 — 이 마이그레이션은 스키마/제약만 준비한다.
-- receipt/smtp_deliveries(D3), drafts(D2~D3)는 여기 포함하지 않는다.

-- principals: 인증 주체 (Owner/Agent 역할 분리 원천)
CREATE TABLE principals (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  auth_subject TEXT NOT NULL UNIQUE,
  role         TEXT NOT NULL CHECK (role IN ('owner', 'agent', 'service')),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- agent_connections: MCP agent 연결 (회원 간 격리 단위 — ADR-003 불변식 3)
CREATE TABLE agent_connections (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  principal_id  UUID NOT NULL REFERENCES principals (id),
  auth_subject  TEXT NOT NULL,
  active        BOOLEAN NOT NULL DEFAULT TRUE,
  scope         TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at  TIMESTAMPTZ,
  UNIQUE (principal_id, auth_subject)
);

-- intents: 사용자 의도 (자연어는 description, 집행 범위는 구조화 값)
CREATE TABLE intents (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  principal_id UUID NOT NULL REFERENCES principals (id),
  description  TEXT NOT NULL,
  version      INTEGER NOT NULL DEFAULT 1,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_intents_principal ON intents (principal_id);

-- delegations: 위임
CREATE TABLE delegations (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  intent_id         UUID NOT NULL REFERENCES intents (id),
  connection_id     UUID NOT NULL REFERENCES agent_connections (id),
  action_set        TEXT[] NOT NULL,
  allowed_recipient TEXT,
  policy_version    TEXT NOT NULL,
  expires_at        TIMESTAMPTZ NOT NULL,
  action_limit      INTEGER,
  revoked_at        TIMESTAMPTZ,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_delegations_connection ON delegations (connection_id);

-- fixtures: 서버 등록 고정 fixture (Agent 수정 금지 — ADR-003 불변식 6)
-- digest 규칙: SHA-256(seeded_content UTF-8) hex (002 시드와 동일 규칙)
CREATE TABLE fixtures (
  id                  TEXT PRIMARY KEY,
  type                TEXT NOT NULL,
  data_classification TEXT NOT NULL CHECK (data_classification IN ('PUBLIC', 'RESTRICTED_FIXTURE')),
  digest              TEXT NOT NULL,
  seeded_content      TEXT NOT NULL,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- requests: 행위 요청 (UNIQUE(connection_id, idempotency_key) — 멱등성 제약 D1 반영, 집행은 D2)
CREATE TABLE requests (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  principal_id    UUID NOT NULL REFERENCES principals (id),
  connection_id   UUID NOT NULL REFERENCES agent_connections (id),
  delegation_id   UUID REFERENCES delegations (id),
  idempotency_key TEXT NOT NULL,
  action_type     TEXT NOT NULL,
  target          TEXT,
  fixture_id      TEXT REFERENCES fixtures (id),
  action_hash     TEXT NOT NULL,
  policy_version  TEXT,
  level           TEXT,
  status          TEXT NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at      TIMESTAMPTZ,
  review_until    TIMESTAMPTZ,
  UNIQUE (connection_id, idempotency_key)
);
CREATE INDEX idx_requests_connection ON requests (connection_id);

-- audit_events: 감사 해시 체인 (한계: 해시 체인만으로 재작성 방지 불가 — PLAN.md §5.2)
CREATE TABLE audit_events (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  event_id    UUID NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  request_id  UUID NOT NULL REFERENCES requests (id),
  event_type  TEXT NOT NULL,
  actor       TEXT NOT NULL,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  digest      TEXT NOT NULL,
  prev_digest TEXT
);
CREATE INDEX idx_audit_events_request ON audit_events (request_id);

-- probe_records: D0 probe 분리 테이블 (운영 스키마와 무관 — ADR-001)
CREATE TABLE probe_records (
  record_id  TEXT PRIMARY KEY,
  label      TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL,
  source     TEXT NOT NULL
);
CREATE INDEX idx_probe_records_created_at ON probe_records (created_at);

-- mcp_call_log: MCP 호출 로그 (session_id는 축약값만 — ADR-003 불변식 10)
CREATE TABLE mcp_call_log (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  ts          TIMESTAMPTZ NOT NULL,
  session_id  TEXT,
  tool_name   TEXT NOT NULL,
  ok          BOOLEAN NOT NULL,
  error       TEXT,
  record_id   TEXT,
  duration_ms DOUBLE PRECISION
);
CREATE INDEX idx_mcp_call_log_ts ON mcp_call_log (ts);

-- Down Migration

DROP TABLE IF EXISTS mcp_call_log;
DROP TABLE IF EXISTS probe_records;
DROP TABLE IF EXISTS audit_events;
DROP TABLE IF EXISTS requests;
DROP TABLE IF EXISTS fixtures;
DROP TABLE IF EXISTS delegations;
DROP TABLE IF EXISTS intents;
DROP TABLE IF EXISTS agent_connections;
DROP TABLE IF EXISTS principals;