-- Up Migration

-- RS-D2 S2 (RS-D2 세부 계획서 §4.2):
-- 1) requests.input_hash — 멱등 payload 비교용 해시 (결정 D-6).
--    action_hash는 request_id를 포함하므로 재전송(다른 행) 비교에 사용 불가 —
--    payload-only 해시를 별도 컬럼에 저장해 비교한다.
--    기존 행은 없으므로(D1은 스키마만, 집행 없음) NULL 허용으로 추가하고,
--    신규 INSERT 경로부터 앱 코드(createRequestFlow)가 채운다.
ALTER TABLE requests ADD COLUMN input_hash TEXT;

-- 2) drafts — L1 초안 저장 (PLAN.md §5.1: request_id UNIQUE).
--    content_ref는 fixture seeded_content 참조 식별자(D2는 fixture id 재사용).
CREATE TABLE drafts (
  request_id  UUID PRIMARY KEY REFERENCES requests (id),
  fixture_id  TEXT NOT NULL REFERENCES fixtures (id),
  content_ref TEXT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 3) audit_events.details — 이벤트 payload canonical JSON 보관 (RS-D2 세분화).
--    PLAN §5.1 최소 모델에 없는 nullable 추가 컬럼: 거부 사유/사전기록 내용을
--    재열람하고 digest 재계산(체인 검증)을 하려면 payload 보관이 필요하다.
--    digest 바인딩 규칙은 불변식 5와 동일(canonical JSON + SHA-256).
ALTER TABLE audit_events ADD COLUMN details TEXT;

-- Down Migration

DROP TABLE IF EXISTS drafts;
ALTER TABLE requests DROP COLUMN IF EXISTS input_hash;
ALTER TABLE audit_events DROP COLUMN IF EXISTS details;