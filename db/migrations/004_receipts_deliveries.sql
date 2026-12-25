-- Up Migration

-- RS-D3 S1 (RS-D3 세부 계획서 §4.1): receipts + smtp_deliveries
-- PLAN.md §5.1 최소 관계 모델 그대로.

-- receipts: Witness 독립 서명 ACK — 신뢰 공개키로 검증 (§5.1)
CREATE TABLE receipts (
  request_id  UUID PRIMARY KEY REFERENCES requests (id),
  witness_id  TEXT NOT NULL,          -- instance ID (서명 도메인에 포함)
  action_hash TEXT NOT NULL,          -- 요청 스냅샷 digest와 대조 검증
  signed_at   TIMESTAMPTZ NOT NULL,
  signature   TEXT NOT NULL           -- Ed25519 서명 base64
);

-- smtp_deliveries: 발송 이력 (PLAN §5.2 — request_id UNIQUE = 단일 발송권,
-- ADR-003 불변식 7. Worker/Executor 전용 기록 — Agent Adapter 쓰기 금지)
CREATE TABLE smtp_deliveries (
  request_id         UUID PRIMARY KEY REFERENCES requests (id),
  target             TEXT NOT NULL,
  fixture_digest     TEXT NOT NULL,
  message_id         TEXT NOT NULL UNIQUE,   -- 수신 대조 증거
  claimed_at         TIMESTAMPTZ NOT NULL,
  attempted_at       TIMESTAMPTZ,
  accepted_at        TIMESTAMPTZ,
  result             TEXT CHECK (result IN ('accepted', 'rejected', 'unknown')),
  smtp_response_code TEXT,
  error_category     TEXT,                   -- config|auth|network|ambiguous|worker_crash|null
  transport_mode     TEXT NOT NULL CHECK (transport_mode IN ('TEST_DOUBLE', 'GMAIL_SMTP'))
);

-- Down Migration

DROP TABLE IF EXISTS smtp_deliveries;
DROP TABLE IF EXISTS receipts;