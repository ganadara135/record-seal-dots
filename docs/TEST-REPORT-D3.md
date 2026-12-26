# RS-D3 연결·실행 시험 보고서 (TEST-REPORT-D3)

- 목적: Witness 서명 ACK → 검토시간 → veto/철회 → 발송권 원자적 선점 →
  SMTP Executor(TEST_DOUBLE) → 발송 이력 → 독립 증거 대조의 **집행 검증**
  (RS-D3 게이트 = PLAN.md §9 "로컬 가짜 SMTP 시험, 자격증명 설정 확인,
  실행/차단/경쟁조건 통합시험")
- 시험 시각: **2026-12-26 00:00–01:30 UTC** (로컬 Docker 스택)
- 환경: 로컬 Docker(api / keycloak 26.5 / postgres 16 / **witness 26.5 독립
  컨테이너**) — **터널 미기동(외부 노출 0)**. Keycloak realm `rs-d0`
- 커밋: 9c4c903(S1) → 8e5328d(S2) → 85d69a2(S3) → bca9cb2(S4) → 본 보고서 커밋(S5)
- 검증 방식: 서버 측 자동 시험(단위/통합/smoke) + CLI 독립 대조
  (`tools/witness-verify.mjs`) + outbox .eml 캡처 검사

> **판정 성격**: RS-D3는 로컬 게이트 단계다. 실발송(Gmail SMTP 접수/수신
> 메일함 대조, RS-T21)은 D5·사용자 승인 절차 대상이며, 이 보고서의 PASS는
> "로컬 TEST_DOUBLE 집행 검증"을 의미한다(PLAN.md §11.4 규칙 유지 —
> dots 연동 미확인 상태를 전체 실증 합격으로 표기하지 않는다).

---

## 요약 표

| 시험 ID | 항목 | 판정 | 근거 |
|---|---|---|---|
| RS-T04 | L2 공개 fixture 실행 | **PASS** | T04: READY→claim→SENDING→EXECUTED, delivery accepted, outbox .eml (실제 Gmail 대조는 D5/T21) |
| RS-T05 | L3 정상 (ACK+60초) | **PASS** | T05-fast(파이프라인) + **T05-slow 권위 실측 65.4s** — 검토시간 60초 이상 경과 후 EXECUTED |
| RS-T06 | L3 veto | **PASS** | T13-a: REVIEW_WINDOW veto→VETOED, 발송권/SMTP 호출 0, 금지 감사 이벤트 부재 |
| RS-T08 | 대기 중 위임 철회 | **PASS** | T08: REVOKED + delivery 0 (ACK 경합 수렴 포함) |
| RS-T09 | Witness 장애/ACK 위조 | **PASS(부분)** | 위조=단위(서명 7면 거부)+EXPIRED 경로 통합; witness-down 수동 절차는 문서화(자동 정지 불가) |
| RS-T13 | 검토만료 직전 veto·동시 실행 | **PASS** | T13-a~d: veto-wins/claim-wins/too_late(SENDING)/invalid_state — 잠금순서+조건부 UPDATE 원자성 |
| RS-T14 | 재시작·중복 worker | **PASS(부분)** | stuck 회수(reaper→DELIVERY_UNKNOWN/worker_crash)+선점 배타(UNIQUE skip). 무상태 tick+조건부 전이라 재시작 안전(설계), 명시 재시작 시험은 생략 |
| RS-T15 | 독립 증거 대조 | **PASS** | T15: CLI VERIFY_OK → action_hash 변조 → VERIFY_FAIL 탐지 → 복원 → OK |
| RS-T18 | SMTP 게이트·실발송 비활성 | **PASS(부분)** | T18: GMAIL_SMTP+미활성→READY→FAILED(send_failed)+발송 0. 평문 fallback 금지(코드: secure/requireTLS). 실자격증명 실패 경로는 D5 환경 |
| RS-T19 | 응답 유실·Worker 중단 | **PASS** | T19: ambiguous→DELIVERY_UNKNOWN+재전송 0. crash→stuck 회수 경로(T14-stuck) |
| RS-T20 | 수신처 범위·헤더·fixture 위조 | **PASS** | T20: 단일 To/CC·BCC·첨부 없음/본문==fixture 정확 일치/Message-ID 고유 + T20-b: CRLF 인젝션→422(메시지 구성 미도달) |

로컬 게이트 최종: **typecheck 0, 단위 78/78, 통합 72건(70 pass+2 skip, 0 fail),
slow run 9/9(T05-slow 포함), smoke 51/51**.

---

## 증거 상세

### 1. 단위시험 — 78건

- core 52: 상태머신/canonical/digest/policy(D2) + **witness 13**(서명 위조
  7면 — signature·action_hash·witness_id·request_id·signed_at 변조, 타 키
  위조, 잘못된 PEM; canonical 도메인 분리; review window 4분면) +
  **message 6**(단일 to, 본문==fixture, CC/BCC 부재, 인젝션 거부)
- contracts 8, api 18: D1·D2 유지 + **transport 10**(팩토리 게이트 매트릭스
  5 — TEST_DOUBLE 기본/GMAIL 미활성 configError/자격증명 불완전 configError/
  활성 시 GmailTransport lazy; 결함주입 4 — reject/ambiguous/crash(무기록)/
  accept(outbox 캡처); CRLF target throw)

### 2. 통합시험 — 72건 (70 pass + 2 skip)

- db 9 + auth 9 + delegation 20(veto D-15: 200 VETOED+멱등으로 갱신) +
  mcp-tools 10 + witness 8(/tmp 모드 8/8, /work 모드 7+1skip)
- **l3-execution 9**: T04(L2 실행+delivery+outbox), T05-fast(L3→**실제
  witness ACK**→REVIEW_WINDOW(~60s)→fast-forward→EXECUTED+receipt
  action_hash 일치+audit 4종), T05-slow(권위 실측, skip 가드), T08(철회→
  REVOKED+발송 0), T09(만료→EXPIRED+발송 0), T14-stuck(10분 전 claimed_at
  주입→reaper→DELIVERY_UNKNOWN/worker_crash+재선점 0), T14-dup(delivery
  선주입→claim UNIQUE skip→READY 유지+이중 발송 0), T18(GMAIL 게이트→
  FAILED+send_failed 감사+delivery 0), T19(ambiguous→DELIVERY_UNKNOWN+
  attempted_at+재전송 0)
- **executor-gates 7**: T13-a(veto-wins — REVIEW_WINDOW veto→VETOED, 3초
  관측 발송 0, 금지 이벤트 delivery_claimed/send_* 부재), T13-b(EXECUTED
  후 veto→409 "회수할 수 없습니다"), T13-c(SENDING 주입→409), T13-d(DENIED
  veto→409 invalid_state), T15(CLI 3단계 대조), T20(.eml 구조 7단정),
  T20-b(인젝션 차단)

### 3. T05-slow 권위 실측 (RS_TEST_SLOW=1)

```text
✔ T05-slow: L3 실측 — 검토시간 60초 이상 경과 후 EXECUTED (65375ms)
  - review_until = ACK시각 + 60s(env RS_REVIEW_WINDOW_SECONDS 기본값)
  - fast-forward 없이 실제 대기: ACK→EXECUTED 경과 ≥ 60s 단정 통과
  - delivery accepted + audit 체인 pre_recorded→ack_received→
    review_passed→send_accepted 순서 확인
```

PLAN §11.2 정량 목표 "L3에서 ACK부터 최소 60초" 충족 (관측 65.4s = 60s
검토 + tick 지연).

### 4. smoke — 51 checks (실행 경로 확장)

기존 48 + **RS-D3 실행 경로 3건**: L2 worker 선점→EXECUTED(TEST_DOUBLE
접수), L3 witness ACK→REVIEW_WINDOW, review_until ISO 기록.

### 5. 독립 검증 CLI (witness-verify)

T15에서 3단계 실행: 정상 VERIFY_OK(서명+action_hash 3자 대조+스냅샷
필드+witness_id) → api 행 action_hash 변조(하네스) → VERIFY_FAIL 탐지 →
복원 → VERIFY_OK. 한계(PLAN §5.2): Witness 보관소 자체의 운영자 재작성은
미탐지 — 독립 장치 오프라인 대조는 D5 이후.

---

## 한계 및 이관 (D4/D5)

| 항목 | 상태 | 이관 |
|---|---|---|
| 실제 Gmail SMTP 접수·수신 메일함 대조 (RS-T21, T-B/T-C/T-D 시연) | 미실행 — TEST_DOUBLE만. 실발송은 RS_SMTP_ENABLED+자격증명 필요(사용자 승인 절차, PLAN §6.3/§12) | D5 |
| 봉봉(dots) L2/L3 실측 | 미실행 — 로컬 게이트 PASS만 | D5(터널 재기동 시) |
| witness-down 자동화 | 시험 컨테이너에 docker 소켓 없음 — 수동 절차(`docker compose stop witness` 관찰) 문서화만 | 선택(D6) |
| 명시적 api 재시작 시험 | 무상태 tick+조건부 전이+UNIQUE 선점으로 재시작 안전 설계 — T14-stuck/crash가 중단 수렴을 커버 | 선택(D6) |
| 두 principal 간 격리(Portal) | D2 이관 유지 | D4 |
| Worker 다중 인스턴스 실배치 | 선점 배타(UNIQUE+조건부 UPDATE)로 설계상 안전 — 2 프로세스 동시 실행 실측은 생략 | 선택(D6) |

## 관측 사항

1. **witness ACK 전 과정 실동작**: L3 요청이 1~2s 내 WAITING_ACK→
   REVIEW_WINDOW로 전이(서명 생성·전송·검증·receipt 등록). Ed25519 결정론
   서명으로 멱등 재전송이 동일 receipt 바이트를 반환 — ACK 펌프 재시도 안전.
2. **veto/claim 원자성**: 동일 잠금 순서(delegation→request)+조건부 UPDATE로
   양방향 수렴 확인(veto-wins: VETOED 종단→선점 불가 / claim-wins:
   veto_too_late 정직 반환). 경합 주입(SENDING)도 409 일관.
3. **실패 주입의 진실성**: ambiguous/crash 모두 DELIVERY_UNKNOWN으로 종결되고
   자동 재전송 0건smtp_deliveries 1행 유지 — "자동 시도 최대 1회" 보장
   (PLAN §5.2). GMAIL 미활성 게이트는 발송권 소모 없이 FAILED(정직 종단).
4. **reaper 오발 안전측**: grace(120s) 초과 SENDING은 DELIVERY_UNKNOWN —
   성공을 주장하지 않는 방향으로도 수렴.
5. 하네스 DB 접근(D-8)은 읽기 단정+주입(stuck/만료/SENDING) 한정 —
   tests/ 밖 경로 없음, scratch DB(T18/T19)는 종료 시 DROP.

## 최종 판정

**RS-D3 완료 (로컬 게이트 PASS)** — 게이트 3요건 충족:
① 로컬 가짜 SMTP 시험(T04/T05/T08/T13/T14/T19 — TEST_DOUBLE 집행·차단·경합),
② 자격증명 설정 확인(T18+단위 게이트 매트릭스 — 기본 비활성, 평문 fallback
없음), ③ 실행/차단/경쟁조건 통합시험(veto/철회/만료/위조/중복/재전송 0).
Witness 서명 ACK와 검토시간(60초 권위 실측)이 독립 증거 CLI로 대조된다.
다음: RS-D4(Owner/Agent Portal, MCP 도구 완성) 또는 RS-D5(실발송·봉봉 시연)
— 사용자 착수 승인 대기.