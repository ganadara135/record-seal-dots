# RS-D2 연결·정책 시험 보고서 (TEST-REPORT-D2)

- 목적: 위임 등록 → 결정론적 정책 판정 → 요청 접수 → 상태 기록의 **집행 로직**
  검증 (RS-D2 게이트 = PLAN.md §9 "위임/정책 단위시험")
- 시험 시각: **2026-12-25 17:20–17:50 UTC** (로컬 Docker 스택)
- 환경: 로컬 Docker(api / keycloak 26.5 / postgres 16) — **터널 미기동(외부 노출 0)**,
  Keycloak realm `rs-d0`, rs-test-client 서비스 계정(단일 principal)
- 커밋: c6d4780(S1) → e9ff63e(S2) → 11c359a(S3) → 본 보고서 커밋(S4)
- 검증 방식: 서버 측 자동 시험(단위/통합/smoke) + 감사 체인·스냅샷 독립 검증
  도구(`tools/d2-verify.mjs`)

> **판정 성격**: RS-D2는 로컬 게이트 단계다. 봉봉/ChatGPT 실측은 D3~D5 범위이며
> 이 보고서의 PASS는 "로컬 결정론적 집행 검증"을 의미한다(PLAN.md §11.4 규칙 —
> dots 연동 미확인 상태를 전체 실증 합격으로 표기하지 않는다).

---

## 요약 표

| 시험 ID | 항목 | 판정 | 근거 |
|---|---|---|---|
| RS-T03 | L0 목록 + L1 초안 (로컬) | **PASS** | delegation.test D-7, mcp-tools M-3/M-4, smoke flow |
| RS-T07 | 위임 만료·범위 초과 거부 | **PASS(부분)** | DENY 3종 통합+단위; 만료 경계는 단위만(주석 참조) |
| RS-T10 | 분류 위조·payload 변경 | **PASS** | 등급은 fixture 메타데이터 전용, 미등록 fixture DENY, 스냅샷 재계산 일치 |
| RS-T11 | 멱등 중복 호출 | **PASS** | replay 동일 ID / payload 변경 409 / DENIED 재전송 거부 재현 |
| RS-T12 | 경로·소유권 접근 차단 | **PASS(확장)** | 역할 격리 403, 스코핑 404, 도구별 스코프 isError; 두 principal 격리는 D4 이관 |
| (추가) | L2/L3 접수·사전기록 상태 | **PASS** | READY/WAITING_ACK + audit pre_recorded + review_until null |
| (추가) | 감사 체인 무결성 | **PASS** | d2-verify: prev_digest 연결 + digest 재계산 일치 ×3 |

로컬 게이트 최종: **typecheck 0, 단위 49/49, 통합 48/48, smoke 48/48, d2-verify VERIFY_OK ×3**.

---

## 증거 상세

### 1. 단위시험 (packages/*/tests, apps/api/tests/unit) — 49건

- core policy 20건: 등급 매트릭스(L0~L3), DENY 6종 각 1건+, 만료 경계
  (expires_at==now → DENY, +1ms → ALLOW), 판정 순서 결정론(중복 위반 시 첫 실패),
  해시 고정 벡터 2종(독립 계산 교차 검증), 키 정렬 안정성, 필드 민감도
- contracts 8건: 상태/등급/행위 enum 정합, rs_request_action L0 미수용,
  MCP 레지스트리 7종 active
- api 8건: D1 유지(config/label/uuid)

### 2. 통합시험 (tests/integration) — 48건

- db.test 9건 + auth.test 9건: D1 회귀 유지(I-5/I-5b는 501 스터브 → 200 구현으로 갱신)
- delegation.test 20건 (REST 경로):
  - 연결 lazy 생성, 위임 등록/스코핑 404(intent·connection), 철회 멱등,
    L1 EXECUTED(executed_at=audit 파생), L2 READY(발송 성공 아님 message),
    L3 WAITING_ACK, 멱등 replay/409, DENY 3종(action/recipient/fixture)+
    DENIED 재전송 거부 재현, 스코핑 404, 역할 격리 403, owner 목록 level nullable,
    veto 501(D3 유지)
  - **반복 실행 안전성**: 상대 검증(직전 등록분 포함)으로 2회 연속 20/20
- mcp-tools.test 10건 (SDK 클라이언트 실제 세션 흐름 — ChatGPT 커넥터와 동일 경로):
  - tools/list 7종+annotation, rs_get_scope 상대 검증, L0 게이트(action_not_allowed/
    not_found/invalid_request), L1/L2/L3 접수, 멱등, DENIED, **read 전용 토큰 →
    rs_request_action insufficient_scope**(도구별 스코프 검사), 상태 조회

### 3. smoke (tests/smoke.mjs) — 48 checks

기존 35건(도구 7종+annotation 8건 포함) + **RS-D2 flow 13건**:
위임 등록 → rs_get_scope → L0 수신처 → L1 EXECUTED → L2 READY → 멱등 replay →
L3 WAITING_ACK → DENIED 사유 코드 → 상태 조회 → 철회 → 목록 제외.
flow가 출력한 request_id로 d2-verify 독립 검증 수행(아래).

### 4. 독립 검증 (tools/d2-verify.mjs) — flow 요청 3건 VERIFY_OK

```text
L2 4f1abb45…: status=READY    action_hash 재계산 일치 / 만료==위임 만료(D-9) /
              audit 1건(pre_recorded) 체인 연결 + digest 재계산 일치
L3 48bebee0…: status=WAITING_ACK  동일 4건 PASS
DENY 44f3d81f…: status=DENIED level=null  동일 4건 PASS (request_denied 이벤트)
```

검증 항목: ① requests.action_hash 재계산 대조(스냅샷 7필드 — ADR-003 불변식 5),
② audit prev_digest 체인 + details(payload canonical) digest 재계산,
③ 요청 만료==위임 만료 바인딩(결정 D-9), ④ input_hash 형식.

---

## 한계 및 이관 (D3~D5)

| 항목 | 상태 | 이관 |
|---|---|---|
| 위임 만료 경계의 통합시험 | 단위시험만(expires_at==now→DENY 결정론 검증) — 통합 60초 대기 제외 | 선택(D3 sweep 도입 시) |
| 두 principal 간 격리 | rs-test-client 단일 서비스 계정(sub 동일)으로 재현 불가 — SQL 스코핑+404로 메커니즘 검증 | D4(rs-owner 서비스 계정 활성화 + Portal) |
| WAITING_ACK→REVIEW_WINDOW→READY, veto, REVOKED/EXPIRED 진행 중 전이 | 미구현(D2 범위 외 — 접수 시점 판정만) | D3(Witness+veto+sweep) |
| L2/L3 실행(발송권 선점→SENDING→EXECUTED/FAILED/DELIVERY_UNKNOWN) | 미구현 — READY/WAITING_ACK에서 대기, status message가 "발송 성공 아님"을 명시 | D3(SMTP Executor, 테스트 Double 우선) |
| receipts/smtp_deliveries 테이블 | 미생성 | D3(migration 004) |
| 봉봉/ChatGPT 실측(7종 도구 노출 확인 포함) | **미실행** — D2는 로컬 게이트 | D3~D5(터널 재기동 시, D1-CHATGPT-OAUTH-SETUP.md 절차) |
| 해시 체인의 한계 | 체인만으로 운영자 전체 기록 재작성 방지 불가 | 문서화 유지(PLAN §5.2, ADR-003 불변식 9) |

## 관측 사항

1. SDK 도구 핸들러의 `extra.authInfo`가 transport의 `req.auth`를 요청별로
   전달함 확인(streamableHttp → protocol) — 도구별 스코프 검사·신원 매핑의
   기반. ChatGPT 커넥터도 동일 경로를 타므로 D3~D5에서 재사용 가능.
2. contracts `.shape`을 registerTool inputSchema로 직접 사용 가능(SDK 1.32
   zod4 peer) — 스키마 단일 원천 유지.
3. `exactOptionalPropertyTypes` 환경에서 로그 헬퍼는 조건부 spread 필수
   (S3에서 4건 적발·수정 — 회귀 테스트로 재검증).
4. 멱등 재전송이 DENIED인 경우 200을 주면 level-non-null 출력 계약과 모순 —
   422 거부 재현으로 결정론 유지(동일 입력 → 동일 결과).
5. audit_events.details(003 추가)로 거부 사유/사전기록 payload 재열람·재계산
   가능 — PLAN §5.1 최소 모델 위 보강(PROGRESS 속기 18 기록).

## 최종 판정

**RS-D2 완료 (로컬 게이트 PASS)** — 위임/정책 단위시험 게이트 충족:
결정론적 판정 Core, 멱등 집행, 소유권 격리, 감사 체인, L0~L3 등급 판정,
L1 실행·L2/L3 접수가 자동 시험으로 검증됨.
다음: RS-D3(Witness ACK, 진행 중 상태 전이, veto/철회, Gmail SMTP Executor
테스트 Double) — 사용자 착수 승인 대기.