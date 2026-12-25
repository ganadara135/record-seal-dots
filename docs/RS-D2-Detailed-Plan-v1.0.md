# RS-D2 세부 계획서 v1.0

- 상태: **작성 완료 — 사용자 승인 대기** (§9 결정 항목 1~5 승인 후 S1 착수)
- 작성: OpenCode (2026-12-26)
- 상위 문서: PLAN.md §4(시나리오)·§5(데이터/상태)·§6(인터페이스)·§9(RS-D2),
  docs/ADR-001-SCOPE.md, docs/ADR-002-AUTH.md, docs/ADR-003-ENFORCEMENT.md
- 하위 문서: TASKS.md (D2 세부 작업), PROGRESS.md
- 검토 방법: §9 "사용자 결정 항목"과 §10 "검토 체크리스트" 중점 확인

---

## 1. 목표 및 완료 조건

### 목표

D1이 놓은 토대(인증된 MCP, 영속 스키마, 고정 fixture, 계약, 권한 차단) 위에
**결정론적 집행 로직**을 얹는다: 위임 등록→정책 판정→요청 접수→상태 기록까지의
전 과정이 AI 개입 없이 서버 코드에서 이루어지고, 단위·통합 시험으로 증명한 상태
(RS-D2 게이트 = PLAN.md §9 "위임/정책 단위시험").

### 완료 조건

1. Owner API로 intent·delegation 등록/철회가 동작하고, Agent 토큰은 거부(403)
2. 위임 판정 Core가 결정론적으로 동작: 만료·철회·action 범위 초과·수신처
   불일치·fixture 미등록 → DENIED(사유 기록), 유효 → 등급 판정(L0~L3)
3. 등급이 **fixture 메타데이터**에서 도출됨 — Agent 입력으로 L3→L2 강등 불가(RS-T10)
4. idempotency 집행: 같은 key+같은 payload → 같은 request_id, payload 다르면 409(RS-T11)
5. L0/rs_list_test_contacts·L1/create_draft가 로컬 실행 완료(EXECUTED, drafts row)
6. L2/send_test_email+PUBLIC → READY(사전 기록), L3 → WAITING_ACK(사전 기록) —
   실행 인프라(Witness/SMTP)는 D3이므로 접수 상태까지만
7. 소유권 격리: 연결 범위 밖 delegation/requests 접근 → 404, 상태 불변(RS-T12 확장)
8. 감사 체인: 모든 요청 상태 변화가 audit_events(prev_digest 체인)에 기록
9. 자동 시험 전부 green: typecheck 0, 단위(신규 포함), 통합(신규 포함), smoke
10. 시험 결과 docs/TEST-REPORT-D2.md에 기록 (로컬 판정 — dots 실측은 D3~D5)

### 명시적 비목표 (D3 이후)

- Witness ACK·검토시간(review window)·veto·철회에 따른 진행 중 요청 상태 전이 → D3
- SMTP Executor·SENDING→EXECUTED/FAILED/DELIVERY_UNKNOWN·발송권 선점 → D3
- 만료/ACK 부재 sweep(대기 중 요청의 EXPIRED 전환 작업) → D3
- Owner/Agent Portal UI(브라우저 세션·CSRF) → D4
- 봉봉을 통한 L2/L3 실발송 시연 → D5

---

## 2. 기술 설계 결정 (요약)

| # | 결정 | 선택 | 근거 | 대안(거부) |
|---|---|---|---|---|
| D-1 | Owner API 시점 | **D2에서 구현** (bearer `rs.owner` 스코프, D1 가드 재사용) | 위임 등록 없이 정책 시험 불가. 세션/CSRF는 브라우저 Portal 문제 → D4 | D2는 SQL 시드만(시험 현실성 떨어짐) |
| D-2 | 행위 타입 확장 | `list_test_contacts`(L0), `create_draft`(L1), `send_test_email`(L2/L3) 3종 | PLAN §4.1 allowed_actions 예시와 일치. contracts의 "D2/D3에서 확장" 주석 반영 | send_test_email 1종 유지(L0/L1 실증 불가) |
| D-3 | 등급 판정 규칙 | `create_draft`→L1, `send_test_email`+PUBLIC→L2, `send_test_email`+RESTRICTED_FIXTURE→L3. L0는 rs_list_test_contacts 도구(요청 행 없음) | PLAN §4.2 표 1:1. 분류는 fixtures 행의 data_classification에서만 도출(ADR-003 불변식 6) | Agent 입력 classification 수용(강등 공격 — 거부) |
| D-4 | 수신처 형태 | `delegations.allowed_recipient` 단일 TEXT 유지, 계약 출력은 배열 1건으로 래핑 | PLAN §4.1 "초기 명시적 단일 수신처". 스키마 변경 없음 | 다중 컬럼(범위 확장 불요, D2 과설계) |
| D-5 | 스냅샷 hash | `action_hash` = SHA-256(canonicalJson({action_type, target, fixture_digest, policy_version, delegation_id, request_id, expires_at})) — request_id는 앱에서 UUID 선발급 | ADR-003 불변식 5(요청 ID·만료 바인딩). INSERT 후 불변 | hash에 request_id 제외(바인딩 요건 미충족) |
| D-6 | 멱등 비교 해시 | migration 003으로 `requests.input_hash` 추가 = SHA-256(canonicalJson({delegation_id, action_type, recipient, fixture_id})) — payload만 | action_hash는 request_id 포함이라 재전송 비교에 사용 불가(다른 행의 hash와 필연 불일치). 비교는 payload 해시로 | action_hash로 비교(설계 오류), 비교 컬럼 없이 원본 필드 나열 조회(인덱스/일관성 불리) |
| D-7 | 정책 버전 | 상수 `rs-policy-v1` (packages/core). 등록 시 delegations.policy_version에 기록, 요청에 복사. 판정 시 현재 버전과 다면 DENIED | PLAN §4.1 "고정 정책 v1. 사용자 승인 없이 완화 불가" | env 주입(우회 가능성) |
| D-8 | 스코핑 실패 vs 정책 실패 | delegation이 연결 범위 밖/미존재 → **404**(행 미생성, 존재 비노출). 범위 내인데 정책 위반(만료·철회·action/수신처/fixture 불일치) → **DENIED 행 + 사유** | RS-T12(타인 자료 404)와 RS-T07(거부 기록) 동시 충족. 불필요 행 방지 | 전부 DENIED 행(열거 공격면 확대) |
| D-9 | 요청 만료 시각 | `requests.expires_at` = 위임의 `expires_at` (요청은 위임보다 오래 살 수 없음) | PLAN §4.3 "요청 자체의 만료 시각" 바인딩. 별도 TTL 설정 불요 | 고정 30분 TTL(위임 만료와 이중 관리) |
| D-10 | 감사 이벤트 범위 | audit_events는 request 단위만(D1 스키마 유지 — request_id NOT NULL). 위임 등록/철회는 구조화 로그 + revoked_at 필드로 감사 | 스키마 변경 없이 D2 게이트 충족. Portal(D4)에서 보강 | audit_events에 delegation 이벤트 추가(스키마 변경 — 불요) |
| D-11 | 잠금 순서 | 요청 생성 트랜잭션: `SELECT ... FOR UPDATE`로 delegation 행 선잠금 → 검증 → request INSERT (ADR-003 불변식 7의 delegation→request 순서 준비) | D3의 발송권 선점과 동일 잠금 규율로 일관성 | 락 없이 INSERT(경합 시 판정/상태 불일치) |

---

## 3. 범위 경계 (D2 ↔ D3)

| 기능 | D2 | D3 |
|---|---|---|
| intent/delegation 등록·철회(필드) | ✅ | — |
| 위임 유효성 판정(만료·철회·action·수신처·fixture) | ✅ | — |
| 등급 판정 L0~L3 + action_hash 스냅샷 | ✅ | — |
| idempotency 집행(같은 ID/409) | ✅ | — |
| L0 목록 조회, L1 초안 저장(EXECUTED) | ✅ | — |
| L2 사전기록→READY, L3 사전기록→WAITING_ACK | ✅ (접수·기록까지) | 실행(선점→SENDING→EXECUTED) |
| Witness ACK·review_until·veto | ✗ (WAITING_ACK에서 대기) | ✅ |
| 진행 중 요청의 REVOKED/EXPIRED 전이(sweep) | ✗ (접수 시점 판정만) | ✅ |
| drafts 테이블 | ✅ (L1 실행) | — |
| receipts·smtp_deliveries 테이블 | ✗ | ✅ (migration 004) |
| Owner API (intents/delegations/revoke/requests 조회) | ✅ | veto 핸들러 완성 |
| Owner veto | ✗ (501 유지) | ✅ |

---

## 4. 상세 설계

### 4.1 packages/core — policy.ts (신규, 순수 함수)

```
evaluateRequest(input): {
  outcome: "ALLOW" | "DENY",
  level?: ProtectionLevel,          // ALLOW일 때
  denyReason?: string,               // DENY일 때 (기계 판독 코드 + 한글 설명)
}
```

입력(모두 서버 측 조회 결과 — Agent 원문 아님):
- action_type, recipient, fixture {id, data_classification, digest} | null
- delegation {action_set, allowed_recipient, policy_version, expires_at,
  revoked_at, max_actions(참고만 — 집행은 D3)}
- now (주입 — 단위시험 결정론 확보)

판정 순서(결정론적, 첫 실패에서 DENY):
1. policy_version 불일치 → DENY `policy_version_mismatch`
2. revoked_at ≠ null → DENY `delegation_revoked`
3. expires_at ≤ now → DENY `delegation_expired`
4. action_type ∉ action_set → DENY `action_not_allowed`
5. send_test_email이고 recipient ≠ allowed_recipient → DENY `recipient_not_allowed`
6. send_test_email이고 fixture 없음(미등록) → DENY `fixture_unknown`
   (fixture 존재 조회는 db 계층이 수행 — core는 결과만 받음)
7. 등급 판정: create_draft→L1 / send_test_email+PUBLIC→L2 /
   send_test_email+RESTRICTED_FIXTURE→L3

부가 export:
- `POLICY_VERSION = "rs-policy-v1"`
- `computeActionHash(fields)` — D-5 스키마 (digestOf 재사용)
- `computeInputHash(fields)` — D-6 스키마
- `DENY_REASONS` 상수 집합 (계약 노출 — rs_request_action DENIED 응답 message의 근거)

### 4.2 DB migration 003

```sql
-- requests: 멱등 payload 비교용 해시 (D-6)
ALTER TABLE requests ADD COLUMN input_hash TEXT;
-- (기존 행 없음 — D1은 스키마만, 집행 없음. NOT NULL은 신규 INSERT 경로부터 강제)

-- drafts: L1 초안 (PLAN §5.1 — request_id UNIQUE)
CREATE TABLE drafts (
  request_id  UUID PRIMARY KEY REFERENCES requests (id),
  fixture_id  TEXT NOT NULL REFERENCES fixtures (id),
  content_ref TEXT NOT NULL,          -- 초안 내용 참조 (fixture seeded_content 직접 참조)
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
```

 Down: drafts DROP → requests.input_hash DROP.
 fixture 내용 변경 금지 원칙 유지(002 주석 준용).

### 4.3 db 계층 (apps/api/src/db/) — repositories.ts (신규)

- `IntentRepo`: create(principal_id, description) / getOwned
- `DelegationRepo`: create(...), revoke(id, principal 범위), findForConnection(id, connectionId)
  (스코핑 포함 조회 — D-8), listActiveByConnection(connectionId)
- `RequestRepo`: insert(선발급 UUID 포함 전체 행), findByConnectionAndKey,
  findOwnedById(id, connectionId), updateStatus(조건부: 현재 상태 검증 후 전이 —
  core assertTransition 재사용)
- `DraftRepo`: insert(request_id, fixture_id, content_ref)
- `AuditRepo`: append(request_id, event_type, actor, payload) — prev_digest는
  해당 request의 직전 이벤트 digest 조회 후 chain (genesis: prev_digest NULL,
  digest = SHA-256(canonicalJson({event_id, request_id, event_type, actor,
  occurred_at, payload})))
- `createRequestFlow`(트랜잭션): D-11 잠금 순서로 위임 락 → 판정(core 호출) →
  분기:
  - DENY → requests INSERT(DENIED) + audit `request_denied`(payload: denyReason)
  - L1 → requests INSERT(RECEIVED) → READY → drafts INSERT → EXECUTED +
    audit `draft_executed` (단일 트랜잭션 내 3단계 — 상태 전이는 core 검증 통과)
  - L2 → requests INSERT(READY, review_until NULL) + audit `pre_recorded`
  - L3 → requests INSERT(WAITING_ACK, review_until NULL) + audit `pre_recorded`
  멱등: UNIQUE 위반(23505) 시 findByConnectionAndKey → input_hash 동일하면
  기존 행 반환(replay), 다르면 409 매핑.
- event_type 집합(D2): `request_denied`, `pre_recorded`, `draft_executed`,
  `status_changed`(이후 단계용)

### 4.4 Owner API (routes/owner.ts — 신규, stubs.ts에서 이관)

D1 가드(`rs.owner` 스코프 preHandler) 재사용. 핸들러:

| 경로 | 동작 |
|---|---|
| POST /api/owner/intents | body {description} → intents INSERT, {intent_id, version} |
| POST /api/owner/delegations | body 계약(rest.ts) 검증 → 위임 expires_at = now + valid_until_minutes 환산, policy_version=rs-policy-v1 기록 → {delegation_id, expires_at, revoked:false} |
| POST /api/owner/delegations/:id/revoke | 본인 principal 범위 내 위임만 revoked_at=now → {delegation_id, revoked:true}. 범위 밖 → 404 |
| GET /api/owner/requests | 본인 principal의 요청 요약 목록(RequestSummarySchema) + 상태 |
| POST /api/owner/requests/:id/veto | **501 유지** (D3) |

principal 매핑: 토큰 sub → principals(auth_subject) → principal_id.
미등록 subject면 principals에 자동 생성(role=owner) — D1 verifier의 principal
매핑 확장(기존 agent 자동매핑 패턴과 동일 규칙).

### 4.5 Agent REST (routes/agent.ts — 신규)

| 경로 | 스코프 | 동작 |
|---|---|---|
| GET /api/agent/delegations | rs.tools.read | 연결의 활성 위임 목록(contract 출력) |
| POST /api/agent/requests | rs.tools.write | body = rs_request_action 계약과 동일 → createRequestFlow → 응답 |
| GET /api/agent/requests/:id | rs.tools.read | 소유(connection) 검증 → 없으면 404 |

### 4.6 MCP 도구 4종 등록 (tools.ts 확장)

contracts의 contract-only 4종을 active로 전환(레지스트리 status 갱신):

| 도구 | kind/annotation | 스코프 | 동작 |
|---|---|---|---|
| rs_get_scope | read (readOnlyHint) | rs.tools.read | 연결 위임 요약 목록 |
| rs_list_test_contacts | read | rs.tools.read | delegation_id 스코핑 조회 → action_set에 list_test_contacts 포함+유효한 위임이면 [allowed_recipient], 아니면 에러. **요청 행 없음 — 최소 운영 로그만**(PLAN §4.2 L0) |
| rs_request_action | write (readOnlyHint:false, destructiveHint:false, idempotentHint:true) | rs.tools.write | createRequestFlow. DENIED면 isError 결과 + status/message에 사유. 도구 설명에 "요청만 등록하며 실행하지 않음, 단일 허용 수신처·고정 fixture만 가능" 문구 포함(PLAN §6.1) |
| rs_get_request_status | read | rs.tools.read | 소유 검증 → 상태/level/review_until(null — D3)/executed_at/message. WAITING_ACK·READY를 "완료"로 안내하지 않는 문구(PLAN §6.1) |

호출 로그(mcp_call_log)는 기존 패턴 유지(session 8자리 축약, 토큰 미포함).

### 4.7 응답 message 규칙 (상태 안내 진실성 — PLAN §6.1)

- EXECUTED(L1): "초안이 저장되었습니다 (draft)."
- READY(L2): "발송 요청이 기록되었습니다. 실행 인프라(D3) 연결 후 발송됩니다. 발송 성공을 의미하지 않습니다."
- WAITING_ACK(L3): "요청이 접수되었습니다. 독립 확인( Witness — D3) 및 검토 대기 중입니다."
- DENIED: "거부됨: <denyReason 한글 설명>. 사유 코드는 <code>."
- 멱등 replay: "동일 요청이 접수되어 있습니다 (idempotent replay). request_id 동일."

---

## 5. 저장소 구조 변화 (D2 후)

```text
packages/core/src/
  policy.ts          (신규 — evaluateRequest, 해시 2종, DENY_REASONS)
  state-machine.ts   (기존 — 조건부 전이 검증에 재사용)
  canonical.ts digest.ts (기존)
packages/contracts/src/
  states.ts          (ActionType 3종으로 확장)
  mcp-tools.ts       (레지스트리 status 전환, message 규칙 상수)
  rest.ts            (변경 없음 — 계약 재사용)
apps/api/src/
  db/repositories.ts (신규 — Repo 5종 + createRequestFlow)
  routes/owner.ts    (신규)
  routes/agent.ts    (신규)
  routes/stubs.ts    (owner veto만 501로 잔류)
  tools.ts           (MCP 도구 4종 추가)
  mcp.ts             (도구 등록 와이어링)
db/migrations/
  003_drafts_input_hash.sql (신규)
tests/
  unit (packages/core/tests/policy.test.mjs 신규)
  integration (tests/integration/delegation.test.mjs 신규 — RS-T03/07/10/11/12)
  smoke.mjs          (flow 모드 추가 — 위임 등록→요청→상태 조회 end-to-end)
```

---

## 6. 단계 분할 (각 단계 끝: 게이트 통과 → 커밋)

| 단계 | 내용 | 게이트 |
|---|---|---|
| S1 | contracts 확장(ActionType 3종) + core/policy.ts + 단위시험(등급 매트릭스 전 조합, DENY 사유 7종, 해시 고정 벡터, 만료 경계) | typecheck 0, 단위 green |
| S2 | migration 003 + repositories(Repo 5종·audit 체인·createRequestFlow) + Owner API + 통합시험(위임 등록/철회/스코핑, Owner 404 경계) | typecheck 0, 단위+통합 green |
| S3 | Agent REST 3종 + MCP 도구 4종 등록 + 멱등 집행 + 통합시험(RS-T03 L0/L1, RS-T10, RS-T11, RS-T12 확장, L2/L3 접수 상태) | typecheck 0, 단위+통합 green |
| S4 | smoke flow 모드 + 전체 게이트 재실행 + TEST-REPORT-D2 + TASKS/PROGRESS 갱신 | smoke green, 문서 커밋 |

각 단계 커밋: 한글 Conventional Commits, 관련 파일만 스테이징, CJK 잔존어 스캔
(`[\x{4E00}-\x{9FFF}\x{3040}-\x{30FF}\x{0400}-\x{04FF}]` — `×` U+00D7 예외),
UTF-8 BOM 없음 + LF.

---

## 7. 시험 계획 (D2 게이트 = "위임/정책 단위시험")

### 단위 (packages/core/tests/policy.test.mjs)

- 등급 매트릭스: create_draft→L1, send_test_email×{PUBLIC, RESTRICTED_FIXTURE}→{L2, L3}
- DENY 7종 각 1건+ (policy_version, revoked, expired, action_not_allowed,
  recipient_not_allowed, fixture_unknown — 경계: expires_at == now → DENY)
- 해시 고정 벡터: computeActionHash/computeInputHash 결과 스냅샷 (회귀 방지)
- 상태 머신 연동: 전이표 위반 케이스는 D1 그대로(28 단위 중 state-machine 유지)

### 통합 (tests/integration/delegation.test.mjs — 컨테이너 네트워크 내 실행)

- RS-T03: L0 목록(허용 수신처만) / L1 초안(EXECUTED + drafts row + audit 2건)
- RS-T07: 만료 위임→DENIED, action 범위 초과→DENIED, 수신처 불일치→DENIED,
  발송권·SMTP 호출 0건(D3 전이므로 자명 — 행 상태만 검증)
- RS-T10: classification 위조 시도(Agent 입력에 classification 필드 — 계약상
  존재 안 함 → zod 거부), 미등록 fixture_id→DENIED, level은 fixture 행에서만
- RS-T11: 동일 key+payload 2회 → 동일 request_id, row 1건 / payload 변경 → 409 /
  DENIED 재전송 → 동일 DENIED 행 반환
- RS-T12 확장: agent 토큰 → owner 경로 403(D1 유지), 연결 A의 토큰으로 연결 B의
  delegation/requests → 404, 존재 비노출(에러 본문에 타인 데이터 흔적 없음)
- L2/L3 접수: READY/WAITING_ACK + audit pre_recorded + review_until NULL +
  action_hash 재계산 일치(독립 검증 스크립트)
- 위임 철회 후 신규 요청 → DENIED (진행 중 전이는 D3 — 접수 시점 판정만 검증)

### smoke (tests/smoke.mjs flow 모드)

기존 auth 모드(30 checks) 유지 + flow 모드 추가:
owner 토큰으로 intent→delegation 등록 → agent 토큰으로 rs_get_scope 확인 →
create_draft 요청 → EXECUTED → send_test_email(PUBLIC) → READY →
send_test_email(RESTRICTED) → WAITING_ACK → 멱등 재전송 → 동일 ID.
(터널 불필요 — 로컬/컨테이너 네트워크 대상)

### D2에서 하지 않는 시험 (D3 이관)

RS-T04(T05 SMTP 접수), T06(veto), T08(진행 중 철회), T09(Witness), T13(경합),
T14(재시작/중복 worker), T15(독립 증거), T17~T21 — 전부 실행 인프라 필요.

---

## 8. 리스크 및 대응

| 리스크 | 대응 |
|---|---|
| 멱등 23505 처리 경합(동시 동일 key) | UNIQUE 위반 캐치 → 재조회 패턴(트랜잭션 밖 재시도 1회). 409/재사용 판단은 input_hash 비교로 결정론적 |
| audit 체인 동시 append 경합 | 단일 인스턴스 + 요청 단위 트랜잭션 직렬화(D2 범위). D3 Worker 도입 시 prev_digest 조회를 트랜잭션 안으로 흡수 |
| Keycloak principal 매핑 확장 실수 | D1 agent 자동매핑 패턴 복제 + 통합시험에서 owner 토큰→principals row 확인 |
| MCP 도구 annotation 실측 불일치 | D1에서 ChatGPT가 readOnlyHint 반영 확인(쓰기 승인 UI 관측) — 등록 후 tools/list 응답 스냅샷을 TEST-REPORT에 기록 |
| smoke flow 모드의 시간 의존(만료 경계) | 단위시험은 now 주입, 통합은 expires_at = now+60s 여유로 결정론 확보 |

---

## 9. 사용자 결정 항목 (승인 대기)

1. **Owner API를 D2에서 구현** — bearer `rs.owner` 스코프(D1 가드 재사용),
   브라우저 세션/CSRF는 D4 Portal. (stub 주석의 "owner → D4"는 UI 기준이며,
   REST 핸들러는 D2로 당기는 것을 제안)
2. **migration 003** — `requests.input_hash` 추가 + `drafts` 테이블.
   receipts/smtp_deliveries는 D3(004)로 연기.
3. **L2/L3는 접수·사전기록까지만** — READY/WAITING_ACK에서 대기, 실행(Witness/
   SMTP)은 D3. 상태 응답은 "발송 성공 아님"을 명시(진실성 원칙).
4. **스코핑 실패 404 / 정책 실패 DENIED 행** 이원화 (D-8).
5. **ActionType 3종 확장** — list_test_contacts·create_draft·send_test_email
   (rs_request_action은 create_draft/send_test_email만 수용 — L0는 전용 읽기
   도구, PLAN §6.1).

## 10. 검토 체크리스트

- [ ] §2 결정 테이블 (D-1~D-11) 중 이견 항목
- [ ] §3 범위 경계 — D2/D3 분할에 빠진 항목 없는지
- [ ] §4.1 DENY 사유 7종 — 누락/과도 여부
- [ ] §7 시험 계획 — D2 게이트로 충분한지 (D3 이관 시험 목록 포함)
- [ ] §9 결정 항목 1~5 승인/수정

---

## 부록 A. PLAN.md 역참조

| PLAN 절 | D2 반영 |
|---|---|
| §4.1 위임 등록 표 | delegations 스키마(D1) + 등록 API(§4.4) + policy_version 상수 |
| §4.2 보호 수준 표 | 등급 판정(§4.1) — L0 도구/L1 실행/L2·L3 접수 |
| §4.4 오류 사례 | 멱등(409), 변경 불가(신규 요청만 — 같은 ID 대상 교체 경로 없음), 만료 DENY |
| §5.1 스키마 | drafts 추가(003), input_hash 추가(003 — ADR-003 불변식 4 집행 보조) |
| §5.2 상태 전이 | D2 사용 전이: RECEIVED→DENIED/READY, READY→EXECUTED(L1). 나머지 진행 중 전이는 D3 |
| §6.1 도구 계약 | 4종 등록 + annotation + message 규칙(§4.7) |
| §6.2 REST 표 | agent 3종 + owner 4종 구현, veto 501 유지 |
| §11.1 매트릭스 | RS-T03/T07/T10/T11/T12 (D2 범위), 나머지 D3~D5 |