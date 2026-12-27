# TEST-REPORT-D4.md — RS-D4 시험 보고서

- 상태: **완료 (RS-D4 판정 PASS)** — 브라우저 E2E는 D5 T-C/T-D 흡수 검증
  (2026-12-27/28, D5 계획서 결정 3-a)
- 작성: OpenCode (2026-12-27)
- 게이트 (PLAN §9 RS-D4): **"브라우저 E2E 및 도구 시험"**
- 상위 문서: docs/RS-D4-Detailed-Plan-v1.0.md (승인 2026-12-26), ADR-002 (D4 S2 보강)

---

## 1. 자동 게이트 (완료 — 2026-12-27 전체 재실행)

| 게이트 | 결과 |
|---|---|
| typecheck | **0 오류** (5 패키지: api/portal/witness/contracts/core) |
| 단위 시험 | **79/79** (api 18 · contracts 9 · core 52) |
| 통합 시험 | **86 pass + 1 skip, 0 fail** (아래 상세) |
| smoke | **52/52** (인증 모드 — 도구 시험 게이트 포함) |
| portal 빌드 | vite build 성공 (~450ms, ARM 이미지 포함) |

### 통합 시험 상세 (87건)

| 파일 | 건수 | 비고 |
|---|---|---|
| db.test.mjs | 9/9 | 스키마·시드 digest·멱등성·FK·CHECK |
| auth.test.mjs | 9/9 | I-1~I-9 권한 차단 (I-3 owner/agent 격리 유지 확인) |
| delegation.test.mjs | 20/20 | 위임 등록/철회/veto(D-15 갱신)·정책 집행 |
| mcp-tools.test.mjs | 10/10 | **도구 시험** — tools/list 7종+annotation, 도구별 스코프 |
| owner-portal.test.mjs | 8/8 | S1 읽기 API (감사 체인/delivery/receipt/veto) |
| isolation.test.mjs | 8/8 | S3 이원화 격리 — D2 이관 메모 해소 (2회 연속) |
| executor-gates.test.mjs | 7/7 | veto 경쟁·T15 CLI 변조 탐지·T20 구조 |
| l3-execution.test.mjs | 8+1 skip | skip = T05-slow (RS_TEST_SLOW=1 전용 — D3 S5 권위 실측 완료) |
| witness.test.mjs | 8/8 | /tmp 모드 (core 서명 검증 포함) |

### 도구 시험 (게이트 항목)

- tools/list **7/7 active** + annotation(readOnlyHint/idempotentHint) 정확 — smoke 8건 검사
- `rs_request_action` description에 "Gmail SMTP 테스트 이메일 발송" 문구 명시
  (PLAN §6.1 요건) — smoke check 신설(52번째) 통과
- MCP 도구 완성도: D2 S3 등록분(4종) + D0 probe(3종) = 7종 전부 active, 신규 도구 불필요 확인

## 2. 구조/연결 검증 (S2·S3)

| 항목 | 결과 |
|---|---|
| rs-owner 전환 | publicClient=true, PKCE S256, webOrigins `["+"]`, redirectUris 2종, secret null, default scopes `[rs.owner]` 단독 (admin API 검증) |
| rs-owner CORS (R-1) | Origin `https://mcp.sas-security.site`·`http://127.0.0.1:8787` → ACAO 부여 / 무관 origin → 거부 |
| rs-agent-web | publicClient=true, PKCE S256, webOrigins `["+"]`, redirectUris 2종, secret null, default scopes `[rs.tools.read, rs.tools.write]` (Owner 스코프 없음) |
| rs-second-client | service account 생성 확인 (kc-bootstrap 로그), isolation.test 토큰 발급 동작 |
| 정적 호스팅 | /portal/ 200 html, callback fallback 200, JS asset 200, /foo 404 유지, POST /portal 404 |
| 사용자 브라우저 로그인 | **확인됨** (2026-12-27, S2 게이트 — Owner 로그인 성립) |

## 3. 수동 브라우저 E2E (완료 — D5 T-C/T-D 흡수 보강, 2026-12-27/28)

체크리스트: docs/D4-E2E-CHECKLIST.md (결정 3-a — 중복 시험 회피, D5 시나리오와
동일 경로로 검증).

| 단계 | 결과 | 증거 |
|---|---|---|
| E-1 Owner 로그인 + 3화면 | **PASS** | Portal 로그인 확인(2026-12-26 — sub 수정 후 재로그인), 3화면 동작 |
| E-2 위임 등록 | **PASS** | 위임 f1e21d1d(Portal 등록, 3행위, kjamjalee) — D5 시나리오에서 사용 |
| E-3 요청 생성 L1/L2/L3 | **PASS** | T-A/B/C — dots MCP 경로(ac53394e/0d99f674/b5d228e9) + Portal Audit 확인 |
| E-4 veto (REVIEW_WINDOW 내) | **PASS** | T-D ad597101 — veto_committed(ACK+2.6s, 창 내), VETOED, delivery 0행 |
| E-5 Audit 상세 + receipt 다운로드 | **PASS** | T-C receipt 섹션 + 원본 다운로드 — d2-verify/witness-verify VERIFY_OK (outbox .eml은 TEST_DOUBLE 전용 — GMAIL 모드 해당 없음, TEST-REPORT-D5 §9-4) |
| E-6 서버 대조 | **PASS** | TEST-REPORT-D5 §5~§6 (d2-verify, witness-verify ×2, 거부 배제 전수 조회) |
| E-7 격리 관측 | **PASS** | Agent 화면에 Owner 통제 없음(UI 라우트 분리); 서버 403 강제 = isolation 8/8 + auth I-3 |

## 4. 한계 및 이관

| 항목 | 이관 |
|---|---|
| dots/ChatGPT MCP 재시험 (E2E는 Agent Portal/브라우저 위주 — 결정 4) | D5 |
| 실제 Gmail SMTP 실발송·수신 메일함 대조 (RS-T21) | D5 (PLAN §6.3 승인 절차) |
| Playwright 자동화 E2E (PLAN §8 제안 — 수동 체크리스트로 편차 기록) | D6+ 재검토 |
| Keycloak SSO 세션 공유 (IdP 측) — 통제는 서버 스코프 가드 | 문서화됨 (ADR-002 D4 S2 보강 §4) |
| principal role 열 의미화 (스코프 가드로 대체 중) | 후속 |

## 5. 관측

1. **E2E 중간 — Keycloak 26 sub 클레임 누락 (발견 → 수정 → 회귀 green)**:
   E-3 Agent Portal Scope 빈 목록. DB principal 조사 + authorization_code
   전체 흐름 재현 스크립트로 user 토큰 sub 누락 확인(Keycloak 26.0+ 동작:
   `basic` scope의 oidc-sub-mapper가 부여, 서비스 계정 예외 — 그래서
   client_credentials 통합시험은 통과) → authSubject() clientId 폴백 →
   클라이언트별 별도 principal → 위임 상호 비노출. 수정: rs-owner/
   rs-agent-web default scopes에 basic 포함(bootstrap.mjs ensureBasicScopeId)
   — 재실측 sub(사용자 UUID)+auth_time 부여, scope 클레임 불변. 회귀:
   통합 86 pass+1 skip, smoke 52/52. E2E 재개 조건: **재로그인 + E-2
   재등록**(고아 clientId principal 위임은 만료·방치). 상세: ADR-002 "D4 E2E
   수정 보강", PROGRESS 속기 33.

## 6. 판정

| 항목 | 판정 |
|---|---|
| 자동 게이트 (typecheck/단위/통합/smoke) | **PASS** |
| 도구 시험 | **PASS** |
| 구조/연결 검증 (S2·S3) | **PASS** |
| 수동 브라우저 E2E | **PASS** (2026-12-27/28 — D5 T-C/T-D 흡수 보강, 결정 3-a) |
| **RS-D4 최종 판정** | **PASS** |