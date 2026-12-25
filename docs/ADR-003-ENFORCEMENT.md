# ADR-003: 정책 집행 원칙과 상태/데이터 계약

- 상태: **승인** (2026-12-25 — 사용자 전체 승인)
- 작성: OpenCode
- 관련: PLAN.md §4, §5, §6, TASKS.md 이관 메모

## 배경

보호 정책·상태 판단은 AI가 아니라 결정론적 서버 코드가 수행해야 한다
(PLAN.md §8.3, AGENTS.md). D1은 스키마/계약을, D2는 집행 로직을 구현하지만,
불변식은 지금 고정해 둔다. 이 ADR의 위반이 코드 작성 중 발견되면 코드보다
ADR 수정(개정)을 먼저 기록한다.

## 결정 — 불변식

1. **결정론적 Core**: 정책 판정·상태 전이·digest 계산은 `packages/core`의
   순수 함수/DB 트랜잭션 코드. MCP/HTTP 계층은 변환만 담당. AI 출력이나
   프롬프트로 상태를 변경하지 않는다.
2. **노출 범위**: Agent(MCP) 도구는 위임 조회, 요청 등록, 결과 조회만
   제공한다(PLAN.md §6.1). 정책 변경, 검토 ACK, veto, 최종 실행, SMTP
   자격증명은 Agent가 접근할 수 없다. Owner API는 Agent 토큰을 거부한다
   (별도 로그인/role/CSRF 보호 — PLAN.md §6.2).
3. **소유권 격리**: 모든 쿼리에 인증된 connection/principal 범위를 적용한다.
   ID만 안다는 이유로 타인 자료를 읽을 수 없다(RS-T12).
4. **멱등성**: idempotency key는 connection_id와 함께 UNIQUE.
   동일 key + 동일 요청 → 동일 ID 반환, payload가 다르면 409
   (PLAN.md §4.4, RS-T11).
5. **digest 바인딩**: 정책 판정 입력(행위, 대상, fixture digest, 위임 버전,
   요청 ID, 만료)을 canonical JSON(JCS) 기반 SHA-256으로 계산해
   `requests.action_hash`에 바인딩한다. 서버와 Witness는 같은 스키마로
   digest를 검증한다(D3). 서명에는 용도 구분 도메인과 instance ID를 포함.
6. **fixture 불변**: 자료 분류와 대상은 Agent 입력이 아니라 서버 등록
   fixture 메타데이터에서 도출한다. 자유 입력 payload로 L3를 L2로 강등할
   수 없다(RS-T10).
7. **잠금 순서와 원자성** (D2 집행 시): delegation row → request row 순서로
   잠그고 권한·만료·veto·검토시간·digest·수신처를 재검증한다.
   smtp_deliveries의 request_id UNIQUE + READY→SENDING 조건부 변경으로
   단일 발송권을 한 트랜잭션에서 확정한다(PLAN.md §5.2).
8. **상태 전이**: PLAN.md §5.2 stateDiagram을 core 상태 머신으로 1:1 구현.
   DENIED/VETOED/REVOKED/EXPIRED/FAILED/DELIVERY_UNKNOWN은 종단 상태.
   SENDING 이후 SMTP 분산 트랜잭션 없음 — 자동 시도 최대 1회, 정확히 한 번
   배달 보장은 주장하지 않는다.
9. **감사**: audit_events는 prev_digest 체인. 단 "해시 체인만으로 운영자의
   전체 기록 재작성이 방지된다고 주장하지 않는다"는 한계를 문서로 유지
   (PLAN.md §5.2).
10. **로그 원칙**: 인증 값·비밀·토큰 전문 로그 금지, 세션 ID는 축약(8자리),
    에러는 name+축약 message만(D0 apps/api/src/log.ts 규칙을 core/contracts로 확장).

## D1 산출물 매핑

| PLAN.md §5.1 테이블 | D1 | 비고 |
|---|---|---|
| principals, agent_connections, intents, delegations, fixtures, requests, audit_events | migration 작성 | 스키마만 — 집행 로직은 D2 |
| receipts, smtp_deliveries | D3 | |
| drafts | D2~D3 | |

- `packages/contracts`: API/MCP 공통 zod 스키마 단일 원천(PLAN.md §8).
- 권한 차단 시험(RS-T12 preview): Agent 토큰으로 Owner API/내부 경로
  접근 시 401/403/404, 상태 불변.
- idempotency 제약은 D1 스키마에 UNIQUE로 반영(집행 코드는 D2).

## 결과

- D2 정책 Core가 이 불변식 위반 없이 구현 가능하다.
- digest/JCS 정규화와 잠금 순서는 D3 Witness/SMTP 연동 시 재검증 대상.
- smoke/단위 테스트가 불변식 회귀를 잡도록 tests/unit에 계약 테스트를 추가.

## 대안

- **프롬프트/LLM 기반 정책 판단**: 거부 — PLAN.md 핵심 원칙 위반
  ("보호 정책과 상태 판단은 AI가 아니라 결정론적 서버 코드로").
- **해시 체인만 사용(Witness 독립 증거 생략)**: 거부 — D3 범위. 이 ADR은
  한계 문서화 의무만 남긴다.
- **State를 코드 상수로만 관리(DB 없음)**: 거부 — PLAN.md §5 영속 모델,
  재시작 안전성(RS-T14) 요건과 충돌.