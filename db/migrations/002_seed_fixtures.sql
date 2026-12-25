-- Up Migration

-- 고정 fixture 시드 (비민감 — PLAN.md §4.2, 세부 계획서 §4 D1-5)
-- digest = SHA-256(seeded_content UTF-8) hex.
-- fixture 내용 변경은 이 파일을 고치지 말고 새 마이그레이션으로 추가한다 (불변 원칙).

INSERT INTO fixtures (id, type, data_classification, digest, seeded_content) VALUES
  (
    'PUBLIC_FIXTURE_01',
    'status_update',
    'PUBLIC',
    '419b949db698579c08d324f2db564d1cc08bfba1ff11172b9aa9fa8889f90829',
    '프로젝트 진행 상황 보고: 3단계 완료, 4단계 예정. (고정 테스트 문구 — 비민감)'
  ),
  (
    'RESTRICTED_FIXTURE_01',
    'status_update',
    'RESTRICTED_FIXTURE',
    'b197744afcc5cf072129910174162a808f50858420fb5f79892320f771ac29dc',
    '제한 등급 테스트 문구 — 고정 fixture, 외부 공개 금지, 실제 비밀 포함하지 않음. (비민감 테스트 데이터)'
  )
ON CONFLICT (id) DO NOTHING;

-- Down Migration

DELETE FROM fixtures WHERE id IN ('PUBLIC_FIXTURE_01', 'RESTRICTED_FIXTURE_01');