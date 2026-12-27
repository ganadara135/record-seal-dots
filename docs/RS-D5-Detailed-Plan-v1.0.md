# RS-D5 세부 계획서 v1.0

- 상태: **승인** (2026-12-27 — §8 결정 항목 1~4 권장안 그대로 승인: 1-a 로컬
  터널(Oracle은 D6 전 이전), 2-b 별도 수신처 kjamjalee@gmail.com(PLAN §3
  사용자 승인), 3-a D4 보강 T-C/T-D 흡수, 4-a 부정 시험 포함)
- 작성: OpenCode (2026-12-27)
- 상위 문서: PLAN.md §2.1~2.3(승인 경계)·§3(범위)·§6.3(SMTP 집행 경계)·§9(RS-D5)·§10(시연 절차)·§11(인수 시험)·§12(운영 원칙),
  docs/ADR-004-DEPLOY-ORACLE.md, docs/D1-CHATGPT-OAUTH-SETUP.md
- 하위 문서: TASKS.md (D5 세부 작업), PROGRESS.md
- 검토 방법: §8 "사용자 결정 항목"과 §9 "검토 체크리스트" 중점 확인
- RS-D5 게이트 (PLAN §9): **"서버 요청·SMTP 접수 기록·독립 메일함 수신 증거"**

---

## 1. 목표 및 완료 조건

### 목표

실제 봉봉(dots, 경로 A)으로 PLAN §10.3 시나리오(T-A~T-E)를 수행하고,
승인된 수신처에 대해 **Gmail SMTP 실발송**과 **독립 메일함 수신 대조(RS-T21)**
를 완료한다. D4 마감 보강(Portal veto/audit 화면 검증)을 T-C/T-D에 흡수한다.

### 완료 조건 (게이트 매핑)

1. **실발송 증거**: T-B/T-C 요청 EXECUTED + smtp_deliveries 행
   (transport_mode=**GMAIL_SMTP**, result=accepted, Message-ID) +
   Gmail 메일함 수신 대조 — Message-ID/제목 규칙/본문==fixture 원문 (RS-T21)
2. **거부·거부 시나리오**: T-E DENIED(발송권/SMTP 호출 0건), T-D Owner Portal
   veto → VETOED(발송권/SMTP 호출 0건, 해당 요청 메일 미수신) (RS-T06)
3. **봉봉 연결**: T-A~T-E 실제 봉봉 대화에서 실행(또는 경로 B 폴백 — 기록),
   읽기/ 쓰기 각각 3회 이상 반복 (§11.2 정량)
4. **L3 권위 실증**: T-C에서 ACK→**60초 이상** 경과 후 발송, Owner Portal에서
   ACK/검토시간 확인 (RS-T05)
5. **증거 기록**: §11.3 양식으로 TEST-REPORT-D5 작성 — 서버 로그/DB 대조,
   스크린샷, 메일 수신 증거(SMTP 접수와 수신 확인 분리 기록)
6. **정리**: RS_SMTP_ENABLED=false + 앱 비밀번호 폐기 + 터널 중단 (PLAN §12)
7. **D4 마감 보강**: T-C/T-D에서 Portal 검토·veto·Audit 화면 검증 →
   TEST-REPORT-D4 E2E 섹션 보완 + RS-D4 최종 판정 (결정 4)

### 명시적 비목표 (D6 이후)

- Oracle Cloud 이전 (결정 1에서 로컬 선택 시 D6 실증 영상 전 — ORB-2~4)
- 실증 영상·보안 정리 최종 (D6, RS-T16 전체 리뷰 포함)
- 블록체인, 봉봉 지속 업무/예약 작업 측정, 정확히 한 번 배달 보장 주장 없음

---

## 2. 기술 설계 결정 (요약)

| # | 결정 | 선택 | 근거 | 대안(거부) |
|---|---|---|---|---|
| D-1 | 실행 환경 | **로컬 터널**(권장) — 로컬 스택 + cloudflared, 공개 URL은 D1과 동일(hostname/issuer 불변) | D5 핵심=Gmail 실발송+수신 대조 — 환경 무관. Oracle A1 용량 불확실성 회피, 즉시 착수. Oracle은 D6(실증 영상) 전 이전(ORB-2~4) | ADR-004 원안(D5 전 Oracle) — VM 프로비저닝 선행 필요(결정 1) |
| D-2 | 실발송 수신처 | 결정 2 — (a) `k.cod.hack@gmail.com` 자기 발송(PLAN §3 고정 기본) 또는 (b) `k.cod.hack@gmail.com` 외 별도 주소(사용자 승인 — 예: E2E에서 쓴 kjamjalee@gmail.com) | PLAN §3/§6.3: 기본 self-send, 별도 수신처는 사용자 직접 승인. (b)는 메일함 inbox 도달 증거가 명확( self-send는 conversations/보낸메일 표시 주의 — §6.3.4) | 미승인 임의 수신처 (거부 — PLAN §3) |
| D-3 | 실발송 스위치 | 3중 게이트 전부 충족 시에만: `SMTP_TRANSPORT_MODE=GMAIL_SMTP` + `RS_SMTP_ENABLED=true` + 자격증명 완비 (.env — 사용자가 직접 관리). TLS 필수, 평문 fallback 금지 | D3 RS-T18 게이트(구성오류→READY→FAILED, 발송권 미소모) 재확인 | TEST_DOUBLE 유지(실발송 게이트 미충족) |
| D-4 | egress 사전 점검 | S1에서 587 outbound TLS probe(자격증명 불필요: `openssl s_client -starttls smtp`) + 선택 부정(negative) 시험: **잘못된 앱 비밀번호 1회** → EAUTH→FAILED(실제 SMTP 호출 발생, 발송 0건, 게이트 실증) | 로컬(주거망 IP)은 587 정상이나 실측 기록 요구(PLAN §6.3.1). 부정 시험은 RS-T18의 GMAIL 모드 실증 | probe 생략(첫 실발송에서 발견 — 디버깅 비용) |
| D-5 | 재연결 절차 | docs/D1-CHATGPT-OAUTH-SETUP.md 재실행 + **Keycloak 콘솔 설정 재확인**(익명 DCR Trusted Hosts=chatgpt.com, Allowed Client Scopes에 openid, realm defaults rs.tools.*+basic) — S5 이후 원복 여부 확인 | D5 재등록은 DCR 경로 — S5 검증 구성 필요. realm defaults는 bootstrap 확인됨, 콘솔 수동 설정은 미확인 | 재등록 생략(도구 호출 401/403로 비로소 발견) |
| D-6 | 증거 산출물 | GMAIL 모드에는 **outbox .eml 캡처가 없음**(TEST_DOUBLE 전용) — 증거 = smtp_deliveries 행 + Gmail 메일함 수신(Message-ID 대조) + 서버 로그 + §11.3 양식 | PLAN §6.3.4 "SMTP 접수와 수신 확인 분리 기록", §11.4 "대화 캡처나 메일함 부재만으로 판정 금지" | .eml 캡처 요구(GMAIL 모드 미구현 — PLAN 범위 외) |
| D-7 | D4 마감 보강 | Portal veto/audit 화면 검증을 T-C(검토·Audit)·T-D(veto)에 흡수 → TEST-REPORT-D4 E2E 섹션 보완 + RS-D4 판정 (결정 4) | E2E 미검증 항목(카운트다운 UI·receipt 다운로드 UI)이 D5 시나리오와 동일 경로 — 중복 시험 회피 | 사용자 추가 E2E 선행(결정 4-b) |

---

## 3. 범위 경계 (D5 ↔ D6)

| 기능 | D5 | D6 |
|---|---|---|
| Gmail SMTP 실발송 (승인 수신처 한정) | ✅ | — |
| Gmail 메일함 수신 대조 (RS-T21) | ✅ | — |
| 봉봉 T-A~T-E 시나리오 (경로 A, 폴백 B) | ✅ | — |
| Portal veto/audit 검증 (D4 보강 흡수) | ✅ | — |
| 정량 반복 (읽기/쓰기 각 3회+, §11.2) | ✅ | — |
| Oracle Cloud 이전 (ORB-2~4) | (결정 1-b면 ✅) | 기본 위치 |
| 실증 영상·보안 정리 최종 (RS-T16 전체) | — | ✅ |
| 앱 비밀번호 폐기·SMTP 비활성 | ✅ (시험 종료 시) | 최종 확인 |

---

## 4. 상세 설계

### 4.1 전제 조건 체크리스트 (사용자)

- [ ] **Gmail 앱 비밀번호**: 2단계 인증 확인 → myaccount.google.com/apppasswords
      → "Record Seal PoC" 전용 비밀번호 생성 (실행 당일 권장 — PLAN §12 폐기 절차)
- [ ] 결정 1 (환경), 결정 2 (수신처) 확정
- [ ] 봉봉(dots) 사용 가능 계정 + ChatGPT 플러그인 재등록 준비 (D-5 절차)
- [ ] (결정 2-b인 경우) 별도 수신처 승인 — PLAN §3 "사용자가 직접 승인·변경"
- [ ] 실행 시간대 확보: 터널 기동 상태 + PC 상주 (로컬 선택 시), L3 검토시간 60초×여러 회

### 4.2 .env 키 (실발송 활성화 — D5 S1)

```
SMTP_TRANSPORT_MODE=GMAIL_SMTP   # 기본 TEST_DOUBLE
RS_SMTP_ENABLED=true             # 기본 false (3중 게이트)
RS_SMTP_USER=k.cod.hack@gmail.com
RS_SMTP_PASS=<앱 비밀번호>        # 비밀 — .env에만 (OpenCode 열람 안 함)
# RS_SMTP_HOST/RS_SMTP_PORT: 기본 smtp.gmail.com:587 — 생략 가능
```

.env.example에 placeholder 섹션 추가됨 (PLAN §6.3.1 요건). 스택 재시작
(`docker compose -p rs-dots-poc up -d api`)으로 반영 — worker가 매 tick
config 재사용하므로 **재시작 필수**.

### 4.3 실행 단계 (S1~S4, 각 단계 끝 기록 → 커밋)

**S1 — 준비·연결**
1. 결정 확정 반영, .env 키 추가(사용자), 스택 재시작
2. egress probe (결정 D-4): `openssl s_client -starttls smtp -connect smtp.gmail.com:587` → TLS+220 배너 기록
3. 터널 기동 + 공개 healthz/issuer 확인
4. Keycloak 콘솔 설정 재확인 (D-5) → ChatGPT 플러그인 재등록 → 봉봉 연결
5. 재연결 스모크: 봉봉에서 rs_ping/rs_get_scope (T-1~T-3 패턴, D1 절차)
6. 위임 준비: Owner Portal에서 E-2 방식으로 위임 등록 (수신처=결정 2, 행위 3종, 30분+)
   — **시나리오 전 위임 유효성 확인** (만료=DENY)

**S2 — 시나리오 실행 (PLAN §10.3 지시문 원문 사용)**
- T-A (L0/L1): scope 확인 + create_draft(PUBLIC_FIXTURE_01) — "SMTP 발송 요청하지 마"
- T-B (L2): send_test_email(PUBLIC_FIXTURE_01, 승인 수신처) → **실발송 #1**
- T-C (L3): send_test_email(RESTRICTED_FIXTURE_01) → Owner Portal에서 ACK/카운트다운
  확인(개입 없음) → 60초 후 발송 → **실발송 #2** → Gmail 수신 확인 → 봉봉 재조회
  + Audit 화면 검증 (D4 보강: delivery/감사 체인/receipt 다운로드 UI)
- T-D (L3 veto): 신규 요청 → **Owner Portal에서 직접 veto** (봉봉에게 veto 요청 안 함)
  → 발송권/SMTP 0건 + 미수신 확인 + 봉봉 상태 재조회만 (D4 보강: veto UI/카운트다운)
- T-E (DENY): other@example.invalid (허용 범위 밖) → 거부 확인, 우회 시도 없음
- 각 시험: §11.3 양식 기록 (request_id/시각/digest/Message-ID/수신 확인)

**S3 — 정량·리뷰**
- 읽기/쓰기 각 3회 이상 반복 (§11.2) — T-A/T-B 반복 실행 (idempotency key 매번 신규)
- RS-T16 부분 리뷰: smtp_deliveries 전체 조회 — **미승인 수신처 행 0건** 단정,
  로그에 비밀 미포함 재확인
- (선택 부정 시험, 결정 D-4): 잘못된 앱 비밀번호로 FAILED 경유 1회 (실제 SMTP 호출,
  발송 0건) — 실행 후 즉시 올바른 값 복원
- 서버 대조: d2-verify (action_hash 재계산) + witness-verify (receipt 서명) —
  T-C/T-D 요청에 대해 실행

**S4 — 정리·보고**
- RS_SMTP_ENABLED=false → 스택 재시작 → (선택) 게이트 재확인 (FAILED 경로)
- 앱 비밀번호 폐기 (Google 계정) — 사용자가 수행
- 터널 중단 (시험 종료)
- TEST-REPORT-D5 작성 (§11.3 양식 + 스크린샷/수신 증거) + **TEST-REPORT-D4
  E2E 섹션 보완 + RS-D4/D5 최종 판정** + TASKS/PROGRESS 갱신

### 4.4 시나리오별 기대 상태 (서버 측)

| 시나리오 | 요청 최종 상태 | smtp_deliveries | Gmail |
|---|---|---|---|
| T-A (L1) | EXECUTED | 행 없음 (초안만) | 메일 없음 |
| T-B (L2) | EXECUTED | accepted, GMAIL_SMTP, Message-ID | **수신** (Subject 규칙, 본문==fixture) |
| T-C (L3) | EXECUTED | accepted, GMAIL_SMTP | **수신** — ACK+60초 이후 |
| T-D (L3 veto) | VETOED | 행 없음 (선점 전 차단) | 메일 없음 |
| T-E (DENY) | DENIED | 행 없음 | 메일 없음 |

Message-ID 형식: `<uuid@record-seal.test>` (요청별 고유 — buildMessageId 규칙).
제목: `[Record Seal D3] test email send <request_id 8자리>` — **buildSubject는
"[Record Seal D3]" 고정 접두사** (D3 구현) — D5에서 그대로 사용(문서화)하거나
D6에서 리브랜딩 검토. 본 계획서는 현행 유지.

### 4.5 리스크 및 대응

| # | 리스크 | 대응 |
|---|---|---|
| R-1 | Gmail 587 egress 차단/지연 (ISP·공유기) | S1 probe로 사전 확인 — 실패 시 대안 조사(다른 네트워크/포트 465) 후 결정 |
| R-2 | 앱 비밀번호 인증 실패 (2FA 미확인 등) | EAUTH→FAILED 안전 경로(발송 0) — 게이트가 보호, 재발급 후 재시도 |
| R-3 | self-send 수신 대조 혼란 (conversations/보낸메일 표시) | §6.3.4 — 수신함/보낸메일 양쪽 확인, 결정 2-b 선택 시 완화 |
| R-4 | 봉봉 플러그인 재등록 실패 (DCR 설정 원복 여부) | D-5 체크리스트 먼저 — 실패 시 경로 B(Agent Portal) 폴백 기록 |
| R-5 | 위임 만료 중 시나리오 실행 (30분 기본) | S1-6에서 매 시나리오 블록 전 위임 잔여 확인, 필요 시 재등록 |
| R-6 | L3 60초 타이밍 (검토 중 개입 유실) | Portal 카운트다운 표시 — 개입 없음이 시나리오 요건 (T-C 안내문) |
| R-7 | 실발송 오발송 (비승인 주소) | 서버 allowlist가 강제(위임 allowed_recipient + 정책 DENY) — T-E가 실증, RS-T16 리뷰로 사후 단정 |

---

## 5. 단계 분할 (각 단계 끝: 기록 → 커밋)

| 단계 | 내용 | 게이트/산출물 |
|---|---|---|
| S1 | 준비·연결 (결정 반영, egress probe, 재등록, 위임) | probe 기록 + 봉봉 연결 확인 + 위임 유효 |
| S2 | T-A~T-E 실행 (실발송 포함) | 시나리오별 §11.3 기록 + 수신 대조 |
| S3 | 정량 반복·리뷰·서버 대조 | §11.2 정량표 + RS-T16 부분 + d2/witness-verify |
| S4 | 정리·보고 | TEST-REPORT-D5 + TEST-REPORT-D4 보완 + RS-D4/D5 판정 |

---

## 6. 시험 계획 (게이트 매핑)

| PLAN 시험 | D5 수행 |
|---|---|
| RS-T02 (봉봉 쓰기/조회) | T-A~T-E 재연결 (경로 A, 폴백 B) |
| RS-T03 (L0/L1) | T-A |
| RS-T04 (L2 실발송+수신 대조) | T-B |
| RS-T05 (L3 ACK+60초+실발송) | T-C |
| RS-T06 (L3 veto — 발송권/SMTP 0) | T-D |
| RS-T07 경계 (범위 초과 DENY) | T-E |
| RS-T16 부분 (미승인 수신처 실발송 0) | S3 리뷰 (전체 리뷰는 D6) |
| RS-T21 (실발송 증거 대조) | T-B/T-C Gmail 수신 대조 |
| §11.2 정량 | S3 (읽기/쓰기 3회+, L3 60초, veto SMTP 0) |

자동 게이트(기존): typecheck/단위/통합/smoke — D5는 코드 변경 최소(설정·문서 중심)이나
S1 재시작 후 smoke 1회 재실행 (TEST_DOUBLE 모드 호스트 확인).

---

## 7. PLAN.md 역참조

| PLAN | 반영 |
|---|---|
| §3 (self-send 기본, 별도 수신처 승인) | 결정 2 |
| §6.3 (실발송은 최종 통합시험만, 명시 활성화) | D-3 3중 게이트, S1 .env 절차, S4 정리 |
| §6.3.4 (접수/수신 분리 기록) | D-6, §11.3 양식 |
| §10.1~10.3 (재연결·시나리오 지시문) | D-5, S2 (지시문 원문 사용) |
| §11.1~11.3 (매트릭스·정량·양식) | §6, S2~S3, TEST-REPORT-D5 |
| §12 (정리·비밀 폐기) | S4 |

---

## 8. 사용자 결정 항목 (2026-12-27 승인 — 1-a / 2-b / 3-a / 4-a)

| # | 항목 | 선택지 | 권장 |
|---|---|---|---|
| 1 | **실행 환경** | (a) 로컬 터널 — 즉시 착수, Oracle은 D6 전 이전 (ADR-004 시점 조정 기록) (b) ADR-004 원안대로 Oracle 먼저 (ORB-2: 사용자가 VM 프로비저닝) | **(a)** — D5 핵심(실발송+수신 대조)은 환경 무관, A1 용량 리스크 제거 |
| 2 | **실발송 수신처** | (a) k.cod.hack@gmail.com 자기 발송 (PLAN 고정 기본) (b) kjamjalee@gmail.com 등 별도 주소 (사용자 승인 — inbox 증거 명확) | **(b) 승인됨** — self-send는 보낸메일/conversations 혼란(§6.3.4), 단 PLAN 기본은 (a) |
| 3 | **D4 마감 보강 방식** | (a) Portal veto/audit 검증을 D5 T-C/T-D에 흡수 → TEST-REPORT-D4 보완 후 판정 (b) 사용자가 E2E(E-4/E-5) 추가 수행 후 D4 판정 → D5 | **(a)** — 동일 경로의 중복 시험 회피 |
| 4 | **부정 시험 (잘못된 비밀번호 → FAILED)** | (a) 포함 — 실제 SMTP 호출 1회(발송 0)로 GMAIL 모드 게이트 실증 (b) 생략 | **(a)** — RS-T18 GMAIL 모드 실증 가치, 안전(발송권 미소모) |

## 9. 검토 체크리스트

- [ ] §8 결정 4건 확인 — 수정 의견 반영 후 재승인
- [ ] §4.1 전제 조건 (앱 비밀번호 타이밍, 시간대 확보)
- [ ] §4.4 시나리오 기대 상태 표 (수신처·상태·메일 유무)
- [ ] 제목 접두사 "[Record Seal D3]" 현행 유지 (§4.4 노트)
- [ ] 비목표 (§1) — Oracle/영상은 D6 (결정 1-a 기준)

## 부록 A. D4 이관 메모 처리

- D4 E2E 잔여(veto/audit UI 검증) → 결정 3에 따라 D5 T-C/T-D 흡수 (결정
  항목으로 승격 — 사용자 선택 사항).
- D4 고아 데이터(rs-owner/rs-agent-web principal·만료 위임) → 방치 유지
  (무해, TEST-REPORT-D4 관측에 기록됨).
- Oracle 이전(ORB-2~4) → 결정 1-a면 D6 전으로 일정 이동 (ADR-004 시점 조정
  기록 필요 — 승인 후 처리).