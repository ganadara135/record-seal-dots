# AGENTS.md — 이 저장소에서 작업하는 AI 에이전트 규칙

## 저장소 경계 (최우선)

- 이 저장소(`record-seal-dots`)는 PLAN.md §3.2에 따라 기존 `record-seal-poc`와 분리된 신규 프로젝트다.
- **기존 record-seal-poc 저장소·컨테이너·배포는 읽기 전용으로 간주하고 수정하지 않는다.**
- **기존 AWS/Lightsail 운영환경, 기존 DB, 기존 블록체인 체인, `demo.sas-security.site`에 접근·변경하지 않는다.**
- DNS 변경 및 외부 공개(터널 기동, 공개 URL 등록)는 **사용자의 명시적 확인 없이는 진행하지 않는다.**
  문서를 작성하는 것은 허용하지만, 실제로 터널을 기동하거나 외부에 노출하는 것은 사용자 승인 후이다.
- 원격 저장소: GitHub **public** 저장소 `ganadara135/record-seal-dots` — 사용자 승인(2026-12-28): **public + main push** 허용(솔로 프로젝트).
  - 비밀정보 **절대 포함 금지** (.env 키·토큰·자격증명 — 히스토리에 포함 금지). `.env`는 gitignore, `.env.example`은 placeholder만 유지.
  - 공개 노출 범위(사용자 인지): 자체/테스트 이메일 주소가 코드·문서에 포함됨.

## 비밀정보

- 어떤 비밀(API 키, 토큰, 앱 비밀번호, OAuth 시크릿)도 코드·테스트·문서·로그·커밋 메시지·프롬프트에 넣지 않는다.
- 실제 값이 필요한 경우 `.env`(Git 제외)에만 두고 `.env.example`에는 placeholder만 작성한다.
- `CLOUDFLARE_TUNNEL_TOKEN` 등 터널 토큰도 동일하게 `.env`로만 관리한다.
- 로그에는 세션 토큰 전문 대신 앞 8자리, 에러는 name+축약 message만 기록한다 (apps/api/src/log.ts 규칙 유지).

## 기능 범위

- RS-D0 범위: health, /mcp, rs_ping, rs_create_test_record, rs_get_test_record만 제공한다.
- 도구 추가·인증 도입·SMTP·위임/정책 엔진은 PLAN.md의 단계(RS-D1 이후) 또는 사용자 지시가 있을 때만 추가한다.
- Gmail 실제 발송은 사용자 명시 승인 시에만 활성화 (PLAN.md §6.3) — 3중 게이트(SMTP_TRANSPORT_MODE + RS_SMTP_ENABLED + 자격증명), 기본 비활성 유지. (RS-D5 실발송 시험 완료 2026-12-27/28 — TEST-REPORT-D5.)
- 보호 정책·상태 판단은 항상 결정론적 서버 코드에 둔다. AI 추론/프롬프트로 판정하지 않는다.

## 개발 관행

- TypeScript strict + `npm run typecheck` 0 오류 유지.
- 동작 변경 시 단위 테스트(`tests/unit/`)와 smoke(`tests/smoke.mjs`)를 함께 갱신하고 실행 결과를 PROGRESS.md에 기록.
- Docker는 `docker compose -p rs-dots-poc` 프로젝트명을 사용하고, 데이터 삭제(`down -v`)·global prune은 금지한다.
- 커밋은 한글 Conventional Commits, 관련 파일만 스테이징, 단계별 분리.
- 시험 로그의 인증 값은 제거하고 실제 결과만 PROGRESS.md에 기록.

## 보고

- 로컬에서 재현 가능한 시험만 "성공"으로 기록한다. 봉봉/ChatGPT 실측 전이면
  "dots 연동 미확인"으로 표시한다 (PLAN.md §11.4).
- 구현 결과가 PLAN.md와 다르면 코드보다 ADR/문서·사용자 승인 기록을 먼저 남긴다.