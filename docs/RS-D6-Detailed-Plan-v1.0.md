# RS-D6-Detailed-Plan-v1.0 — 오류·재시작·호환성 보완, 실증, 보안 정리

- 작성: 2026-12-28 · 상태: **진행 중** (사용자 지시 "1번 진행" = RS-D6 착수)
- 상위: PLAN.md §9 RS-D6 행(D8~D10 예비) + §12 보안·정리 + §13.1 산출물(실증 영상/스크립트)
- 선행 완료: ORB-2~5 (VM 직접 공개 라이브, 커트오버 재시험 PASS — TEST-REPORT-D5 §10)

## D6-S1 오류·재시작·호환성 보완

| ID | 항목 | 방법 | 상태 |
|---|---|---|---|
| S1-1 | **재시작 내성**: VM reboot → 스택·공개 엔드포인트 자동 회복 | `sudo reboot` → SSH 복귀 대기 → compose ps(restart: unless-stopped) + 로컬 curl healthz/portal/issuer + Caddy cert 볼륨 보존 확인 | 진행 중(결과 PROGRESS 기록) |
| S1-2 | 오류·행동 인벤토리 문서화 | 관측 동작 정리: ① 미인증 MCP probe `400 request_error` = OAuth 게이트 설계 동작 ② 내부 issuer `http://…:8080` vs 공개 `https://…` — Caddy XFP로 공개 발급 정상(D5 §10) ③ 로컬 `.env` RS_SMTP_PASS 공백(Gmail 앱 pw 형식) — bash source 불가/compose는 정상 ④ 멀티아키: 브릿지 x86 ↔ A1 arm 동일 compose·이미지 ⑤ EXPIRED artifact = 시험 잔여물(운영 결함 아님) | 대기 |
| S1-3 | 수정 가능한 코드/문서 결함 | 인벤토리에서 코드 결함 판정되는 항목만 수정+테스트(gate 유지: typecheck/unit/integration/smoke) | 대기 |

## D6-S2 실증 (3~5분 영상 또는 시연 스크립트 — PLAN §13.1)

| ID | 항목 | 방법 | 상태 |
|---|---|---|---|
| S2-1 | **시연 스크립트 작성** | docs/DEMO-SCRIPT-v1.md: 씬별 프롬프트+기대 출력+서버 측 증거 대조 지점(§13.2의 3개 메시지 매핑) | 대기 |
| S2-2 | 영상 녹화(선택) | 사용자 스크린 녹화(스크립트 기준) — 산출물 경로 결정 필요 | 사용자 결정 |

씬 초안: 0 인트로(아키텍처 1컷) → 1 Owner Portal 위임 등록 → 2 dots rs_ping(T-1) →
3 rs_create_test_record(L1/L2: 검토창→승인) → 4 L3 veto 시나리오(선택 씬) →
5 Gmail 수신/거부 증거 → 6 Portal receipt·Witness digest 대조 → 7 마감 메시지 3개.

## D6-S3 보안 정리 (데모 완료 후, PLAN §12 — 사용자 승인 하에 실행)

| ID | 항목 | 담당 |
|---|---|---|
| S3-1 | SMTP 게이트 최종 상태: VM `RS_SMTP_ENABLED=false` 확인(현재 닫힘) · 로컬 `.env` 상태 확인 | 나/사용자 |
| S3-2 | **Phase 8 결정**: Oracle SMTP 실발송 재실증 vs 스킵(D5 로컬 실증으로 충분) | 사용자 |
| S3-3 | 결정 결과에 따른 VM `.env` SMTP 자격증명 행 제거 또는 유지 | 나(행 단위) |
| S3-4 | Gmail 앱 비밀번호 폐기 · Agent 연결/위임 폐기 · 테스트 메일/fixture/로그 정리 | 사용자+나 |
| S3-5 | 보안 검토 체크리스트(PLAN §12: 인증 우회/프롬프트 인젝션/분류 오류/중복·경쟁/고립/가용성) 결과 종합 — D3/D4 시험(isolation 등) 재인용 | 나 |

## D6-S4 최종 산출물 검증

| ID | 항목 |
|---|---|
| S4-1 | PLAN §13.1 산출물 체크리스트 대조표 작성(보유/부재/경로) |
| S4-2 | "확인된 기능 및 플랫폼 한계·후속 결정" 섹션 작성(D6 최종 보고 — TEST-REPORT-D6 또는 PROGRESS 속기) |

## 필요한 결정 (사용자)

1. S2: 실증 **스크립트 우선**(기본) + 영상은 선택 — 동의?
2. S3-2: Phase 8 SMTP Oracle 실발송 **재실증 vs 스킵**?
3. S3-4 실행 시점: 데모(스크립트/영상) 완료 확인 후 — 승인 시 진행.