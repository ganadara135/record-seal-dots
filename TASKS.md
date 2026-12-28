# TASKS.md — 작업 분해 및 상태

상태 표기: [완료] / [진행] / [대기] / [사용자 작업]

## RS-D0 — 최소 MCP Probe (PLAN.md §2.3)

| ID | 작업 | 상태 | 비고 |
|---|---|---|---|
| D0-1 | Docker Compose 기반 MCP 서버 구축 | [완료] | 프로젝트명 `rs-dots-poc`, 루프백 바인딩 |
| D0-2 | `/mcp` 엔드포인트 (Streamable HTTP, stateful 세션) | [완료] | POST/GET/DELETE, 세션 수·유휴 제한 |
| D0-3 | `/healthz` 엔드포인트 | [완료] | 상태만 반환, rate limit 제외 |
| D0-4 | MCP Tool 3종 구현 | [완료] | rs_ping / rs_create_test_record / rs_get_test_record |
| D0-5 | 서버 측 UUID·생성시간 발급 | [완료] | crypto.randomUUID + ISO-8601 |
| D0-6 | 테스트 기록 영속성 | [완료] | node:sqlite + named volume, 재시작 대조 확인 |
| D0-7 | MCP 호출 로그 | [완료] | stdout JSON lines + `mcp_call_log` 테이블, 세션 ID 8자리 축약 |
| D0-8 | MCP Inspector 테스트 | [완료] | CLI 모드: tools/list + 도구 3종 호출 확인 (2026-12-24) |
| D0-9 | Cloudflare Tunnel 설정 예시 문서 | [완료] | docs/D0-CLOUDFLARE-TUNNEL.md (실행은 사용자 승인 후) |
| D0-10 | ChatGPT Plugin 등록·시험 절차 문서 | [완료] | docs/D0-CHATGPT-PLUGIN-SETUP.md |
| D0-11 | 로컬 구현·자동 시험 (typecheck/unit/smoke/컨테이너) | [완료] | 결과: PROGRESS.md 참조 |
| D0-12 | 터널 실연결 + 외부 healthz 확인 | [완료] | 2026-12-25 사용자 수행, 공개 URL smoke 27/27 |
| D0-13 | ChatGPT 플러그인 등록 + 일반 ChatGPT read→write→read | [완료] | RS-T01/T02-GPT PASS (2026-12-24 16:18 UTC) |
| D0-14 | 봉봉(dots) 동일 절차 시험 + 판정 기록 | [완료] | RS-T01/T02-DOTS PASS — **경로 A** (2026-12-24 16:26 UTC) |

## 이후 단계 (PLAN.md §9, 착수 전 사용자 확인 필요)

| ID | 내용 | 상태 |
|---|---|---|
| RS-D1 | 독립 Repo 정리, Compose/DB/인증 역할, 고정 fixture, API 계약, OAuth 도입 | [완료] — 2026-12-25 착수·동일일 완료 (TEST-REPORT-D1 PASS, 터널 종료 확인 2026-12-26) |

### RS-D1 세부 작업

| ID | 작업 | 상태 | 비고 |
|---|---|---|---|
| D1-1 | ADR 3종 + RS-D1 세부 계획서 작성 + 사용자 검토 | [완료] | 2026-12-25 전체 승인(결정 항목 1~5) |
| D1-2 | 저장소 구조 재편(§8.1 monorepo, D0 코드 apps/api 이동) | [완료] | 2026-12-25 게이트 통과: typecheck 0오류, unit 10/10, smoke 27/27 |
| D1-3 | PostgreSQL 16 + migration(§5.1 스키마) | [완료] | 2026-12-25 — 통합 9/9, smoke 27/27, 재시작 영속성 확인 |
| D1-4 | Keycloak dev realm + Agent/Owner 클라이언트 분리 + /mcp OAuth | [완료] | 2026-12-25 — 권한 차단 18/18, smoke 인증 30/30 (속기 10). auth 터널 hostname은 S5 |
| D1-5 | 고정 fixture 시스템(서버 등록 메타데이터) | [완료] | 002_seed_fixtures migration 2종 + digest 검증(통합 9/9) |
| D1-6 | API 계약(§6.2 REST + §6.1 MCP 읽기 도구) + contracts 패키지 | [완료] | 2026-12-25 — 계약 7도구 레지스트리, 상태 머신(§5.2 1:1), canonical RFC 8785, digest 고정 벡터 — 단위 28/28 |
| D1-7 | 로컬 기동 + 권한 차단 시험(RS-T12 preview) + 플러그인 재등록/봉봉 재시험 | [완료] | 2026-12-25 — RS-T01/T02-GPT·DOTS PASS (TEST-REPORT-D1.md), cleanup 확인 2026-12-26 |
| RS-D2 | Intent Registry, 위임, L0~L3 정책 Core, idempotency | [완료] — 2026-12-26 (TEST-REPORT-D2 로컬 게이트 PASS, 터널 미기동) |
| RS-D3 | Witness ACK, 상태 전이, veto/철회, Gmail SMTP Executor (테스트 Double 우선) | [완료] — 2026-12-26 (TEST-REPORT-D3 로컬 게이트 PASS: 가짜 SMTP·자격증명 게이트·실행/차단/경쟁조건, 터널 미기동) |
| RS-D4 | Owner/Agent Portal, MCP 도구 완성 | [완료] — 2026-12-27 판정 PASS (브라우저 E2E는 D5 T-C/T-D 흡수 보강 — TEST-REPORT-D4) |
| RS-ORB | Oracle Cloud Free Tier 이전 (D5 착수 전) — ADR-004 + 실행 런북 | [대기] — ADR-004 승인(2026-12-26), ORB-2~4 사용자 실행 대기 |
| RS-D5 | 실제 봉봉 연결, 승인된 SMTP 실발송·거부 시나리오 | [완료] — 2026-12-27/28 판정 PASS (T-A~E 실발송, 서버 증거 완비 — TEST-REPORT-D5). 잔여: 정리 절차(§10) + 메일함 시각 보강 |
| RS-D6 | 오류·호환성 보완, 실증 영상, 보안 정리 | [진행] | 2026-12-28 착수(사용자 "1번 진행") — docs/RS-D6-Detailed-Plan-v1.0.md: S1 오류·재시작·호환성(S1-1 VM reboot 시험 포함)·S2 실증 스크립트/영상·S3 보안 정리(데모 후, 승인 하)·S4 산출물 검증 |

### RS-D2 세부 작업 (세부 계획서 docs/RS-D2-Detailed-Plan-v1.0.md — 승인 대기)

| ID | 작업 | 상태 | 비고 |
|---|---|---|---|
| D2-1 | 세부 계획서 작성 + 사용자 검토(결정 항목 1~5) | [진행] | 2026-12-26 작성, 승인 대기 |
| D2-2 | S1: contracts 확장(ActionType 3종) + core/policy.ts + 단위시험 | [완료] | 2026-12-26 — typecheck 0, 단위 49/49 (core 33: policy 20신규) |
| D2-3 | S2: migration 003 + repositories + Owner API + **Agent REST(앞당김)** + 통합시험 | [완료] | 2026-12-26 — 통합 38/38 (delegation 20신규, 2회 연속 반복 실행 검증), 단위 49/49 |
| D2-4 | S3: MCP 도구 4종 등록(rs_get_scope/rs_list_test_contacts/rs_request_action/rs_get_request_status) + tools/list 계약 검증 | [완료] | 2026-12-26 — 도구별 스코프 검사, 통합 48/48 (mcp-tools 10신규), smoke 35/35 |
| D2-5 | S4: smoke flow 모드 + 전체 게이트 + TEST-REPORT-D2 | [완료] | 2026-12-26 — smoke 48/48(flow 13신규), d2-verify VERIFY_OK×3, TEST-REPORT-D2 작성 |

### RS-D3 세부 작업 (세부 계획서 docs/RS-D3-Detailed-Plan-v1.0.md — 승인 대기)

| ID | 작업 | 상태 | 비고 |
|---|---|---|---|
| D3-1 | 세부 계획서 작성 + 사용자 검토(결정 항목 1~5) | [완료] | 2026-12-26 전체 승인(결정 항목 1~5) |
| D3-2 | S1: migration 004(receipts·smtp_deliveries) + core 서명/메시지 순수 함수 + 단위시험 | [완료] | 2026-12-26 — typecheck 0, 단위 68/68 (core 52: witness 13·message 6신규), migration 004 적용 확인 |
| D3-3 | S2: witness 서비스(별도 컨테이너) + compose 배선 + 검증 CLI + 통합시험 | [완료] | 2026-12-26 — witness 8/8(/tmp 모드), 전체 통합 55+1skip, 키 볼륨 격리 확인 |
| D3-4 | S3: worker(ACK 펌프·sweep·선점·전송·회수) + 실행 통합시험(RS-T04/05-fast/08/09/14/19) | [완료] | 2026-12-26 — 통합 63건(61 pass+2 skip), T19 전용 run 7/7, smoke 48/48 |
| D3-5 | S4: veto 엔드포인트 + 경쟁조건(RS-T13) + GMAIL_SMTP 게이트(RS-T18) + T15/T20 | [완료] | 2026-12-26 — veto 3분면+멱등+404, CLI 변조 탐지, T20 구조+인젝션 차단, 단위 78/78, 통합 71건(70+1skip) |
| D3-6 | S5: L3 실측 60초(RS_TEST_SLOW) + smoke 실행 경로 확장 + 전체 게이트 + TEST-REPORT-D3 | [완료] | 2026-12-26 — T05-slow 65.4s 권위 실측 PASS, smoke 51/51(실행 경로 3건), TEST-REPORT-D3 작성 |

### RS-ORB 세부 작업 (docs/ADR-004-DEPLOY-ORACLE.md — 승인)

| ID | 작업 | 상태 | 비고 |
|---|---|---|---|
| ORB-1 | ADR-004 + 배포 런북 작성 | [완료] | 2026-12-26 — docs/ADR-004-DEPLOY-ORACLE.md(승인), docs/DEPLOY-ORACLE-SETUP.md. 확인 4건: 형상 2 OCPU/12GB·비밀 복사·zip+scp·Ubuntu 24.04 |
| ORB-2 | Oracle VM 생성 + Docker 설치 | [완료] | 2026-12-28 — PAYG 전환 후 **E4.Flex 1/6 브릿지 생성 성공**(129.203.129.54, Running) — A1 2/12·4/24·E5 모두 AD-1 capacity 차단(shape 수준, 속기 42) — SSH/Docker 29.10.2/git clone 완료 |
| ORB-3 | 코드/.env 전달 + 스택 배포 + 검증 + SMTP egress 실측 | [진행] | git clone 완료(a6ddc38) — 잔여: .env 6키 scp(사용자) → SMTP 게이트 확인 → compose up → 검증. 터널 기동은 외부 공개(사용자 승인). 브릿지 데드라인 리마인더 1/3 09:00 KST |
| ORB-4 | 전환(cutover) + D5 준비 (플러그인 재등록·dots 재시험) | [완료] | 2026-12-28 — 포털 로그인 실측·SMTP egress PASS·플러그인 재등록(DCR 클라이언트 확인)·dots T-1~3 성공+서버 대조(b8573bad, source mcp) → TEST-REPORT-D5 §10 PASS |
| ORB-5 | 직접 공개 전환 (터널 대체) | [완료] | 2026-12-28 — P1~P5 실행 완료: sec list 80/443, DNS A DNS-only, ACME 발급, 공개 검증(issuer https 일치, 로컬 대조 동일). P7 터널 자산 정리 완료(rs-d0 삭제·TXT·토큰 행·deprecated 주석, 속기 46). 잔여 강화: P6 reserved IP |

### RS-D4 세부 작업 (docs/RS-D4-Detailed-Plan-v1.0.md — 승인 2026-12-26)

| ID | 작업 | 상태 | 비고 |
|---|---|---|---|
| D4-1 | 세부 계획서 작성 + 사용자 검토(결정 항목 1~5) | [완료] | 2026-12-26 전체 승인(권장안 그대로) |
| D4-2 | S1: contracts 확장 + Owner 읽기 API 3종 + 도구 문구 보강 + 통합시험 | [완료] | 2026-12-26 — 단위 79/79, 통합 80건(79 pass+1 skip), smoke 52/52, typecheck 0 |
| D4-3 | S2: rs-owner public+PKCE 전환 + portal 앱(owner 화면) + 정적 호스팅 | [완료] | 2026-12-26 — ACAO 실측(R-1 해소), 구조검증, smoke 52/52, 회귀 47/47. 사용자 브라우저 로그인 확인됨 |
| D4-4 | S3: Agent Portal(rs-agent-web) + 이원화 격리 통합시험 | [완료] | 2026-12-27 — isolation 8/8(2회 연속), rs-agent-web 구조 검증, smoke 52/52 + 회귀 47/47 |
| D4-5 | S4: 전체 게이트 + 수동 브라우저 E2E + TEST-REPORT-D4 | [완료] | 2026-12-27 — 전체 게이트 green(통합 87건, smoke 52/52). E2E는 D5 T-C/T-D 흡수 보강(결정 3-a) — **RS-D4 판정 PASS** |

### RS-D5 세부 작업 (docs/RS-D5-Detailed-Plan-v1.0.md — 승인 대기)

| ID | 작업 | 상태 | 비고 |
|---|---|---|---|
| D5-1 | 세부 계획서 작성 + 사용자 검토(결정 항목 1~4) | [완료] | 2026-12-27 승인(1-a 로컬 터널/2-b kjamjalee@gmail.com/3-a/4-a) |
| D5-2 | S1: 준비·연결 (환경/수신처 반영, egress probe, 플러그인 재등록, 위임) | [완료] | 2026-12-27 — egress probe PASS(TLSv1.3), DCR 시뮬 PASS, smoke 52/52, 사용자 재등록+위임 완료(MCP 경로 A 드라이런 실행됨). ⚠️ 위임 0d724f6f 만료 14:52 UTC — S2 전 재등록 필요 |
| D5-3 | S2: T-A~T-E 시나리오 실행 (실발송) + 수신 대조 (RS-T21) | [완료] | 2026-12-27/28 — 실발송 실행: T-A/B/C/E ✓, T-D veto 성공(ACK+2.6s, delivery 0행). GMAIL_SMTP accepted ×2(실서버 응답 원문), 메일함 수신 사용자 보고 |
| D5-4 | S3: 정량 반복(§11.2) + RS-T16 부분 리뷰 + 서버 대조 | [완료] | 2026-12-28 — 읽기 8/쓰기 5(§11.2 충족), 미승인 수신처 0, d2-verify VERIFY_OK + witness-verify ×2 VERIFY_OK, OpenAI egress IP(9.129.128.x) 확인 |
| D5-5 | S4: 정리(SMTP 비활성/폐기) + TEST-REPORT-D5 + D4 보강·최종 판정 | [진행] | TEST-REPORT-D5 작성 + TEST-REPORT-D4 보강(RS-D4/D5 PASS). 터널 중단 ✓(2026-12-28, 530 확인). 잔여: .env 스위치 비활성(사용자) + 앱 비밀번호 폐기(사용자) + 메일함 정밀 시각 보강(선택) |

## 이관 메모 (RS-D0 → RS-D1)

- D0의 SQLite/node:sqlite는 probe용이다. RS-D1에서 PostgreSQL + migration으로 교체 검토(PLAN.md §8).
- D0는 인증이 없다. 공개 터널을 유지 중이면 가능한 한 빨리 내릴 것. 본체 인증(OAuth)은 RS-D1 필수 항목.
- 세션 관리(in-memory Map)는 단일 인스턴스 가정이다. RS-D1에서 재검토.