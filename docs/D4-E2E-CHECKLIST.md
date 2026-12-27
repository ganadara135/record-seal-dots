# D4-E2E-CHECKLIST.md — RS-D4 수동 브라우저 E2E 체크리스트 (사용자 실행)

- 목적: RS-D4 게이트 "브라우저 E2E" (PLAN §9) 기록 → docs/TEST-REPORT-D4.md
- 실행 주체: **사용자** (브라우저). 서버 대조(E-6)는 OpenCode가 request_id 수신 후 수행.
- 전제:
  - 스택 healthy: `docker compose -p rs-dots-poc ps` (api/keycloak/postgres/witness)
  - 터널 기동(사용자): `docker compose -p rs-dots-poc --profile tunnel up -d cloudflared`
  - Portal URL: `https://mcp.sas-security.site/portal/`
  - Keycloak 계정: **Owner와 Agent 로그인은 동일 계정** (위임 바인딩 = 단일 principal)
    — 기존 `rs-owner-demo` 또는 콘솔에서 신규 생성
  - (2026-12-27 수정 note) Keycloak 26 sub 클레임 수정 이후 **재로그인 필수** —
    구 세션 토큰은 sub가 없어 고아 principal로 매핑된다. 기존에 등록한 위임은
    만료/고아이므로 **E-2부터 다시 진행**할 것.
- 기록: 각 단계 결과(성공/실패) + 스크린샷(총 5장 이상) + request_id 목록

---

## E-0 준비 확인

| # | 단계 | 기대 |
|---|---|---|
| 0.1 | 터널 기동 후 `https://mcp.sas-security.site/healthz` (브라우저) | 200 `{"status":"ok",...}` |
| 0.2 | `https://mcp.sas-security.site/portal/` 열기 | 로그인 화면(Owner/Agent 버튼 2개) |

## E-1 Owner 로그인

| # | 단계 | 기대 |
|---|---|---|
| 1.1 | **Owner 로그인** 클릭 → Keycloak 로그인 페이지 | rs-owner PKCE 승인 화면 → 계정 로그인 |
| 1.2 | callback 복귀 | Pending Actions 탭 표시 (빈 목록 "대기 중인 행위가 없습니다" 허용) |
| 1.3 | 상단 탭 3개 확인 | Pending Actions / Delegations / Audit / Delivery |
| 📷 | 스크린샷 1: 로그인 성공 화면 | |

## E-2 위임 등록

| # | 단계 | 기대 |
|---|---|---|
| 2.1 | Delegations 탭 → 등록 양식 | 연결(select)에 기존 connection 표시 |
| 2.2 | 입력: 의도 설명(예 "RS-D4 E2E — 가상 거래처 진행 상황 (비민감)"), 행위 create_draft+send_test_email, 수신처 `k.cod.hack@gmail.com`, 유효 30분, 한도 3 → **위임 등록** | "위임이 등록되었습니다" 표시 |
| 2.3 | 목록 확인 | 새 행(활성 배지), 의도/행위/수신처/유효기간 표시 |
| 📷 | 스크린샷 2: 등록 양식 + 목록 | |

## E-3 요청 생성 (Agent Portal — L1/L2/L3)

| # | 단계 | 기대 |
|---|---|---|
| 3.1 | **로그아웃** → **Agent 로그인** (동일 계정) | Agent Portal — Scope 탭 |
| 3.2 | Scope 탭 | E-2 위임 카드 표시 (행위/수신처/유효기간) |
| 3.3 | 요청 생성 탭 → create_draft + `PUBLIC_FIXTURE_01` → **요청 등록** | "접수됨" — status **EXECUTED**, level L1, **request_id ① 기록** |
| 3.4 | send_test_email + `PUBLIC_FIXTURE_01` → 등록 | status READY→(수 초 내 worker) — **request_id ② 기록**. 상태 조회 탭에서 EXECUTED 확인 |
| 3.5 | send_test_email + `RESTRICTED_FIXTURE_01` → 등록 | status **WAITING_ACK**, level L3, **request_id ③ 기록** |
| 3.6 | 상태 조회 탭 → request_id ③ 조회 | WAITING_ACK 또는 REVIEW_WINDOW ("완료" 아님 — 재조회 안내 문구) |
| 📷 | 스크린샷 3: Agent scope + 요청 결과 (3장 가능) | |

> 참고: E-3는 Agent Portal(경로 B) 기준. dots/ChatGPT(MCP) 경로는 D5 재시험에서
> 동일 시나리오 재실행 — E2E 게이트는 Browser 위주(계획서 결정 4).

## E-4 veto (검토시간 60초 내)

| # | 단계 | 기대 |
|---|---|---|
| 4.1 | **Owner 로그인** 복귀 → Pending Actions 탭 | request_id ③ 카드 — REVIEW_WINDOW + **카운트다운** 표시 |
| 4.2 | 거부 사유 입력(예 "E2E 시험 veto") → **Veto (거부)** | "요청을 거부했습니다 (VETOED)" 표시, 카드 목록에서 제거 |
| 4.3 | (option) 이미 EXECUTED가 된 경우 veto → 409 문구 | "이미 실행 완료(EXECUTED)되었습니다 — 접수된 메일은 회수할 수 없습니다" — 관측 기록 |
| 📷 | 스크린샷 4: 카운트다운 + veto 결과 | |

⚠️ 3.5 등록 후 60초 내에 4.1~4.2 실행. 놓치면 새 L3 요청으로 재시도(3.5 반복).

## E-5 Audit / 증거

| # | 단계 | 기대 |
|---|---|---|
| 5.1 | Audit / Delivery 탭 → 목록 | 요청 ①②③ 표시 (① L1 EXECUTED, ② L2 EXECUTED, ③ VETOED) |
| 5.2 | ② (L2) 상세 클릭 | status EXECUTED, **SMTP Delivery** 섹션: message_id(`<uuid@record-seal.test>`), result accepted, transport_mode TEST_DOUBLE, 선점/시도/접수 시각 |
| 5.3 | ② 감사 체인 표 | pre_recorded → send_accepted 순서, prev_digest 연결(첫 행 "( genesis)") |
| 5.4 | ③ (L3 vetoed) 상세 클릭 | **Witness receipt** 섹션(witness_id/action_hash/signed_at), 감사 체인에 pre_recorded → ack_received → veto_committed |
| 5.5 | ③ receipt **원본 다운로드** | `receipt-xxxxxxxx.json` 저장 |
| 📷 | 스크린샷 5: ② delivery + ③ receipt/veto 상세 | |

## E-6 서버 대조 (OpenCode — ①②③ request_id 전달 후)

OpenCode가 실행·기록 (사용자 작업 아님):

```
docker compose -p rs-dots-poc exec -T api node /app/tools/d2-verify.mjs <request_id ②>
docker compose -p rs-dots-poc exec -T api node /app/tools/d2-verify.mjs <request_id ③>
docker compose -p rs-dots-poc exec -T api node /app/tools/witness-verify.mjs <request_id ③>
docker compose -p rs-dots-poc exec -T api sh -c "ls /data/smtp-outbox && cat /data/smtp-outbox/<②의 .eml>"
```

기대: action_hash 재계산 일치, 감사 체인 VERIFY_OK, receipt 서명 검증 PASS
(서명·action_hash·witness_id 3자 대조), outbox .eml에 Message-ID/단일 To/본문==fixture.

## E-7 격리 관측 (경량)

| # | 단계 | 기대 |
|---|---|---|
| 7.1 | Agent Portal 화면에 Owner 기능(veto/위임 관리)이 없음 확인 | UI 라우트 분리 (서버 403 강제는 isolation.test 8/8 + auth I-3로 증명됨) |

## E-8 종료 정리

| # | 단계 | 명령 |
|---|---|---|
| 8.1 | 터널 중단 (노출 최소화 — ADR-002) | `docker compose -p rs-dots-poc --profile tunnel stop cloudflared` |

---

## 보고 양식 (사용자 → OpenCode)

```
E2E 결과:
- E-1 ~ E-5, E-7: 성공/실패 (단계별 메모)
- request_id: ① L1=… ② L2=… ③ L3(vetoed)=…
- veto 시점 상태: REVIEW_WINDOW 카운트다운 중 성공 / 409 관측 (택1)
- 스크린샷: N장 (경로 또는 첨부)
- 다운로드한 receipt 파일: 보관 위치 (선택)
→ OpenCode: E-6 서버 대조 실행 + TEST-REPORT-D4 완성 + RS-D4 판정
```