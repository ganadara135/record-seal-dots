# ADR-001: RS-D1 범위 및 저장소 구조

- 상태: **승인** (2026-12-25 — 사용자 결정 항목 1~5 전체 승인)
- 작성: OpenCode (RS-D0 개발 이력: PROGRESS.md)
- 관련: PLAN.md §3.2, §8.1, §9, TASKS.md

## 배경

RS-D0는 경로 A(커스텀 MCP Plugin → 봉봉)의 연결과 쓰기/조회를 실증했다(PASS,
docs/TEST-REPORT-D0.md). RS-D1의 완료 조건은 PLAN.md §9대로 "로컬 기동·권한
차단 시험"이다. PLAN.md가 전체 범위를 정의하므로, 이 ADR은 D1의 포기와
이관 경계를 고정한다.

## 결정

### 포함 (D1)

1. **저장소 구조 재편** — PLAN.md §8.1 monorepo 레이아웃으로 전환:
   - `apps/api` (HTTP + MCP adapter), `packages/core` (정책/상태 — D2까지
     스키마와 순수 함수만), `packages/contracts` (API/MCP 공통 zod 스키마),
     `db/migrations`, `tests/`, `docs/` 유지, `tools/` 유지.
   - D0 코드는 `apps/api`로 이동. 이동 후 기존 smoke(27 checks)와 단위
     테스트가 모두 통과해야 한다(동작 보존).
2. **PostgreSQL 16 + SQL migration** — PLAN.md §5.1 최소 관계 모델을 D1
   스키마로 채택: principals, agent_connections, intents, delegations,
   fixtures, requests, audit_events. receipts/smtp_deliveries/drafts는
   D2~D3에서 추가. D0의 node:sqlite는 probe 잔재로 유지하지 않고 제거
   (시험 스크립트는 compose DB 대상으로 전환).
3. **OAuth/OIDC 도입** — ADR-002 참조. `/mcp`는 인증 필수로 전환
   (인증 없는 write 금지 — PLAN.md §8).
4. **고정 fixture 시스템** — 서버에 등록된 fixture 메타데이터만 신뢰하고
   Agent에 노출. 자료 분류는 fixture 메타데이터에서 도출하며 Agent 자유
   입력으로 분류를 바꿀 수 없다(PLAN.md §4.2). 비민감 데이터만.
5. **API 계약** — PLAN.md §6.2 REST 표와 §6.1 MCP 도구 계약의 D1 분
   (읽기 도구 + 상태 조회). rs_request_action의 위임 기반 쓰기는 D2.

### 제외 (명시적으로 나중 단계)

| 항목 | 단계 |
|---|---|
| L0~L3 정책 Core 전체, idempotency 집행 | D2 |
| Witness ACK, 상태 전이 완성, veto/철회, Gmail SMTP Executor | D3 |
| Owner/Agent Portal UI | D4 |
| 실제 SMTP 실발송, 봉봉 L3 시연 | D5 |
| 블록체인 anchoring, DID/VC | 후속(E1+) |
| 프로덕션급 OAuth 강화(HA, 외부 IdP) | 실증 종료 후 별도 |

### D0 잔재 처리

- `rs_ping` / `rs_create_test_record` / `rs_get_test_record`: **유지**.
  인증 도입 후 연결 재시험(도구 발견, read/write 왕복)용 probe로 쓸 가치가
  있다. 단 `/mcp`는 인증 필수화하므로 ChatGPT 플러그인 재등록이 필요하다.
- `test_records` 테이블: **probe 테이블로 유지**(운영 스키마와 분리).
  fixture/요청 데이터는 D1 새 스키마가 담당.
- no-auth 공개 패턴: **폐기**. 터널 재기동 시 OAuth 경유로만 노출.

## 결과

- ChatGPT 플러그인 재등록 + 봉봉 연결 재확인(RS-T01/T02 재시험)이 D1
  완료 조건에 추가된다.
- Keycloak 컨테이너가 compose에 추가된다(메모리 약 0.5~1GB 증가, ADR-002).
- 구조 재편은 커밋 단계를 나눈다: 이동 → 빌드/시험 통과 → DB 도입 → 인증.
  각 단계에서 typecheck/unit/smoke 0 오류를 유지한다.

## 대안

- **D0 평면 구조 유지 + 점진 추가**: 거부 — §8.1이 core/contracts 분리를
  요구하며, D2 이후 정책-Core와 HTTP 계층 결합 위험이 커진다.
- **SQLite 유지**: 거부 — PLAN.md §8(PostgreSQL 16 + SQL migration),
  D2 이상의 다중 서비스/트랜잭션 요건과 맞지 않는다.
- **모노레포 분리(별도 패키지 저장소)**: 거부 — 1인 개발·PoC 단계에서
  저장소 분리는 오버헤드가 크다. §8.1이 단일 저장소 구조.