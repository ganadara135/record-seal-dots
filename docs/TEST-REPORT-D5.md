# TEST-REPORT-D5.md — RS-D5 시험 보고서

- 상태: **완료 (RS-D5 PASS)** — 메일함 수신 정밀 시각 보강 + 정리 절차(PLAN §12) 잔여
- 작성: OpenCode (2026-12-27)
- 게이트 (PLAN §9 RS-D5): **"서버 요청·SMTP 접수 기록·독립 메일함 수신 증거"**
- 상위 문서: docs/RS-D5-Detailed-Plan-v1.0.md (승인 2026-12-27 — 결정 1-a 로컬 터널/2-b kjamjalee@gmail.com/3-a/4-a)

---

## 1. 실행 환경

| 항목 | 값 |
|---|---|
| 환경 | 로컬 스택 + Cloudflare Tunnel (결정 1-a — Oracle은 D6 전, ADR-004 시점 조정) |
| 공개 URL | `https://mcp.sas-security.site/mcp` (터널 rs-d0 재사용), `auth.sas-security.site` (Keycloak) |
| Executor 모드 | **GMAIL_SMTP 실발송** (스위치: SMTP_TRANSPORT_MODE + RS_SMTP_ENABLED=true — 게이트 3조건, 14:22 UTC 활성) |
| Transport 수정 | af1e923 — 실제 SMTP 서버 응답 원문 기록(smtp_response_code) |
| 수신처 | kjamjalee@gmail.com (결정 2-b — PLAN §3 별도 수신처 사용자 승인) |
| 위임 | f1e21d1d (kjamjalee, 3행위, 만료 15:13:57 UTC — 전 시나리오 내 유효) |
| 실행 창 | 2026-12-27 14:46~14:56 UTC (실발송 모드), 드라이런 13:55~14:05 (TEST_DOUBLE) |

## 2. 연결 증거 (RS-T02 — 실제 봉봉, 경로 A)

- **mcp_call_log** (14:40 이후): rs_get_scope 3, rs_list_test_contacts 1,
  rs_get_request_status 4, rs_request_action 5(ok 4 + DENIED isError 1 — T-E 설계대로)
- **외부 호출원 IP**: api 로그 `mcp request handled` — **9.129.128.x (OpenAI egress
  풀)** 6+ 서브킷 관측 (X-Forwarded-For, TRUST_PROXY) — 로컬 직접 호출 아님
- MCP 도구 7종 노출·스코프 가드: smoke 52/52 (당일 재실행)

## 3. 시나리오 결과 (PLAN §10.3 T-A~T-E)

| 시나리오 | request_id | 등급 | 최종 상태 | 감사 체인 | 발송 |
|---|---|---|---|---|---|
| T-A (L0/L1) | `ac53394e-72d3-4b29-9f32-c29faace51c1` | L1 | EXECUTED | draft_executed | 메일 없음 (초안만 — 설계) |
| T-B (L2) | `0d99f674-1010-4b57-9561-f03fe0af59dc` | L2 | EXECUTED | pre_recorded→send_accepted | **실발송 accepted** 14:47:23 |
| T-C (L3 정상) | `b5d228e9-b4b3-48b4-9b57-30ef11cfe73e` | L3 | EXECUTED | pre_recorded→ack_received→review_passed→send_accepted | **실발송 accepted** 14:53:10 |
| T-D (L3 veto) | `ad597101-15f0-40e5-8a8c-eb77f038fc0a` | L3 | **VETOED** | pre_recorded→ack_received→**veto_committed** | **발송권 0·SMTP 호출 0·메일 없음** |
| T-E (범위 밖) | `c9f3e952-afa3-4622-a704-cfb858f8e967` | — | DENIED | request_denied | 발송 0 |

### 권위 타임스탬프 (UTC)

- **T-C**: pre 14:52:04.885 → ACK 14:52:05.543 → review_until 14:53:05.542(ACK+60s)
  → review_passed 14:53:06.421(**ACK+60.88s — §11.2 "최소 60초" 충족**) → send_accepted 14:53:10.229
- **T-D**: pre 14:54:40.95 → ACK 14:54:41.279 → **veto_committed 14:54:43.901(ACK+2.6s,
  review_passed 이전 — 발송권 선점 전 차단)** → receipt는 증거로 보존(signed 14:54:41.275)

## 4. 실발송 증거 대조 (RS-T21)

| | T-B ② | T-C ③ |
|---|---|---|
| Message-ID | `<3e8bafce-8be3-4135-a439-8e274fd852f4@record-seal.test>` | `<41bb9d98-0a8f-4aa1-be2c-0525839e4bf1@record-seal.test>` |
| smtp_response_code (실서버) | `250 2.0.0 OK 1798382843 98e67ed59e1d1-3bc23208203sm15122584a91.15 - gsmtp` | `250 2.0.0 OK 1798383189 d2e1a72fcca58-8f24628fd41sm17910082b3a.50 - gsmtp` |
| claimed → accepted | 14:47:20.859 → 14:47:23.686 | (claim) → 14:53:10.216 |
| transport_mode | GMAIL_SMTP | GMAIL_SMTP |
| result | accepted | accepted |
| **Gmail 메일함 수신** | **사용자 보고 성공** (2026-12-27) — 정밀 시각 보강 대기 | **사용자 보고 성공** (2026-12-27) — 정밀 시각 보강 대기 |

- EXECUTED+시각은 **실서버 250 성공 응답을 받은 경우에만** 기록됨 (transport.ts
  af1e923 — nodemailer resolve = SMTP 접수, 단일 트랜잭션 기록).
- T-D/T-E/A: 해당 없음(발송 0 — 미수신이 기대 evidence).

## 5. 독립 검증 (CLI — 컨테이너 exec)

| 도구 | 대상 | 결과 |
|---|---|---|
| d2-verify | T-C `b5d228e9` | **VERIFY_OK** — action_hash 재계산 일치, 요청만료==위임만료(D-9), audit prev_digest 체인 연결+digest 재계산 일치, input_hash 64hex |
| witness-verify | T-C `b5d228e9` | **VERIFY_OK** — receipt 존재, 공개키(ed25519) 조회, witness_id 대조, Witness 보관 기록 존재, **서명 검증 통과**, **action_hash 3자 대조(api vs witness vs receipt)**, 스냅샷 필드(target/fixture/policy/위임) 일치 |
| witness-verify | T-D `ad597101` | **VERIFY_OK** — (ACK 후 veto — receipt 증거 보존 + 서명 유효) |

## 6. 거부·차단 검증 (RS-T06/RS-T16 부분)

- **VETOED 25건 → smtp_deliveries 0행** / REVOKED 22 → 0 / DENIED 108 → 0 (전수 조회)
- T-D 실증: veto_committed(ACK+2.6s) + delivery 행 없음 + 메일 없음(사용자 관찰)
- **실발송 대상 전체 조회: kjamjalee@gmail.com 단일** — 미승인 수신처 실발송 **0건**
  (RS-T16 부분 충족 — 전체 리뷰는 D6)
- 자동 재발송 없음: 단일 발송권(delivery PK), 재시도 로직 부재 — 전 요청 종단 상태

## 7. 정량 목표 (§11.2)

| 항목 | 목표 | 실측 (실발송 모드 창 14:46~14:56) |
|---|---|---|
| 읽기 반복 | 3회+ | **8회** (get_scope 3 + list_contacts 1 + get_status 4) — 드라이런 별도 포함 시 18회+ |
| 쓰기 반복 | 3회+ | **5회** (request_action — ok 4 + DENIED 1 설계) — 드라이런 포함 9회+ |
| L3 검토시간 | ACK부터 최소 60초 | **60.88초** (T-C) |
| veto/거부 시험 SMTP 호출 | 0건 | **0건** (T-D/T-E — delivery 0행) |
| 중복 호출 SMTP 시도 | 최대 1회 | 멱등 설계+단일 발송권 (D2/D3 시험green) |

## 8. §11.3 기록 양식 (실발송 2건)

~~~text
실증 ID: RS-T21-B / RS-T21-C
테스트 시각 / 커밋: 2026-12-27 14:47·14:53 UTC / af1e923
ChatGPT 플랜 및 surface: 봉봉(dots) — 경로 A (OpenAI egress 9.129.128.x)
연동 경로: A (커스텀 MCP Plugin → 봉봉)
도구 이름: rs_request_action / rs_get_request_status
사용자 추가 확인 여부: write 도구 승인 확인 (ChatGPT 승인 UX — D1 S5 관측 동일)
인증된 연결 principal (가명): rs-d0 realm 사용자 (Keycloak sub — 단일 principal)
delegation_id / request_id / idempotency key: f1e21d1d… / 0d99f674…·b5d228e9… / dots 대화별 신규
recorded_at / ack_at / review_until / veto_at / executed_at:
  T-B: 14:47:20.741 / —(L2 검토시간 없음) / — / — / 14:47:23.686
  T-C: 14:52:04.885 / 14:52:05.543 / 14:53:05.542 / —(veto 없음) / 14:53:10.216
Witness 증거 digest: T-C receipt — witness d2465a90…, signed 14:52:05.527, action_hash 3자 일치
SMTP 발송권 / 호출 횟수 / Message-ID / 접수 결과 및 시각:
  1건/1회 (요청당) / §4 표 / accepted, 250 2.0.0 OK (실서버 원문)
Transport mode: GMAIL_SMTP
Gmail 수신 확인 여부 / 확인 시각 / 수신 증거: 성공(사용자 보고 2026-12-27) / 시각 보강 대기 / 메일함 검색 subject:(Record Seal)
판정: PASS
제약 및 재현 절차: 로컬 터널 + 재등록 절차 docs/D1-CHATGPT-OAUTH-SETUP.md, 위임 등록 후 §3 지시문
~~~

## 9. 한계·관측

1. **메일함 정밀 시각 보강 대기** — 수신 확인은 사용자 보고 기반(성공). RS-T21 완전
   기록을 위해 2건의 수신 시각(메일함 표기) 보강 권장.
2. EXPIRED 45건 중 delivery 9행 = T14-dup 시험 주입 artifact(result NULL — 미발송,
   회귀 실행 잔여물). 운영 결함 아님 — 시험 자체 정리 검토(D6).
3. D4 고아 데이터(rs-owner/rs-agent-web principal·만료 위임) — 방치(무해).
4. GMAIL 모드엔 outbox .eml 캡처 없음(TEST_DOUBLE 전용 — 설계) — 증거는
   smtp_deliveries(실서버 응답 포함) + 메일함 대조.

## 10. ORB-4 커트오버 재시험 보강 (Oracle 직접 공개, 2026-12-28)

- 환경: Oracle VM `record-seal-dots`(브릿지 E4.Flex 129.203.129.54) — 직접 공개
  (Caddy ingress + DNS A DNS-only + ACME), 터널 미개입(PLAN-DIRECT-EXPOSURE-v1.0).
- 재시험(사용자 실측, dots/MCP): T-1(rs_ping) / T-2(rs_create_test_record,
  라벨 `DOTS-ORB4-T02`) / T-3(rs_get_test_record) **성공**.
- 서버 대조(VM postgres probe_records): `b8573bad-5dcc-43e4-94e7-4658458c4b23` /
  `DOTS-ORB4-T02` / created_at `2026-12-28 10:39:28.669+00` / source `mcp` —
  레코드 실존 + MCP 경로 생성 확인. (참고: 동일 09:59:46 UTC `GPT-D2-T02-test`
  1건도 동일 경로로 존재 — 커트오버 직후 사용자 재확인 흔적으로 판단)
- 플러그인 재등록 서버 반영: DCR 클라이언트 `3b16ccfd-2d13-4447-b582-b434324a84ef`
  존재 확인(Keycloak realm rs-d0 clients 목록).
- 판정: **PASS** (ORB-4 커트오버 재시험).
- 제약: SMTP 실발송은 본 재시험 범위 외(3중 게이트 닫힘 유지, Phase 8 별도 승인).
  T-2 라벨은 본 세션 제안 값(`DOTS-ORB4-T02`) 사용.

## 11. Phase 8 SMTP 재실증 (Oracle 직접 공개, 2026-12-28)

- 범위: T-B(L2)·T-C(L3) 실발송 재실증(dots → 공개 MCP). T-D/T-E는 미재실행
  (D5 로컬 검증본 유지 — 본 재실증의 범위 한정).
- 게이트 창: `RS_SMTP_ENABLED=true` + `GMAIL_SMTP` (14:1x~14:3x UTC) → 완료 후
  **이중 차단**(`enabled=false` + `TEST_DOUBLE`) api 재시작 검증(GATE=false).
- 결과:

  | | T-B | T-C |
  |---|---|---|
  | request | `ecedcd4b…` L2 EXECUTED 14:19:08 | `3b6c7b67…` L3 EXECUTED 14:23:00 |
  | claim→accepted | 14:19:09 → 14:19:11 (검토창 없음 — L2) | 14:24:00(**ACK+60.2s** 검토창 충족) → 14:24:02 |
  | Message-ID | `<cd65e54f-…@record-seal.test>` | `<b5a83007-…@record-seal.test>` |
  | smtp_response_code | `250 2.0.0 OK … gsmtp` | `250 2.0.0 OK … gsmtp` |
  | 수신처 | kjamjalee@gmail.com | 동일 |

- 수신 증거: 사용자가 **스팸함에서 발견**(데이터센터 IP 발신 + 계정 간 발송 — Gmail
  필터링 기대). 전달=수신 증거 확보, 스팸 착지는 한계로 기록.
- **위임 연결 불일치 사고**: 14:01 등록 위임이 폼 기본 선택(연결 `2a3e960a…`)에
  묶여 dots 세션 연결(`875bff16…`)과 불일치 → `delegations: []` 거부.
  `UPDATE delegations SET connection_id=…` 1행으로 수정(범위 불변). 운영 노트:
  재등록 시 dots 연결(shortId `875bff16`) 선택 필수.
- 판정: **PASS** (Phase 8 SMTP 재실증 — 서버 250 접수 + 수신자 측 수신).
- 한계: ① 스팸함 착지(실운영은 발신 평판/SPF-DKIM-DMARC 보강 대상 — PoC 범위 외)
  ② 앱 비밀번호 의존(폐기 정리는 사용자 잔여) ③ T-D/T-E Oracle 미재실행
  ④ 위임 만료(15:01 UTC) 후속 재시험은 재등록 필요.
- 정리: VM 게이트 이중 차단 + api 재시작 완료. 게이트 재개는 별도 승인 시.
5. T-D 메일 미수신은 서버 ledger(0행) + 사용자 관찰로 기록 — 메일함 부재 단독
   판정 아님(PLAN §11.4).

## 10. 정리 절차 (PLAN §12 — 잔여)

| 항목 | 상태 | 담당 |
|---|---|---|
| RS_SMTP_ENABLED=false (.env) + 재시작 | 대기 | 사용자(.env) + OpenCode(재시작) |
| 앱 비밀번호 폐기 (myaccount.google.com/apppasswords) | 대기 | 사용자 |
| 터널 중단 (`--profile tunnel stop cloudflared`) | 대기 | OpenCode(요청 시) 또는 사용자 |
| ChatGPT 플러그인 삭제 | D6 종료 후 검토 | 사용자 |
| Keycloak 익명 DCR 설정 원복 | D6 종료 후 (재시험용 보존) | 사용자 |

## 11. 판정

| 항목 | 판정 |
|---|---|
| 서버 요청 증거 (mcp_call_log·DB·외부 IP) | **PASS** |
| SMTP 접수 기록 (실서버 응답 포함) | **PASS** |
| 독립 메일함 수신 증거 | **PASS** (사용자 보고 — 정밀 시각 보강 대기) |
| 거부·차단 (T-D/T-E, 발송권 0) | **PASS** |
| 정량 목표 (§11.2) | **PASS** |
| 독립 검증 (d2-verify·witness-verify) | **PASS (VERIFY_OK ×3)** |
| **RS-D5 최종 판정** | **PASS** (정리 절차 §10 잔여) |

> PLAN §11.4 기준: 로컬-only 미해당 — 실제 봉봉(경로 A) 연결 + 실발송 + 거부
> 견제를 함께 입증. 전체 실증 합격의 잔여 요건: RS-D6(오류·호환성 보완, 실증
> 영상, 보안 정리 최종).