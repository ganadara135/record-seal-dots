# PROGRESS.md — 진행 상황 기록

모든 시각은 UTC(KST = UTC+9). 시험 로그에서 인증 값은 제거하고 실제 결과만 기록한다.

---

## 2026-12-24 — RS-D0 로컬 구현 및 시험 (OpenCode)

### 상태 요약

| 항목 | 상태 |
|---|---|
| RS-D0 로컬 구현·자동 시험 | **완료** |
| MCP Inspector 검증 (CLI) | **완료** |
| 터널/외부 공개 | **미실행** (사용자 확인 필요 — 제한 사항) |
| ChatGPT/봉봉 실측 | **미실행** (사용자 작업 — 절차 문서 작성됨) |
| dots 연동 판정 | **미확인** (RS-T01/RS-T02 NOT_TESTED) |

### 1) 환경 확인

- Windows 11, Node v26.13.0, npm 11.20.0, Docker 29.9.2 (Linux containers), Compose v5.6.1
- 저장소: `C:\works\localLLM\record-seal-dots` (신규, git init만 된 상태, remote 없음)
- 기존 record-seal-poc/AWS/DNS/체인에는 접근하지 않음

### 2) 주요 결정 (ADR성 메모)

| 결정 | 내용 | 근거 |
|---|---|---|
| DB: node:sqlite 내장 모듈 | better-sqlite3 대신 Node 내장 `node:sqlite`(DatabaseSync) 사용 | Windows에 Visual Studio Build Tools가 없어 better-sqlite3 네이티브 컴파일 실패 확인. 내장 모듈은 로컬(Node 26)·Docker(node:26) 모두 네이티브 빌드 없이 동작, 의존성/공격면 최소화. D0 fixture 영속화 요건(재시작 후 보존) 충족. RS-D1에서 PostgreSQL 교체 검토 |
| Docker 베이스: node:26-bookworm-slim | Node 26 LTS | 사용자 로컬 Node 26.13.0과 일치. node:sqlite 경고 없음 |
| MCP 전송: Streamable HTTP stateful 세션 | 공식 SDK `StreamableHTTPServerTransport` + 세션 Map | MCP Spec 표준 동작, ChatGPT 커넥터/Inspector 호환 경로. GET(SSE)/DELETE(세션 종료) 포함 |
| CORS 미도입 | 서버 간 통신(ChatGPT 커넥터, Inspector 프록시)만 전제 | 브라우저 직접 호출 불필요. 필요 시 D1에서 origin 제한 도입 |
| 세션 ID 로깅 | 앞 8자리만 stdout/DB 기록 | 세션 ID는 bearer성 값이므로 전문 보존 금지 |
| label 검증 | 문자 집합(영한숫자/공백/점/괄호/대시/콜론/샵/쉼표) + 64자 + trim + 첫/끝 문자 제한 | 공개 no-auth 엔드포인트의 injection·개인정보·URL 유입 차단 |
| rate limit | 300 req/min (IP 기준), /healthz 제외, body 64KB | PLAN.md §12 D0 운영 원칙(노출 시간·rate limit·요청 크기 제한) |
| Compose 프로젝트명 | `rs-dots-poc` | PLAN.md §3.2 (기존 PoC와 분리) |
| 포트 바인딩 | `127.0.0.1:8787`만 | 외부 노출은 터널 경유만 허용. TRUST_PROXY=true로 실제 IP(X-Forwarded-For) 기록 |

### 3) 구현 내역

- `src/config.ts` — 환경 변수 설정 (HOST/PORT/DB_PATH/TRUST_PROXY/세션·rate limit)
- `src/validation.ts` — label/UUID 검증 규칙
- `src/db.ts` — RecordStore (test_records, mcp_call_log, WAL)
- `src/log.ts` — JSON lines 로거, safeErrorText(비밀 없는 에러 요약), shortId
- `src/tools.ts` — rs_ping / rs_create_test_record / rs_get_test_record (annotation 포함)
- `src/mcp.ts` — McpServer 생성 (instructions 포함)
- `src/server.ts` — Fastify + /healthz + /mcp(POST/GET/DELETE) + 세션 sweep + graceful shutdown
- `tools/call-log.mjs` — 호출 로그 조회 (읽기 전용)
- `tools/persist-check.mjs` — 재시작 전후 영속성 확인
- `Dockerfile` (node:26-bookworm-slim, multi-stage, non-root user), `compose.yaml` (mcp + cloudflared 프로필)
- `tests/unit/*` (10건), `tests/smoke.mjs` (27 checks)
- 문서: README, AGENTS, TASKS, .env.example, docs/D0-CLOUDFLARE-TUNNEL, docs/D0-CHATGPT-PLUGIN-SETUP

### 4) 시험 결과 (실측)

| 시험 | 결과 |
|---|---|
| `npm run typecheck` / `build` | 0 오류 |
| 단위 테스트 `node --test tests/unit/` | **10/10 pass** (config 3, db 3, validation 3 — 라벨 거부 케이스에 \n/\t/URL/이메일/injection 포함) |
| 로컬 서버 smoke (`node dist/server.js`, port 8788) | **27/27 pass** |
| Docker 빌드 (`docker compose -p rs-dots-poc up -d --build`) | 성공, 컨테이너 healthy |
| 컨테이너 smoke (`MCP_BASE_URL=http://127.0.0.1:8787/mcp`) | **27/27 pass** (handshake, 도구 3종+annotation, UUID/ISO 발급, 왕복 일치, 거부 3종, 세션 400/404) |
| **영속성 (컨테이너 재시작)** | record `4383ed52-b7aa-4d8d-8228-b62989fd95be` 생성 → `docker compose restart mcp` → **동일 record 조회 성공** (created_at 보존) |
| **MCP Inspector (CLI)** | `tools/list`: 도구 3종 + 스키마 + annotation 정상. `tools/call`: rs_ping(ok), rs_create_test_record(record `472807b2-7dbe-4661-b4b2-fe864260f6e4`), rs_get_test_record(found=true, label/created_at 일치) |
| MCP 호출 로그 | stdout JSON lines + `mcp_call_log` DB 기록 확인. 컨테이너 내 `call-log.mjs`로 조회 가능. 세션 ID 8자리 축약, 비밀 미포함 확인 |
| 거부 동작 | 잘못된 label(`<script>...`) isError, 잘못된 UUID 형식 isError, 미존재 record isError(found=false), 세션 없는 POST 400, 알 수 없는 세션 404 |

Smoke가 검증한 항목 상세: healthz(200, 내부정보 미노출), initialize, tools/list,
annotation(readOnlyHint 등), rs_ping, 생성→조회 왕복(record_id/label/created_at 일치),
기본 label(`rs-d0-fixture`), trim 동작, 거부 3종, HTTP 세션 검증 2종.

### 5) 제한 사항 준수 확인

- [x] 기존 record-seal-poc 수정 없음 (본 저장소 밖 접근 없음)
- [x] 기존 AWS 운영환경 변경 없음
- [x] DNS 변경/외부 공개 없음 — 터널은 compose 프로필로만 준비, **기동하지 않음**
- [x] 실제 Gmail 발송 없음 — D0 코드에 SMTP 기능 자체가 없음
- [x] 비밀정보 저장/로그 출력 없음 — .env.example은 placeholder만, 로그에 세션 축약/에러 요약만
- [x] 외부 연결 시험용 비민감 고정 데이터만 사용 (label fixture)

### 6) 현재 런타임 상태

- 컨테이너 `rs-dots-mcp` 실행 중, `127.0.0.1:8787` 바인딩, healthy
- 데이터 볼륨: `rs-dots-poc_rs-dots-data` (테스트 record 6건 — 전부 비민감 fixture)
- cloudflared: 미기동 (사용자 승인 대기)

### 7) 사용자 작업 대기 목록

1. **터널 설정·기동** (DNS/외부 공개 확인): docs/D0-CLOUDFLARE-TUNNEL.md
   - Zero Trust에서 토큰 발급 → `.env`의 `CLOUDFLARE_TUNNEL_TOKEN`
   - `docker compose -p rs-dots-poc --profile tunnel up -d cloudflared`
   - Public hostname: `mcp.sas-security.site` → `http://mcp:8787` (DNS CNAME 자동 생성 = 사용자 승인 대상)
   - 외부 네트워크에서 `https://mcp.sas-security.site/healthz` 확인
2. **ChatGPT 플러그인 등록**: docs/D0-CHATGPT-PLUGIN-SETUP.md §1
   - URL `https://mcp.sas-security.site/mcp`, 인증: none (D0). 인증 강제는 즉시 기록 후 중단
3. **일반 ChatGPT read→write→read** (T-1~T-3) 후 서버 로그 대조
4. **봉봉(dots) 동일 절차** (§3) — 성공/실패와 관계없이 §5 양식으로 기록
5. 시험 종료 후 **플러그인 삭제 + 터널 중단** (§6)
6. 결과를 `docs/TEST-REPORT-D0.md`로 저장하고 RS-D0 판정(RS-T01/RS-T02) 결정

### 8) 다음 단계 (사용자 확인 후)

- RS-D0 판정 후 RS-D1 (PLAN.md §9): PostgreSQL 전환, OAuth, Intent/위임 스키마, API 계약.
- 봉봉이 읽기만 지원하거나 막히면 B 경로(Agent Web Portal) 우선 검토 — PLAN.md §2.2.

---

## 2026-12-24 (보충) — DNS 관리 주체 확인(Gabia) 및 quick tunnel 옵션 추가

- 사용자 확인: `sas-security.site` 도메인은 Gabia를 통해 관리 중.
- 조사 결과: Cloudflare Tunnel public hostname 라우팅은 **Cloudflare 호스팅 zone 내
  proxied CNAME**을 요구한다. 터널 CNAME 대상(`<UUID>.cfargotunnel.com`)은
  Cloudflare 내부 전용 주소(사설 ULA)이므로 **Gabia DNS에 CNAME만 추가로는
  도달 불가**(시간 초과/1033/530). 기존 터널 문서의 "zone이 Cloudflare에 있다"
  전제를 수정함.
- 조치:
  - `compose.yaml`에 `quicktunnel` 서비스(profile `quick`) 추가 — DNS 변경 없이
    `trycloudflare.com` 무작위 URL로 D0 즉시 연결 시험 가능. **미기동 상태**
    (기동 자체가 외부 공개 = 사용자 확인 필요).
  - `docs/D0-CLOUDFLARE-TUNNEL.md` 재작성: Gabia-case 분석, 경로 3종 비교
    (옵션 0 quick / 옵션 A_full zone 전체 이전 / 옵션 C `mcp` 서브도메인 위임),
    이전 시 기존 `demo` 레코드 보호 주의사항 포함.
  - `docs/TEST-REPORT-D0.md` 신규 작성(시험 기록 템플릿).
- 추가 확인(2026-12-24, Cloudflare 공식 문서 + API 실측): 옵션 C(서브도메인만
  NS 위임)는 **Enterprise 전용**이다. Enterprise 이외 플랜에서 서브도메인을 별도
  zone으로 추가하면 오류 1116("root domain만 제공")이 발생한다. 문서에서 옵션 C를
  사용 불가로 정정하고, 실행 경로 = 옵션 0(quick) / 옵션 A_full(zone 전체 이전)만
  남겼다.
- 미커밋 변경: `compose.yaml`, `docs/D0-CLOUDFLARE-TUNNEL.md`, `docs/TEST-REPORT-D0.md`(신규), `PROGRESS.md`.
- 상태: quick tunnel 미기동. 안정 도메인(`mcp.sas-security.site`) 사용 여부는
  사용자 DNS 이전 결정 대기.

---

## 2026-12-25 — DNS 이전(사용자 수행) 완료 + 검증

- 사용자가 `sas-security.site` 전체 DNS 레코드를 Cloudflare로 이전 완료
  (옵션 A_full, 사용자 직접 수행).
- 로컬 읽기 전용 검증 결과:
  - NS 레코드: `karsyn.ns.cloudflare.com` / `ned.ns.cloudflare.com` — 이전 반영 확인
  - `demo.sas-security.site` → `13.237.186.125` (기존 AWS IP, DNS only 유지 — 동작 변화 없음),
    HTTPS `200 OK` 확인
  - `mcp.sas-security.site` → NXDOMAIN (터널 public hostname 생성 전의 예상 상태)
  - `rs-dots-mcp` 컨테이너 healthy (`127.0.0.1:8787`)
- 다음 단계 안내: Zero Trust 터널(`rs-d0`) 생성 → `.env` 토큰 저장 →
  `--profile tunnel` 기동 → Public hostname `mcp` → `http://mcp:8787` →
  외부 healthz 확인 → ChatGPT 플러그인 등록(docs/D0-CHATGPT-PLUGIN-SETUP.md).
- 주의: 터널 기동 = 외부 공개이므로 사용자가 직접 실행하거나 별도 확인 후 진행.
  터널 토큰은 `.env`에만 저장(비밀). 안정 도메인 경로가 열렸으므로 quick tunnel은
  선택 사항(폴백)이 됨.

### 2026-12-25 (속기) — 공개 URL 경로 검증 (사용자 터널 기동 완료)

- 사용자가 1~4단계 완료: 터널 `rs-d0` 생성, `.env` 토큰 저장, cloudflared 기동,
  public hostname `mcp.sas-security.site` → `http://mcp:8787` 매핑.
- 이 PC에서 공개 URL 경유 검증 결과:
  - `GET https://mcp.sas-security.site/healthz` → 200 `{"status":"ok",...}`
  - MCP smoke 테스트 (`MCP_BASE_URL=https://mcp.sas-security.site/mcp`) → **27/27 pass**
  - 서버 로그: 실제 클라이언트 IP(사용자 공인 IP)가 X-Forwarded-For로 기록됨 —
    TRUST_PROXY=true 정상 동작 확인. 세션·record_id·거부 케이스 로그 정상.
- 판정: **DNS → Cloudflare edge → tunnel → 로컬 서버 전체 경로 검증 완료.**
  RS-D0의 "격리된 외부 HTTPS 시험 경로 연결"(PLAN.md §2.3 항목 3) 충족.
- 다음: ChatGPT 플러그인 등록(docs/D0-CHATGPT-PLUGIN-SETUP.md) → 일반 ChatGPT
  T-1~T-3 → 봉봉 시험 → TEST-REPORT-D0.md 기록 → 시험 후 터널 중단.

### 2026-12-25 (속기 2) — 일반 ChatGPT T-1~T-3 검증 (RS-T01-GPT / RS-T02-GPT PASS)

- 사용자가 커스텀 MCP 플러그인 등록 후 일반 ChatGPT에서 T-1~T-3 수행.
  서버 로그(mcp_call_log + stdout) 대조 결과:
  - 등록 검증(16:13:49 UTC): OpenAI egress IP(9.129.43.x) initialize + tools/list — 도구 발견 성공
  - T-1 `rs_ping`(16:18:37): session `4f9f8f7a`, ok
  - T-2 `rs_create_test_record`(16:18:54): session `582ae5dd`, label "T-2",
    record_id `ed878c2e-98e3-4e28-98f4-a1920222d460` 서버 발급
  - T-3 `rs_get_test_record`(16:19:19): session `d202842d`, T-2와 **동일 record_id**
    found=true — write→read 왕복 일치
  - 호출원은 모두 OpenAI egress IP 풀(9.129.43.18~29) — X-Forwarded-For 기록 정상,
    사용자 home IP와 구분됨
- 판정: **RS-T01-GPT PASS, RS-T02-GPT PASS** (경로 C = 일반 ChatGPT)
- 관측 사항:
  1. ChatGPT 커넥터가 initialize 전에 `server/discover` 프로브를 보냄 → 우리 서버는
     400(세션 없음) 반환 → ChatGPT가 initialize로 폴백하고 정상 진행. D0 무영향,
     D1에서 MCP 프로토콜 호환성 검토 항목으로 기록.
  2. ChatGPT는 대화 턴마다 세션을 생성/종료함 — stateful 세션 구현과 호환 확인.
  3. 12:33~12:36 UTC 구간은 로컬 직접 호출(사용 안내의 Inspector CLI 예제, label
     "내-테스트")으로 확인됨 — Docker 게이트웨이 IP(172.20.0.1)로 기록(직접 접속이라
     XFF 없음). 정상.
- 다음: 봉봉(dots) 시험 → TEST-REPORT-D0.md 보강 → 최종 판정 → 터널 중단/플러그인 정리.

### 2026-12-25 (속기 3) — 봉봉(dots) 시험 성공 — RS-D0 최종 판정: PASS (경로 A)

- 사용자가 봉봉(dots)에서 T-1~T-3 동일 절차 수행, 3 모두 성공. 서버 로그 대조
  (2026-12-24 16:26 UTC):
  - T-1 `rs_ping`(16:26:09): session `0f1c99f5`, ok
  - T-2 `rs_create_test_record`(16:26:12): session `b8d51d9f`, label "Dots-T02-test",
    record_id `9e955836-28f6-4115-82e5-151bc5bd5edf` 서버 발급
  - T-3 `rs_get_test_record`(16:26:15): session `bd665710`, **동일 record_id**
    found=true — write→read 왕복 일치
  - 호출원: OpenAI egress IP 풀(9.129.43.16~31). 일반 ChatGPT와 동일한
    `server/discover` 프로브 → initialize 폴백 패턴, 턴별 세션 생성/종료 관찰.
- 판정: **RS-T01-DOTS PASS, RS-T02-DOTS PASS → RS-D0 최종 판정 PASS (경로 A:
  커스텀 MCP Plugin → 봉봉)**. 상세 증거: docs/TEST-REPORT-D0.md.
- PLAN.md §2.3 "A 또는 B의 가상 쓰기까지 성공하면 D1~D5를 우선 진행한다" →
  **RS-D1 착수 권장** (사용자 승인 대기).
- 주의: D0는 읽기/쓰기 각 1회 수행 — PLAN.md §11.2 "각 3회 이상 반복" 정량 목표는
  D5 실증 항목임.
- 남은 작업(사용자): 터널 중단(`--profile tunnel stop cloudflared`), ChatGPT 플러그인
  삭제, (선택) DNS의 mcp CNAME 레코드 제거 — 미정리 시 no-auth 서버가 계속 공개 노출됨.

### 2026-12-25 (속기 4) — 시험 후 정리: 터널 중단

- 사용자 지시(남은 작업 1번)에 따라 `docker compose -p rs-dots-poc --profile tunnel stop cloudflared` 실행.
- cloudflared 컨테이너 **중지 확인** ("Container rs-dots-poc-cloudflared-1 Stopped").
  D0 no-auth 서버의 외부 노출 종료.
- `mcp` 컨테이너는 로컬 루프백(127.0.0.1:8787)으로 유지 — 외부 노출 없음.
- 공개 URL 비활성 검증(2026-12-25, 터널 중단 직후): `https://mcp.sas-security.site/healthz` →
  **Cloudflare error 1033** (터널 커넥터 없음) — 외부 도달 종료 확인.
  CNAME 레코드는 아직 존재(터널 재사용 시 그대로 동작).
- 사용자 잔여 작업:
  - ChatGPT에서 `Record Seal D0 (test)` 플러그인 삭제
  - (선택) Cloudflare DNS `mcp` CNAME — RS-D1 터널 재사용 계획이면 유지, 아니면 제거
  - `.env` 터널 토큰: RS-D1까지 보관, 프로젝트 종료 시 폐기 (PLAN.md §12)

### 2026-12-25 (속기 5) — RS-D1 착수: ADR 3종 제안 (사용자 검토 대기)

- 사용자 지시("커밋하고 다음 작업 진행")에 따라 RS-D1 착수.
- PLAN.md §8.3 절차에 따라 구현 전에 ADR 작성·사용자 검토:
  - `docs/ADR-001-SCOPE.md`: D1 범위 고정 — monorepo 재편(§8.1), PostgreSQL 16 +
    migration(§5.1 스키마), OAuth(/mcp 인증 필수화), fixture 시스템, API 계약.
    제외: 정책 Core(D2), Witness/SMTP(D3), Portal(D4), 실발송(D5), 체인(후속).
    D0 probe 도구 3종은 유지(연결 재시험용), no-auth 공개 패턴 폐기.
  - `docs/ADR-002-AUTH.md`: **Keycloak dev realm 권장** — Agent(rs-agent,
    code+PKCE)/Owner(rs-owner) 클라이언트·audience·scope 분리, 터널
    public hostname 2개(mcp, auth), MCP OAuth 2.1(SDK protection).
    미해결: ChatGPT 커넥터 OAuth 세부(callback 형식, 동적 registration)는
    D1 실측 후 보강.
  - `docs/ADR-003-ENFORCEMENT.md`: 불변식 10개 고정 — 결정론적 Core, 노출 범위,
    소유권 격리, 멱등성, JCS+SHA-256 digest 바인딩, fixture 불변, 잠금 순서,
    상태 머신 1:1, 감사 한계 문서화, 로그 원칙.
- TASKS.md에 RS-D1 세부 분해(D1-1~D1-7) 추가.
- **다음: 사용자 ADR 검토 → 승인 시 D1-2(구조 재편)부터 구현.**

### 2026-12-25 (속기 6) — RS-D1 세부 계획서 v1.0 작성 (사용자 검토 대기)

- 사용자 요청에 따라 `docs/RS-D1-Detailed-Plan-v1.0.md` 작성:
  - 기술 설계 결정 9건(D-1~D-9): npm workspaces monorepo, PostgreSQL 16 + node-pg-migrate
    (ORM 없음), Keycloak 26, jose 기반 토큰 검증, audience 정책, RFC 8785 방식 canonical JSON,
    D0 probe의 pg 이관, 서비스명 api 개명 등
  - 변경 후 저장소 구조 트리 + D1-2~D1-7 워크 패키지(각 수용 기준·커밋 계획·리스크)
  - compose 토폴로지: postgres/keycloak 호스트 포트 미노출(터널 경유만)
  - 시험 매트릭스: 단위 5 + 권한 차단 통합 10(I-1~I-10) + 수동/실측 3(M-1~M-3)
  - 실행 단계 S1~S5 + 단계별 게이트, 리스크·오픈 쿼스천 7건, 사용자 결정 항목 7건
- 사전 설계 조사: SDK 1.32 auth 모듈 확인 — `OAuthTokenVerifier`/`AuthInfo` 인터페이스 존재,
  `requireBearerAuth` 미들웨어는 Express 전용(Fastify 불가), StreamableHTTP transport는
  `req.auth` 전달 지원 → 결정 D-4(jose 자체 검증기 + SDK 인터페이스) 근거 확보.
- ADR 3종 + 계획서는 모두 **제안 상태** — 사용자 검토(계획서 §10 체크리스트) 후 착수.

### 2026-12-25 (속기 7) — 사용자 검토 승인 + S1 착수

- 사용자 승인(결정 항목별): **(1) Keycloak 선택 (2) npm workspaces + node-pg-migrate +
  pg(ORM 없음) (3) auth.sas-security.site 서브도메인 진행 (4) .env 시크릿 사용자 직접
  생성 (5) ChatGPT 플러그인 재등록 + 봉봉 재시험.**
- ADR-001/002/003, RS-D1-Detailed-Plan-v1.0 상태 → "승인"으로 변경, 계획서 §10 체크리스트 완료 처리.
- **S1(D1-2 구조 재편) 착수** — 결과·게이트는 속기 8에 기록.

### 2026-12-25 (속기 8) — S1 (D1-2 구조 재편) 완료 — 게이트 전체 통과

- 모노레포 재편 (npm workspaces):
  - `src/*` → `apps/api/src/*`, `tests/unit` → `apps/api/tests/unit` (git mv — 히스토리
    rename 감지. 상대 import 깊이가 동일해 코드 수정 불필요)
  - 신규 패키지: `@rs-dots/contracts`, `@rs-dots/core` (S1 스캐폴드 — 실제 구현은 D1-6)
  - `tsconfig.base.json`(공유, declaration:true) + 패키지별 tsconfig(extends)
  - 루트 package.json: workspaces + orchestration 스크립트(build 순서 contracts→core→api),
    devDeps: sdk(smoke/persist-check용), typescript, @types/node
  - SERVER_VERSION 0.1.0 → 0.2.0
- Dockerfile: 워크스페이스 멀티스테이지 빌드(매니페스트 우선 복사 — 레이어 캐싱).
  tools/는 빌드 컨텍스트에서 복사(첫 빌드에서 --from=build 오기로 실패 → 수정).
- compose.yaml: 서비스 `mcp` → `api`, 컨테이너 `rs-dots-api`, 이미지
  record-seal-dots-api:0.2.0, quicktunnel URL `http://api:8787`.
  ⚠️ **대시보드 public hostname 값(`http://mcp:8787`)은 S5 터널 재기동 전
  `http://api:8787`로 갱신 필요** (사용자 작업 — 터널 문서에 안내 추가됨).
- 문서 갱신: README(경로·서비스명), AGENTS(log.ts 경로), 터널/플러그인 가이드(서비스명),
  ADR-003(경로 참조). 과거 기록(PROGRESS 이전 항목, TEST-REPORT-D0)은 원본 유지.
- **게이트 결과**:
  - typecheck: 3개 패키지 0 오류
  - 단위 테스트: 10/10 pass (workspaces 경유 `node --test`)
  - Docker 빌드 성공, `rs-dots-api` healthy
  - smoke: **27/27 pass** (신규 컨테이너)
  - 볼륨 연속성: test_records 21건 보존(sqlite 볼륨 공유), D0~Dots 호출 로그 전수 확인
- 다음 S2(D1-3 PostgreSQL) 진입 조건: **사용자의 .env 시크릿 생성**
  (POSTGRES_PASSWORD, KC_BOOTSTRAP_ADMIN_PASSWORD, RS_OWNER_CLIENT_SECRET,
  RS_TEST_CLIENT_SECRET — 계획서 §9-5, 사용자가 직접 관리, OpenCode 열람 안 함).

### 2026-12-25 (속기 9) — S2 (D1-3 PostgreSQL + migration, D1-5 fixture) 완료 — 게이트 전체 통과

- 사용자가 `.env`에 `POSTGRES_PASSWORD` 생성(URL-safe — OpenCode 열람하지 않음).
- 구현:
  - **node-pg-migrate 9.0.1**(api 런타임 의존성) + SQL 파일 migration
    (v9 `-- Up/Down Migration` 마커 형식):
    - `db/migrations/001_init.sql` — §5.1 스키마(principals, agent_connections,
      intents, delegations, fixtures, requests, audit_events) + probe 분리
      (probe_records, mcp_call_log) + 멱등성 UNIQUE(connection_id, idempotency_key)
      + CHECK/FK/인덱스
    - `db/migrations/002_seed_fixtures.sql` — 비민감 fixture 2종
      (PUBLIC_FIXTURE_01, RESTRICTED_FIXTURE_01). digest = SHA-256(seeded_content),
      fixture 변경은 새 마이그레이션 원칙
  - `apps/api/src/db/`(pool/store/migrate/index) — sqlite RecordStore → pg async
    교체, **시작 시 자동 migration** + 실패 시 fail-fast
  - config: `DATABASE_URL` 필수화(dbPath 제거), tools/server async 전환
  - `tools/call-log.mjs` → pg 기반(container exec 전용 — postgres 호스트 미노출)
  - compose: `postgres:16-alpine`(호스트 포트 없음, pg_isready healthcheck,
    `:?` 가드), api `DATABASE_URL` 배선, rs-dots-data 마운트 제거(레거시 볼륨은
    디스크 보존 — §9-7 사용자 결정)
  - 편차 기록: fixture 시드를 별도 db/seed 대신 **migration 002로 흡수**(결정론적
    단일 흐름) — db/seed 디렉터리는 D2 필요 시 도입
- 게이트 결과:
  - typecheck 3패키지 0 오류, 단위 **8/8**(config 테스트 DATABASE_URL 필수화 반영,
    sqlite db 테스트는 통합으로 이동)
  - 통합 **9/9**(컨테이너 내 `rs_api_test` DB: 스키마 10테이블, 시드 digest 일치,
    멱등성 23505, UNIQUE 범위(다른 connection 동일 key 허용), FK 23503, CHECK 23514)
    - 첫 실행 실패 → 수정: 테스트 hook이 테스트 DB에 migration 직접 적용
      + fixtures는 truncate 제외(시드 보존)
  - smoke **27/27**(PostgreSQL 백엔드), api·postgres 모두 healthy
  - 시작 자동 migration 확인: schema_migrations에 001_init, 002_seed_fixtures 기록
  - psql 접근 확인(10테이블, fixture digest prefix, probe_records 3건)
  - 재시작 영속성: record `d70c4436-109a-4d16-a0b8-bfc708e04838` — api 재시작 후
    조회 성공
- S3 사전 조건(사용자): `.env`에 `KC_BOOTSTRAP_ADMIN_PASSWORD`,
  `RS_OWNER_CLIENT_SECRET`, `RS_TEST_CLIENT_SECRET` 추가 (S3 게이트 시험에만 필요 —
  코드 작업은 즉시 가능).

### 2026-12-25 (속기 10) — S3 (D1-4 Keycloak + OAuth) 완료 — 게이트 전체 통과

- 사용자가 `.env`에 시크릿 3종 추가(KC_BOOTSTRAP_ADMIN_PASSWORD, RS_OWNER_CLIENT_SECRET,
  RS_TEST_CLIENT_SECRET — OpenCode 열람하지 않음).
- 구현:
  - **Keycloak 26.5**(quay.io, 이미지 태그 고정 — 실측 26.5.7) production 모드,
    `KC_HOSTNAME_STRICT=false`(S3 내부 전용 issuer `http://keycloak:8080/realms/rs-d0`).
    S5에서 `KC_HOSTNAME=auth.sas-security.site` + `KC_PROXY_HEADERS=xforwarded` +
    공개 issuer로 전환(계획서 §8-2 / M-1 실측).
  - `db/keycloak/bootstrap-db.mjs`(one-shot: keycloakdb 생성 — 결정 D-5),
    `rs-d0-realm.json` + `bootstrap.mjs`(idempotent): realm, client scopes
    (rs.tools.read/rs.tools.write/rs.owner), 클라이언트 rs-agent(public+PKCE S256,
    redirect URI는 S5 실측 후 등록)/rs-owner(confidential)/rs-test-client(service account,
    **scope 요청 기반 발급** — default 스코프 제거 동기화 포함), audience mapper(rs-api).
  - `apps/api/src/auth/verifier.ts`(jose: JWKS/issuer/audience/alg allowlist/scope any-of),
    `middleware.ts`(Fastify preHandler → `req.raw.auth` 주입 — SDK transport 지원 확인됨,
    401+WWW-Authenticate / 403 insufficient_scope, 토큰 원문 로그 금지).
  - `apps/api/src/routes/stubs.ts`: `/api/agent/*`(tools 스코프), `/api/owner/*`(owner 스코프)
    계약 스터브 — 스코프 가드 + 501(구현은 D2/D4).
  - config: `KEYCLOAK_ISSUER` 필수, `RS_API_AUDIENCE`(기본 rs-api), `RS_PUBLIC_BASE_URL`.
  - `/.well-known/oauth-protected-resource` 메타데이터 라우트(공개).
  - smoke.mjs: 인증 모드 신설(client_credentials — 전체 30 checks) / 호스트 비인증 모드(6 checks).
    tools/persist-check.mjs: 토큰 지원.
  - compose: keycloak/db-bootstrap/kc-bootstrap 서비스 + api env/depends_on 배선
    (api는 kc-bootstrap 완료 후에만 기동 — fail-fast).
- 구현 중 수정(기록):
  1. Keycloak production 모드는 hostname 필수 → `KC_HOSTNAME_STRICT=false`(S3 내부 구성).
  2. 헬스 엔드포인트는 관리 인터페이스(**9000**)의 `/health/ready` + 이미지에 curl 없음 →
     bash `/dev/tcp` 기반 healthcheck.
  3. realm JSON 유효하지 않은 필드(`loginWithAllowed`) → Jackson 400 → 제거.
  4. audience mapper 멱등성(config 형태 불일치로 재실행 시 409) → 이름 검사 + 409 허용.
  5. **Keycloak default client scope는 토큰에 항상 포함** → owner 전용 토큰 격리 실패(I-3) →
     rs-test-client를 default 없음 + 요청 기반 발급으로 변경, bootstrap에 default 제거 동기화 추가.
- 게이트 결과:
  - typecheck 0 오류, 단위 **8/8**(config: KEYCLOAK_ISSUER 필수화 테스트 추가)
  - 통합 **18/18** — 권한 차단 I-1~I-9 전부 통과: 비인증 401+WWW-Authenticate, tool 토큰
    initialize 200+세션 헤더, owner 토큰→/mcp 403, tool→owner API 403, 스터브 501,
    변조 토큰 401, 공개 라우트(healthz/metadata) 200
  - 호스트 smoke(비인증 모드) **6/6**: healthz 공개, `/mcp` 401, metadata 200
  - smoke 인증 모드 **30/30**(네트워크 내 client_credentials 토큰 — MCP 전체 suite)
  - 재시작 영속성: record `188b6faf-4866-4356-a5f5-7ae717b6fc72` — api 재시작 후 조회 성공
  - call-log: 인증 호출 기록 확인(세션 축약, 토큰 원문 없음)
  - 스택: api/keycloak/postgres 모두 healthy
- S4/S5 이관:
  - I-6(만료 토큰)·I-8(audience 불일치) → S5 실측 항목(auth.test.mjs에 이관 기록)
  - ChatGPT 커넥터 OAuth 세부(callback 형식, 동적 registration 지원 여부) → S5 실측 → ADR-002 보강
  - rs-agent redirect URI → S5 실측 후 등록
- 다음 S4(D1-6): packages/contracts 실제 스키마(MCP 도구 4종+REST 계약), packages/core
  상태 머신(§5.2 1:1)/canonical JSON(RFC 8785)/digest, 단위 테스트.

### 2026-12-25 (속기 11) — S4 (D1-6 contracts + 상태 머신 코어) 완료 — 게이트 전체 통과

- **packages/contracts**(실제 스키마):
  - states: 상태 12종(§5.2), 종단 7종, 보호 수준 L0~L3(§4.2), action_type(send_test_email),
    fixture 분류, UUID 계약 — DB CHECK(001_init)와 동일 집합
  - errors: 에러 봉투 `{error, message?, request_id?}` (내부 상세 포함 금지)
  - mcp-tools: **도구 7종 계약 레지스트리** — active 3(probe, 현행 동작과 일치 검증) +
    contract-only 4(rs_get_scope/rs_list_test_contacts/rs_request_action/rs_get_request_status,
    §6.1 예시 페이로드 포함), kind(read/write) — D2 등록 시 annotation 기준
  - rest: §6.2 agent/owner 경로 요청·응답 계약 (핸들러 구현은 D2/D4)
- **packages/core**(순수 함수, I/O 없음):
  - state-machine: §5.2 전이표 1:1 (Record<RequestStatus,...> — 12 상태 전체 열거를
    컴파일 시 강제), nextStates/canTransition/assertTransition/isTerminal,
    InvalidTransitionError
  - canonical: RFC 8785(JCS) 방식 직렬화(결정 D-8) — 키 UTF-16 코드유닛 정렬, ES number
    직렬화, 비유한 number/배열 undefined/Date/클래스 인스턴스 거부
  - digest: sha256Hex/digestOf — **고정 벡터 박제**(canonical/digest 3건 + sha256 잘 알려진
    벡터 2건), fixture digest 규칙(002 원문 규칙) 정합 테스트 포함
- 시험: api 8 + contracts 7 + core 13 = **단위 28/28 pass**, typecheck/build 3패키지 0 오류.
  런타임 무변경(api 불변, contracts 소비는 D2) — 스택 재기동 불필요, S3 게이트 결과 유지.
- D2 이관: api의 contracts 실소비(도구 registration/검증), 위임 판정, idempotency 집행.
  apps/api validation.ts의 UUID 패턴은 향후 contracts로 통합.
- 다음 S5(D1-7 잔여, 사용자 실측): 터널 hostname 2번째(`auth.sas-security.site` →
  `http://keycloak:8080`) 추가 + `mcp` hostname 값 `http://api:8787` 갱신(대시보드),
  ChatGPT 플러그인 재등록(OAuth), 봉봉 재시험, I-6/I-8 실측, ADR-002 보강.

### 2026-12-25 (속기 12) — S5 구성 전환 완료 (OpenCode 작업분) — 로컬 게이트 재실행 전체 통과

- **Keycloak 공개 issuer 전환**(계획서 §8-2 2단계 방식 실행):
  - keycloak env: `KC_HOSTNAME=auth.sas-security.site`, `KC_PROXY_HEADERS=xforwarded`,
    `KC_HOSTNAME_STRICT=false`(터널 경유에도 Host: keycloak:8080로 도달 — strict 모드는 거부함)
  - api env: `KEYCLOAK_ISSUER=https://auth.sas-security.site/realms/rs-d0`(iss 클레임 검증),
    `KEYCLOAK_JWKS_URL=http://keycloak:8080/realms/rs-d0/protocol/openid-connect/certs`
    (내부 JWKS 조회 — **split-horizon**), `RS_PUBLIC_BASE_URL=https://mcp.sas-security.site`
  - config.ts: `KEYCLOAK_JWKS_URL` 선택 환경 변수 추가(미설정 시 issuer 파생 — S3 호환)
- **시험 스크립트**: 토큰 발급 요청에 `X-Forwarded-Proto: https` 헤더 균일 첨부
  (Keycloak xforwarded 모드에서 issuer scheme 결정 — 미전송 시 http scheme 발급되어
  api 검증과 불일치. smoke/persist-check/auth.test 3종 적용)
- 게이트 결과(스택 재기동 후 재실행):
  - typecheck 0 오류, 단위 **28/28**(config 테스트에 JWKS override 추가)
  - 통합 **18/18** — **공개 issuer 검증 통과**: 내부 토큰 발급(XFP 헤더) →
    iss=https://auth.sas-security.site/realms/rs-d0 → api 공개 issuer 검증 일치 →
    권한 차단 매트릭스 그대로 통과
  - smoke 인증 모드 **30/30**, 호스트 비인증 모드 **6/6**(401+WWW-Authenticate)
  - call-log 정상(probe_records 11건), DB 무변경(postgres 볼륨 유지 — S3 영속성 검증 유지)
- **docs/D1-CHATGPT-OAUTH-SETUP.md 작성**: 사용자 실측 절차 일체 —
  터널 hostname 2종 갱신/추가, 외부 도달성 확인(issuer M-1 포함), Keycloak rs-d0
  realm 사용자 생성, redirect_uri 실측 캡처 절차(invalid redirect_uri 오류 시
  브라우저 URL에서 복사 → OpenCode 등록), DCR 강제 시 BLOCKED 결정 트리(우회 금지),
  플러그인 등록, T-1~T-3, 봉봉 재시험, 서버 대조 체크리스트, 기록 양식, 정리.
- **잔여(사용자 실측)**: 터널 대시보드 hostname 갱신(`mcp`→`http://api:8787`) +
  `auth` 추가 → 터널 기동 → Keycloak 사용자 생성 → 플러그인 등록(OAuth) →
  일반 ChatGPT → 봉봉 재시험 → TEST-REPORT-D1 기록 → cleanup.

### 2026-12-25 (속기 13) — ChatGPT OAuth 연결 실패 진단 + 수정 (M-1 완료)

- 증상: 플러그인 reconnect 시 "This app does not provide a browser setup URL right now".
- 대시보드 수정 경과: 최초 구설정 잔존(`http://mcp:8787`, `http://keycloak:550` 오타) →
  사용자 삭제/재추가로 해결, 양 hostname 정상화 확인.
- **M-1 실측 완료**: issuer = `https://auth.sas-security.site/realms/rs-d0` (**https 확인**),
  RFC 8414 + OIDC discovery 모두 제공, scopes_supported에 rs.tools.read/write·rs.owner 포함.
- 진단(tools/oauth-probe.mjs, 공개 URL 실측):
  1. **DCR 403(근본 원인)** — Keycloak 익명(anonymous) 클라이언트 등록이 'Trusted Hosts' 정책에
     거부됨(기본 신뢰 호스트 목록 비어 있음). OpenAI 공식 문서 확인: ChatGPT는
     정적 자격증명 → CIMD → **DCR** 순으로 클라이언트를 등록하며, DCR 미구성 시
     브라우저 승인 URL을 구성할 수 없게 됨 → 관측된 에러와 일치.
  2. metadata `resource` 필드가 origin만 반환 — MCP canonical URI(서버 전체 URL)
     검증 클라이언트에서 거부 위험.
  3. RFC 9728 접미사 경로 변형(`/.well-known/oauth-protected-resource/mcp`) 404 —
     경로를 파생해 조회하는 클라이언트 위험.
- 수정(OpenCode):
  - config `RS_RESOURCE_URL`(기본 `${RS_PUBLIC_BASE_URL}/mcp`) — metadata resource = canonical URI
  - metadata 라우트 접미사 와일드카드 추가
  - tools/oauth-probe.mjs 영구화(진단 도구)
  - auth.test I-9에 접미사 변형 검사 추가
  - 게이트: 단위 28/28, 통합 18/18, probe [2][3] 수정 확인
- 외부 조사(해결 재료): ChatGPT callback 호스트 = **chatgpt.com**
  (공유 `connector_platform_oauth_redirect` / 커넥션별 `connector/oauth/{id}`),
  Keycloak 관리 콘솔 경로: Clients → Client registration → Anonymous access policies →
  Trusted Hosts(chatgpt.com 추가, sender-match off, Client URIs Must Match on) +
  Allowed Client Scopes(rs.tools.read/write/owner 추가).
- **잔여(사용자)**: 위 Keycloak 관리 콘솔 설정 후 reconnect 재시도.
  보안 메모: 익명 DCR 활성은 chatgpt.com redirect 클라이언트의 제3자 등록을 허용 —
  PoC 기간 한정(비민감 fixture·단기 터널·Consent Required 유지), 종료 후
  자동 등록 클라이언트 삭제 + 설정 원복 + 터널 중단.

### 2026-12-25 (속기 14) — ChatGPT DCR 연결 실패 근본원인 확정 + 수정 (계속)

- 증상: reconnect → "This app does not provide a browser setup URL right now"
  (브라우저 인증 화면 미개방).
- 증거 체인(probe/시뮬레이션):
  1. Keycloak 26.5: RFC 8414 + OIDC discovery 정상, authorization/registration
     endpoint 정상, PKCE S256 ✓, authorization_response_iss_parameter_supported=true
     (RFC 9207 → ChatGPT stable redirect `connector_platform_oauth_redirect` 사용 —
     chatgpt.com trusted host로 커버됨).
  2. DCR 시뮬레이션: chatgpt.com redirect + no scope → **201**, rs.tools.* scope →
     **201**, realm defaults(email/profile/offline_access) → **201**,
     **openid 포함 → 403 'Allowed Client Scopes'** ← 근본 원인.
  3. OpenAI 공식 문서: AS discovery가 OIDC scopes를 advertise하면 ChatGPT가 기본
     요청. Keycloak 공식 MCP 가이드: "Keycloak does not support ChatGPT's CIMD" →
     **DCR이 유일한 등록 경로**.
  4. CoDNA(Keycloak 26.8 현장 검증) 레시피와 일치: "openid among the allowed client
     scopes, which every MCP client asks for and Keycloak refuses by default".
- 수정 적용(bootstrap.mjs 멱등 확장, 실행 완료):
  a. `openid` client scope 생성 — 정책 허용 목록 등록용(빈 스코프, mapper 없음)
  b. rs.tools.read/write/owner client scope에 audience mapper(rs-api) — **DCR로
     생성되는 클라이언트의 토큰 aud=rs-api 보장**(api 검증 요건). provider id는
     `oidc-audience-mapper` — 26.5에 scope 전용 provider 없음(`oidc-audience-scope-mapper`
     404 — 실측 확인 후 정정).
  c. discovery advertisement 축소 — include.in.openid.provider.metadata=false
     (roles/web-origins/organization/service_account/basic/acr/address/phone/
     microprofile-jwt). **26.5에서 효과 확인**: scopes_supported가
     [openid, profile, email, offline_access, rs.tools.read, rs.tools.write,
     rs.owner] 최소 집합으로 축소됨 (service_account 요청 차단 — CoDNA 검증 이유).
- 회귀: 통합시험 18/18 통과(audience mapper가 rs-test-client 토큰 흐름 무영향).
- resource parameter(RFC 8707): Keycloak resource-indicators 실험 기능 **off 유지** —
  on이면 미설정 리소스에 invalid_target 거부 위험. off면 resource 무시 →
  aud는 audience mapper(rs-api)에서 결정 → api 검증과 일치.
- 잔여(사용자 콘솔 1단계): Allowed Client Scopes 허용 목록에 **openid** 추가
  (client scope는 이미 생성됨 — 선택 가능 상태).
- 정리 대상: 시뮬레이션 등록 클라이언트 3종("ChatGPT Connector Sim",
  "ChatGPT Connector Sim 2", "ChatGPT Connector Sim Defaults") 삭제.

### 2026-12-25 (속기 15) — ChatGPT authorize 실패(Invalid scopes) 근본원인 + 수정

- Keycloak 로그 증거:
  - 13:41 DCR 403(openid 허용목록 미포함 — 사용자 1단계 적용 전 시점) → 이후 적용되어
    **DCR 성공**: ChatGPT 클라이언트 `80b39dae-dc0e-4087-8c18-55a5f74c7bd4`(name "ChatGPT",
    redirect=stable `connector_platform_oauth_redirect` — RFC 9207 경로 사용 확인).
  - 13:58/14:01 브라우저 authorize 요청 도달:
    `Invalid scopes: openid email offline_access rs.tools.read rs.tools.write rs.owner`
  - 클라이언트 스코프 배정 검사(진단): DCR 클라이언트에는 realm default
    (web-origins/acr/roles/profile/basic/email + optional)만 배정 —
    **rs.tools.*/rs.owner 미배정** → authorize 거부. ChatGPT는 DCR scope 필드에
    rs.tools.*를 넣지 않고 authorize 시점에(resource metadata 기반) 요청하는 동작 확인.
- 수정:
  - bootstrap.mjs `ensureRealmDefaultScope` — rs.tools.read/write/owner를 **realm-level
    default**로 지정(endpoint `default-default-client-scopes` — API 명세 확인).
    신규 DCR 클라이언트에 자동 배정.
  - **일회성 운영 조치**: 기존 ChatGPT 클라이언트(80b39dae)에 3 스코프 default 부여
    (204×3) — realm default는 기존 클라이언트에 소급 미적용.
  - api error handler에 content-type/accept/ip 로그 추가 — 415(Unsupported Media Type,
    13:57~58 POST /mcp 4회) 추적용. 원인 미확정, 재발 시 실제 값 확인 가능.
- 회귀: 통합 18/18 (I-3 owner 격리 유지 — realm default는 기존 클라이언트 무소급 +
  bootstrap default-clear 동기화).
- 관측 메모: 13:40:15 initialize 200 (ip 172.20.0.6, 내부) — 시험 컨테이너로 추정,
  ChatGPT 아님(외부 XFF 없으면 내부 IP 기록).
- **잔여(사용자)**: rs-owner-demo 사용자 존재 확인(작업 4 미확인 상태) → ChatGPT
  reconnect 재시도(플러그인 재추가 불필요 — 현재 클라이언트 수정 완료).
  예상: 브라우저 Keycloak 로그인 → (Temporary ON이면 비밀번호 변경) → consent →
  복귀 → 도구 3종.

### 2026-12-26 — ChatGPT OAuth 연결 성공 (S5 마일스톤)

- 사용자 보고: 연결 성공. 서버 측 증거(2026-12-25 14:57 UTC):
  - OpenAI egress(9.129.43.x) → /mcp: `server/discover` 프로브(400 — 무해) →
    세션 initialize ×2 **200** → notifications/initialized 202 → **tools/list 200**
  - tools/list 200 = Bearer 토큰 검증 통과 → **OAuth 전 과정(DCR → 로그인 →
    consent → 토큰 발급 → MCP 호출) 종단 성공**.
- 415 미스터리 해소: ChatGPT가 `Content-Type: application/octet-stream`(accept */*)
  프로브 1회 → 415 → **무해**(이후 JSON-RPC 흐름은 성공). 이전의 "no browser setup
  URL" 에러는 Invalid scopes 때문이었고 415와 무관. 수정 불필요(관찰 기록만).
- DCR 출처 IP 통찰: CLIENT_REGISTER* 이벤트의 ipAddress = 사용자 home IP →
  **ChatGPT는 DCR을 브라우저 측에서 수행** → sender-match check off가 정답이었음.
- Keycloak은 성공 LOGIN/CODE_TO_TOKEN 이벤트를 기본 기록하지 않음(에러만 기록) —
  검증 근거는 api 측 토큰 검증 로그.
- tools/call은 아직 없음(call-log 마지막 10:18 = OpenCode S5 검증) →
  **T-1~T-3(일반 ChatGPT) + 봉봉(dots) 재시험은 사용자 실행 대기**.
- 다음(사용자): ① 일반 ChatGPT T-1~T-3 → ② 봉봉(dots) 동일 → record_id 보고 →
  서버 대조 → TEST-REPORT-D1 기록 → cleanup(터널 중단, 플러그인 삭제).

### 2026-12-26 — RS-D1 완료 마감 (속기 16)

- T-1~T-3 실측 PASS: RS-T01/T02-GPT + RS-T01/T02-DOTS 4건 (docs/TEST-REPORT-D1.md,
  커밋 78c62af). record `96743127-…`(GPT) / `5730289f-…`(dots) 생성→조회 왕복 일치.
- Cleanup 확인:
  - 터널(cloudflared) 중단 확인 — `docker compose -p rs-dots-poc ps`에 미포함,
    mcp/auth.sas-security.site 모두 HTTP 530(오리진 미도달) = **외부 노출 종료**.
  - 플러그인 삭제·시뮬레이션 클라이언트 정리는 사용자 보고 완료로 기록.
- 로컬 스택(api/keycloak/postgres)은 루프백 바인딩 유지 상태 — 공개 경로 없음.
  재사용 시 `docker compose -p rs-dots-poc --profile tunnel up -d cloudflared` +
  터널 hostname 재확인 후 시험 (D1-CHATGPT-OAUTH-SETUP.md 절차).
- **RS-D1 판정: 완료** (D1-1~D1-7 전부 [완료], TASKS.md 갱신).
  다음 단계 RS-D2(Intent Registry, 위임, L0~L3 정책 Core, idempotency)는
  사용자 착수 승인 대기 (PLAN.md §9 규칙).

### 2026-12-26 — RS-D2 계획서 승인 + S1 완료 (속기 17)

- RS-D2 세부 계획서 v1.0 작성·사용자 승인(결정 항목 1~5 전체, 커밋 7ab2b57).
- **S1 완료** — contracts 확장 + 판정 Core + 단위시험:
  - contracts: ACTION_TYPES 3종(list_test_contacts/create_draft/send_test_email),
    RequestActionTypeSchema 분리(rs_request_action은 L0 미수용 — PLAN §6.1).
  - core/policy.ts(신규): POLICY_VERSION=rs-policy-v1, evaluateRequest(순수 함수,
    now 주입) — DENY 6종(정책버전→철회→만료→행위범위→fixture→수신처 순서
    결정론), 등급 판정(create_draft→L1, send+PUBLIC→L2, send+RESTRICTED→L3,
    fixture 메타데이터에서만 도출 — 불변식 6), computeActionHash(스냅샷 7필드
    바인딩)/computeInputHash(멱등 payload 비교 — 결정 D-6).
  - 구현 세분화 1건(계획서 §4.1과 동일 취지, 코드 주석 기록): fixture 필수
    검사를 create_draft에도 적용 — drafts.fixture_id NOT NULL FK이므로
    미등록 fixture로 L1 접수 불가.
  - 단위시험: core 33건(policy 20신규 — 등급 매트릭스, DENY 6종+만료 경계
    (==now→DENY), 판정 순서 결정론, 해시 고정 벡터 2종+키정렬 안정성+민감도),
    contracts 8건(action type enum 정합 추가). **전체 49/49, typecheck 0**.
  - 해시 벡터는 독립 계산(node:crypto + 수동 canonical)으로 교차 검증.

### 2026-12-26 — RS-D2 S2 완료: 집행 백엔드 (속기 18)

- **migration 003**: requests.input_hash(멱등 payload 비교 — 결정 D-6) +
  drafts 테이블 + **audit_events.details**(세분화 1건: PLAN §5.1 최소 모델에
  없는 nullable 추가 — 거부 사유/사전기록 payload 재열람·digest 재계산 필요.
  PLAN.md 본문은 수정이라기보다 최소 모델 위 보강이며 ADR-003 불변식 5 규칙 동일).
- **identity 매핑 신설**(D1에는 없었음): 토큰 sub → principals(role='service'
  lazy upsert) + agent_connections(UNIQUE, last_seen 갱신). verifier가
  AuthInfo.extra.sub 노출(token 원문 로그 금지 원칙 유지). role 열은 D2에서
  권한 판단 미사용(스코프 가드가 분리) — 의미 부여는 D4 Portal.
- **repositories.ts**: Intent/Delegation/Request/Audit Repo + createRequestFlow
  (단일 트랜잭션: delegation FOR UPDATE 스코핑 → fixture 로딩 → core 판정 →
  RECEIVED INSERT → 등급 분기: L1 drafts+EXECUTED / L2 READY+pre_recorded /
  L3 WAITING_ACK+pre_recorded / DENY→DENIED 행+request_denied audit).
  멱등: 사전 조회 + 23505 캐치 → input_hash 비교(동일 replay / 다름 409).
  audit prev_digest 체인 + verifyChain(digest 재계산 대조).
- **Owner API**(rs.owner): intents/delegations/revoke(멱등)/requests 목록 +
  **GET /api/owner/connections 추가 계약**(위임 등록 시 connection_id 확보
  경로 — PLAN §6.2 "제안" 표 확장, Portal D4 재사용) + veto 501 유지(D3).
- **Agent REST**(계획서 §6 S3에서 S2로 앞당김 — Owner 통합시험에
  connection lazy 생성이 필요해 읽기 엔드포인트부터 필요): delegations 목록 /
  requests 등록 / requests/:id 조회(소유 스코핑 404).
  **DENIED 멱등 재전송 → 422 거부 재현**(200을 주면 level-non-null 출력
  계약과 모순 — 결정론: 동일 입력 동일 결과).
- contracts 세분화: RequestSummary.level/fixture_id nullable(DENIED 행),
  OwnerConnectionSummarySchema 추가.
- 시험: **delegation.test.mjs 20건**(D-1~D-15: 연결 lazy 생성, 위임 등록/
  스코핑 404/철회 멱등, L1 EXECUTED+executed_at(audit 파생), L2 READY,
  L3 WAITING_ACK, 멱등 replay/409, DENY 3종+DENIED 재전송, 스코핑 404,
  역할 격리 403, owner 목록 level nullable, veto 501). 상대 검증(직전 등록분
  포함)으로 반복 실행 안전 — **2회 연속 20/20**. auth.test I-5/I-5b 갱신
  (501 스터브 → 200 구현). **통합 38/38, 단위 49/49, typecheck 0**.
- 한계 기록: 두 principal 간 격리는 rs-test-client 단일 서비스 계정(sub 동일)
  으로 재현 불가 — SQL 스코핑+랜덤 UUID 404로 검증, 이원화는 D4(rs-owner
  서비스 계정 활성화)에서 보강. 만료 경계는 단위시험만(통합 60초 대기 제외).

### 2026-12-26 — RS-D2 S3 완료: MCP 도구 4종 등록 (속기 19)

- tools-policy.ts(신규): rs_get_scope·rs_list_test_contacts(L0, 요청 행
  없음 — 최소 운영 로그만)·rs_request_action(쓰기, idempotentHint)·
  rs_get_request_status 등록. contracts의 .shape을 inputSchema로 직접 사용
  (스키마 단일 원천 — SDK 1.32 zod4 peer 확인됨).
- **도구별 스코프 검사 신설**: 엔드포인트 훅(any-of) 아래에서 읽기 도구
  rs.tools.read / rs_request_action rs.tools.write 요구 — REST agent 라우트
  와 동일 규칙(ADR-003 불변식 2 정합). read 전용 토큰의 rs_request_action
  isError(insufficient_scope) 통합시험으로 검증.
- 신원: transport의 요청별 authInfo(streamableHttp req.auth → protocol
  extra.authInfo — SDK 소스 확인) → authSubject/ensureIdentity(REST와 동일).
- DENIED 응답: isError + status DENIED + deny_reason(audit details에서
  복원 — lookupDenyReason 재사용). 멱등 재전송도 거부 재현(S2 결정과 동일).
- mcp.ts INSTRUCTIONS 갱신: 도구 7종 설명 + "READY/WAITING_ACK는 발송
  성공 아님" + "요청 등록만 수행" 문구(PLAN §6.1 도구 설명 요건).
- contracts: 레지스트리 4종 status active 전환(7/7 active).
- 시험: mcp-tools.test.mjs 10건(SDK 클라이언트 실제 세션 흐름 —
  tools/list 7종+annotation, 위임 2건 상대 검증, L0 게이트/스코핑/UUID
  오류, L1 EXECUTED·L2 READY·L3 WAITING_ACK, 멱등 replay/conflict,
  DENIED, read 전용 스코프 격리, 상태 조회+executed_at).
  smoke: 도구 7종+annotation 8건 검사로 확장 — **35/35**.
  게이트: typecheck 0, 단위 49/49, 통합 48/48(db9+auth9+delegation20+
  mcp10), smoke 35/35.

### 2026-12-26 — RS-D2 S4 완료 + RS-D2 마감 (속기 20)

- **smoke flow 모드**(13 checks 신설): 위임 등록→rs_get_scope→L0 수신처→
  L1 EXECUTED→L2 READY→멱등 replay→L3 WAITING_ACK→DENIED 사유 코드→
  상태 조회→철회→목록 제외. flow가 출력한 request_id로 독립 검증 수행.
  수정 1건: flow 섹션이 client.close() 이후 실행되어 "Not connected" 크래시
  → close 위치를 flow 뒤로 이동. **smoke 48/48**.
- **tools/d2-verify.mjs**(신규, 읽기 전용): request_id별 ① action_hash
  재계산 대조(스냅샷 7필드), ② audit prev_digest 체인+details digest 재계산,
  ③ 요청 만료==위임 만료(D-9), ④ input_hash 형식. smoke flow L2/L3/DENY
  3건 **VERIFY_OK**.
- 최종 게이트: typecheck 0, 단위 49/49, 통합 48/48, smoke 48/48.
- **docs/TEST-REPORT-D2.md 작성**: RS-T03/T07(부분)/T10/T11/T12(확장) PASS,
  한계·이관 표(D3~D5), 관측 5건. **RS-D2 판정: 완료(로컬 게이트 PASS)** —
  TASKS.md 갱신. dots 실측 미확인 상태 유지(PLAN §11.4 — 전체 실증 합격 아님).
- 다음: RS-D3(Witness ACK, 진행 중 상태 전이, veto/철회, SMTP Executor
  테스트 Double) — 사용자 착수 승인 대기.

### 2026-12-26 — RS-D3 계획서 승인 + S1 완료 (속기 21)

- RS-D3 세부 계획서 v1.0 작성·사용자 승인(결정 항목 1~5 전체, 커밋 686acbd).
- **S1 완료** — migration 004 + core 순수 함수 + 단위시험:
  - migration 004: receipts(request_id PK, witness_id, action_hash, signed_at,
    signature) + smtp_deliveries(request_id PK=단일 발송권, message_id UNIQUE,
    result/transport_mode CHECK, error_category) — PLAN §5.1 그대로.
    api 재기동으로 적용 확인(이미지 리빌드 필요 — restart만으론 구 이미지).
  - core/witness.ts: WITNESS_ACK_DOMAIN("rs-witness-ack-v1"), receiptCanonical
    (도메인+instance ID 분리 — ADR-003 불변식 5), verifyReceiptSignature
    (Ed25519, 실패 false — 예외 미전파, RS-T09 실행 차단), computeReviewUntil
    (min(ack+window, 요청 만료) — PLAN §4.3 step 5).
  - core/message.ts: buildTestMessage(단일 to, CC/BCC/구조상 첨부 불가,
    본문==fixture 원문), buildSubject(request_id 8자리), buildMessageId
    (<uuid@record-seal.test>), serializeEml(.eml 캡처 — CRLF), 헤더 인젝션
    (CRLF/제어문자) 거부.
  - 단위시험: witness 13건(서명 위조 7면 — signature/action_hash/witness_id/
    request_id/signed_at 변조·타 키 위조·잘못된 PEM, canonical 고정,
    review window 4분면), message 6건(RS-T20 구조 규칙 + 인젝션).
    **전체 68/68, typecheck 0**.

### 2026-12-26 — RS-D3 S2 완료: Witness 서비스 (속기 22)

- **apps/witness**(신규 워크스페이스, 의존성 0 — node:http+node:crypto,
  core는 receiptCanonical만 재사용): Ed25519 키 기동 시 자체 생성→볼륨
  (0600)만 보관, witness_id 동반. PLAN §12 키 비전달 원칙 — 공개키는
  /public-key로만 노출.
- 엔드포인트: GET /healthz(공개), GET /public-key(공개), POST /ack(시크릿 —
  사전기록 검증·append-only JSONL·멱등 재전송 시 동일 receipt 바이트
  재반환(Ed25519 결정론)·같은 request_id 다른 action_hash 409),
  GET /records/:id(시크릿 — RS-T15 대조). 시크릿 미설정 기동 거부(fail-fast).
- compose: witness 서비스(독립 볼륨 rs-dots-witness-data, 내부 포트 8090,
  터널 미노출) + api env(WITNESS_INTERNAL_URL/SECRET) + Dockerfile.witness.
  루트 Dockerfile 교정: 워크스페이스 매니페스트 전체 복사(npm ci lockfile
  정합) + api 이미지는 contracts→core→api만 빌드.
- .env.example: WITNESS_INTERNAL_SECRET placeholder(무작위 생성 명령 주석).
  **사용자 .env 추가 확인됨** — witness healthy 기동으로 간접 검증.
- tools/witness-verify.mjs(RS-T15 CLI): receipt 서명 검증(core 동일 스키마)
  + action_hash 3자 대조(api vs witness vs receipt) + 스냅샷 필드 대조 +
  witness_id 대조. (receipt 생성은 S3 worker — T15 시험은 S4/S5에서 실행.)
- 시험 인프라 관측: **호스트 마운트(/work) node_modules의 Windows 워크스페이스
  junction은 컨테이너에서 해석 불가** — @rs-dots/*를 import하는 시험만
  /tmp+/app 심링크 방식으로 실행(문서화). witness.test.mjs는 core 없으면
  서명검증 1건만 skip(전체 스위트 통합 유지).
- 게이트: typecheck 0, 단위 68/68, **witness 통합 8/8**(/tmp 모드),
  전체 통합 56건(55 pass + 1 skip, 0 fail).

### 2026-12-26 — RS-D3 S3 완료: executor worker + 실행 파이프라인 (속기 23)

- **executor 4 모듈**(apps/api/src/executor/):
  - witness-client.ts — 사전기록 전송+receipt 수신, 공개키 캐시(검증 실패
    시 1회 재조회 — 키 로테이션 흡수), 실패는 null(요청은 WAITING_ACK 유지
    → 만료 EXPIRED, RS-T09). 시크릿 로그 금지.
  - transport.ts — TEST_DOUBLE(outbox /data/smtp-outbox/*.eml 캡처, 결함
    주입 accept|reject|ambiguous|crash) + GMAIL_SMTP는 S4 전 구성오류 거부
    (평문 fallback 금지 — RS-T18 groundwork).
  - claim.ts — 선점 트랜잭션: 잠금 순서 delegation→request(FOR UPDATE),
    재검증(위임 활성·L3 검토경과·수신처·**action_hash 재계산 대조** —
    불일치 시 READY→FAILED 정직 종단), smtp_deliveries INSERT(UNIQUE=
    발송권)+READY→SENDING 조건부 UPDATE 단일 트랜잭션(불변식 7).
    failForConfig: 구성오류 시 발송권 소모 없이 FAILED.
  - worker.ts — 1s tick 5단계: ①철회/만료 sweep(→REVOKED/EXPIRED)
    ②ACK 펌프(receipt 등록+REVIEW_WINDOW, review_until=min(now+60,
    요청만료)) ③검토만료(→READY) ④선점+전송 1회+결과 기록(EXECUTED/
    FAILED/DELIVERY_UNKNOWN — crashed는 SENDING 유지→reaper) ⑤stuck 회수
    (grace 120s→DELIVERY_UNKNOWN/worker_crash). tick 중복 방지, 단계별
    try/catch, 감사 actor="worker".
- config: witness/review window/worker interval/grace/smtp 모드·게이트/
  double 결함주입 env 10종 추가(compose 기본값 배선, 시크릿은 .env).
- compose: api env + **rs-dots-outbox 볼륨**(/data/smtp-outbox — 발송
  증거 보존). server.ts: listen 후 worker 기동, shutdown 시 stop.
- repositories: transitionRequest/appendAudit/isUniqueViolation export
  (worker 재사용 — 단일 원천).
- 시험 **l3-execution.test.mjs 7건**: T04(L2→EXECUTED+delivery accepted+
  outbox .eml 구조), T05-fast(L3→**실제 witness ACK**→REVIEW_WINDOW(~60s)
  →fast-forward→EXECUTED+receipt action_hash 일치+audit 4종), T08(철회→
  REVOKED+발사 0), T09(만료→EXPIRED+발사 0, ACK 경합 수렴), T14-stuck
  (10분 전 claimed_at 주입→reaper→DELIVERY_UNKNOWN/worker_crash+재선점
  0), T14-dup(delivery 선주입→claim UNIQUE skip→READY 유지+이중 발송 0),
  T19(**RS_TEST_AMBIGUOUS=1 전용 run**: scratch DB 생성→migration→시드→
  자체 worker(ambiguous)→DELIVERY_UNKNOWN+attempted_at 기록+재전송 0→
  DROP cleanup). 하네스 DB 접근은 결정 D-8 범위(읽기 단정+주입) 내.
  main api의 worker와 무관한 결정론적 실패 주입(scratch DB 격리).
- 타이밍 내성 수정 2건: smoke flow·mcp-tools M-7의 "READY" 단언 →
  {READY,SENDING,EXECUTED} 허용(worker 선점 타이밍).

### 2026-12-26 — RS-D3 S4 완료: veto·경쟁조건·SMTP 게이트·증거 대조 (속기 24)

- **veto 엔드포인트 구현**(owner.ts, 501→실제): 잠금 순서 delegation→request
  (claim과 동일 규율), WAITING_ACK/REVIEW_WINDOW/READY→VETOED+감사
  veto_committed(actor=owner sub 축약), 멱등 재veto 200, SENDING/EXECUTED→
  409 veto_too_late(EXECUTED는 "회수 불가" 문구 구분 — PLAN §4.4),
  종단 상태→409 invalid_state, principal 스코핑 404.
- **GmailTransport**(nodemailer): 팩토리 게이트 — RS_SMTP_ENABLED=false(기본)
  또는 자격증명 불완전 → configError(worker: 발송권 소모 없이 READY→FAILED+
  audit send_failed). TLS 필수(465 secure/requireTLS — 평문 fallback 금지).
  오분류 방지: EAUTH/EENVELOPE=확정 거절(rejected), 타임아웃/미분류=unknown
  (DELIVERY_UNKNOWN 수렴).
- transport 단위시험 10건(팩토리 매트릭스 5 + 결함주입 4 + CRLF 인젝션 1 —
  outboxDir 주입으로 호스트 오염 방지). **단위 78/78**.
- **executor-gates.test.mjs 7건**: T13-a(REVIEW_WINDOW veto→VETOED+발송 0+
  금지 이벤트 부재), T13-b(EXECUTED 후 veto→409+회수불가 문구), T13-c
  (SENDING 주입→409), T13-d(DENIED veto→409 invalid_state), T15(CLI
  VERIFY_OK→action_hash 변조→VERIFY_FAIL→복원→OK), T20(.eml 구조: 단일 To/
  CC·BCC·첨부 없음/본문==fixture 정확 일치/Message-ID 요청별 고유/Subject
  규칙), T20-b(CRLF recipient→422+응답 에코 없음).
- **l3-execution 재편**: T18(GMAIL 게이트: scratch DB+자체 worker→FAILED+
  delivery 0+send_failed 감사), T19(ambiguous→DELIVERY_UNKNOWN+재전송 0)를
  **suite 내 실행**으로 전환(scratch helper 공용화 — RS_TEST_AMBIGUOUS 가드
  제거). scratch DB는 종료 시 DROP.
- delegation.test D-15 갱신: veto 501 기대 → 200 VETOED+상태 반영+멱등.
- 게이트: typecheck 0, 단위 78/78, 통합 71건(70 pass+1 skip, 0 fail),
  smoke 48/48.

### 2026-12-26 — RS-D3 S5 완료 + RS-D3 마감 (속기 25)

- **smoke 실행 경로 확장**(3 checks 신설): L2 worker 선점→EXECUTED(TEST_DOUBLE
  접수), L3 witness ACK→REVIEW_WINDOW, review_until ISO 기록. **smoke 51/51**.
- **T05-slow 권위 실측**(RS_TEST_SLOW=1): L3 요청이 fast-forward 없이 실제
  **65.4초** 경과 후 EXECUTED — PLAN §11.2 "ACK부터 최소 60초" 정량 목표
  충족. review_until=ACK+60s(env), audit 4종 순서 확인. slow run 9/9.
- **docs/TEST-REPORT-D3.md 작성**: RS-T04/T05/T06/T08/T09(부분)/T13/T14(부분)/
  T15/T18(부분)/T19/T20 판정표, 게이트 3요건 충족 확인, 한계·이관 표
  (실발송 D5, dots 시연 D5, witness-down 수동, 재시작 명시시험 선택),
  관측 5건. **RS-D3 판정: 완료(로컬 게이트 PASS)** — TASKS.md 갱신.
  dots 실측 미확인 상태 유지(PLAN §11.4).
- 최종 게이트: typecheck 0, 단위 78/78, 통합 72건(70+2skip), smoke 51/51,
  T05-slow 9/9(l3-execution 파일).
- 다음: RS-D4(Owner/Agent Portal, MCP 도구 완성) 또는 RS-D5(실발송·봉봉
  시연) — 사용자 착수 승인 대기.
- 게이트: typecheck 0, 단위 68/68, 통합 63건(61 pass+2 skip, 0 fail),
  T19 전용 run 7/7, smoke 48/48. worker 실동작 관측: 기동 즉시 잔존
  WAITING_ACK 2건 ACK→REVIEW_WINDOW(실 witness 연동 확인).

### 2026-12-26 — Oracle Cloud 이전 결정 + ADR-004/배포 런북 작성 (속기 26)

- 사용자 질문·결정:
  - Gmail SMTP 정보 제공 시점 → **D5 실발송 시험 시작 시**로 확인. 지금은
    불필요(TEST_DOUBLE 게이트로 D3 완료, `RS_SMTP_ENABLED` 기본 false가 오발송
    물리 차단 — PLAN §6.3). D5 때 사용자가 앱 비밀번호를 생성해 VM `.env`에
    직접 추가(OpenCode 열람 안 함), 실증 후 폐기.
  - 외부 클라우드 = **Oracle Cloud Free Tier**, 이전 시점 = **D5 착수 전**
    (RS-D4는 로컬 개발 유지).
- Oracle 공식 문서 확인(2026-12-26): **2026-06-21 Always Free 정책 변경** —
  A1 = 월 1,500 OCPU-hours + 9,000 GB-hours("상시 2 OCPU/12GB 등가", 기존
  4/24에서 축소). 부트 볼륨 기본 50GB(블록 합계 200GB). **idle 회수**: 7일간
  95th percentile CPU·네트워크·메모리(A1) 모두 <20% → 회수 가능. **포트 25
  outbound 기본 차단** — 587/STARTTLS는 무영향(egress 실측은 런북 Phase 6).
- 작성:
  - `docs/ADR-004-DEPLOY-ORACLE.md` — A1.Flex 2 OCPU/12GB 단일 인스턴스 +
    **터널 rs-d0 재사용**(인바운드 0, 대시보드/DNS 변경 0, 앱 설정 0 changes)
    + 비밀 복사/재생성 + git archive zip+scp(remote push 금지 정합) + 데이터
    fresh start + idle 회수 수인·재구축 런북. **제안 상태 — 확인 대기 4건**
    (형상/비밀 전달/코드 전달/OS).
  - `docs/DEPLOY-ORACLE-SETUP.md` — Phase 0~8 런북(VM 생성~D5 준비) + 재구축
    런북 + cleanup. 전 단계 사용자 실행(VM 구성·비밀 전달·터널 기동 = 외부
    공개). 스택 메모리 추정 1.5~2.5GB → 12GB 여유.
- TASKS.md: RS-ORB 작업 행 추가(ORB-1 완료, ORB-2~4 대기/사용자 작업).
- compose.yaml/Dockerfile 수정 없음 — 배포는 기존 스택의 위치만 이동.
- **승인(2026-12-26)**: 사용자 확인 4건 전체(권장안 그대로 — 형상 2 OCPU/12GB,
  비밀 복사, zip+scp, Ubuntu 24.04) → ADR-004 상태 "승인", 런북·TASKS 갱신.

### 2026-12-26 — RS-D4 계획서 작성 (속기 27)

- 사용자 지시 "D4 진행" → 관행대로 세부 계획서 우선 작성(승인 후 구현).
- 조사: Owner/Agent REST 라우트 현행(veto 포함 완비), Keycloak 클라이언트
  구성(rs-owner confidential·redirectUris 빈 배열), 메타데이터 라우트
  (authorization_servers 공개 — Portal 인증 발견에 재사용), identity 매핑
  (principal = 토큰 sub → Owner/Agent 동일 사용자면 단일 principal —
  위임 바인딩 성립 조건을 계획서에 명시).
- **CORS 실측(2026-12-26, 기동 스택)**: confidential 클라이언트(rs-test-client,
  client_credentials)로 token endpoint 호출 시 `Access-Control-Allow-Origin:
  null` — 브라우저 SPA 직접 토큰 교환 불가. Keycloak은 public client +
  Web Origins일 때만 token endpoint CORS 허용(공식 문서/포럼 확인) →
  계획서 결정 2(rs-owner public+PKCE S256+webOrigins `+` 전환)의 근거.
  실패 시 BFF 폴백(리스크 R-1).
- `docs/RS-D4-Detailed-Plan-v1.0.md` 작성:
  - 목표: Owner Portal 3 화면(Delegations/Pending Actions+veto/Audit+증거
    다운로드), Agent Portal 최소(경로 B 폴백), Owner 읽기 API 3종
    (GET delegations·requests/:id 상세·receipt 다운로드), MCP 도구 완성도
    점검(7/7 + 문구 "Gmail SMTP" 보강), **이원화 격리 보강**(D2 이관 메모
    이행 — 제2 principal 통합시험).
  - 기술 결정 9건(D-1~D-9): React+Vite 단일 앱(apps/portal) + api same-origin
    정적 호스팅(/portal prefix, compose 무변경), rs-owner public 전환,
    메타데이터 기반 인증 발견(설정 0), 토큰 메모리 전용 저장, Bearer=CSRF
    공격면 부재 문서화, Keycloak SSO 공유 한계 기록(통제는 서버 스코프).
  - 단계 S1~S4 + 시험 계획(contracts 단위/owner-portal 통합 7종/isolation/
    수동 E2E 체크리스트 8단계/도구 시험) + 리스크 7건.
  - **사용자 결정 항목 5건(승인 대기)**: ① Portal 스택/호스팅(권장: React+Vite
    단일 앱) ② rs-owner 전환(권장: public+PKCE) ③ Agent Portal 포함(권장:
    최소 구현) ④ E2E 방식(권장: 수동 체크리스트+스크린샷 — Playwright 편차
    기록) ⑤ 이원화(권장: rs-second-client + .env 시크릿 1종 추가).
- TASKS.md: RS-D4 행 [진행] + D4-1~D4-5 세부 작업.

### 2026-12-26 — RS-D4 계획서 승인 + S1 완료 (속기 28)

- 사용자 승인(결정 항목 1~5, 권장안 그대로): ① React+Vite 단일 앱(apps/portal)
  + api same-origin 정적 호스팅 ② rs-owner public+PKCE S256 전환 ③ Agent Portal
  최소 구현 포함 ④ 수동 E2E 체크리스트 ⑤ rs-second-client 이원화.
- **S1 완료** — contracts 확장 + Owner 읽기 API + 통합시험:
  - contracts: OwnerDelegationSummary(intent 조인·철회 포함), OwnerAuditEvent
    Summary(details 재열람), OwnerDeliverySummary(세분화: 계획서 confirmed_at
    → 실제 컬럼 accepted_at), OwnerReceiptSummary(signature 제외),
    GET_OWNER_REQUEST_DETAIL_RESPONSE(감사 체인/delivery/receipt 조립),
    GET_OWNER_RECEIPT_RESPONSE(witness-verify CLI 입력 호환).
  - repositories: DelegationRepo.listByPrincipal(intent 조인+principal 스코핑),
    RequestRepo.findDetailById/findDelivery/findReceipt/findFixtureClassification,
    loadOwnerRequestDetail 조립기. executed_at 세분화: 상세는
    draft_executed ?? send_accepted 파생 — agent 노출 executedAtFromAudit는
    L1 전용 유지(M-7 계약 "L2 executed_at null" 고정, 회귀 방지).
  - owner.ts 신규 3엔드포인트(모두 authOwner + 스코핑 404 존재 비노출):
    GET /api/owner/delegations, GET /api/owner/requests/:id(응답 계약 검증
    500 패턴 — agent 라우트 동일), GET /api/owner/requests/:id/receipt.
  - tools-policy: rs_request_action description에 "Gmail SMTP 테스트 이메일
    발송" 명시(PLAN §6.1 문구 요건) + smoke check 1건 신설(52번째).
  - owner-portal.test.mjs 8건(OP-1~8): 연결 확보, 위임 목록(intent 설명
    조인)·철회 포함, L1 상세(감사 체인 prev_digest 연결+executed_at+receipt
    404), L2 실행 수렴→delivery(message_id 형식/result/transport_mode),
    L3 REVIEW_WINDOW 수렴→receipt 대조(action_hash==)+다운로드+veto→
    VETOED(veto_committed 감사 이벤트), 스코핑 404/400/agent 403, 목록 회귀.
    세분화: action_hash "DB 일치" → API 교차 대조(receipt==detail)+형식
    (d2-verify 독립 재계산은 S4 E2E 이관).
  - 구현 중 수정 3건(기록): ① 단위시험 "signature 포함 거부" 단정 → zod
    기본 object의 unknown 키 스트립 동작으로 교정 ② OP-4 감사 이벤트 수
    (L1은 draft_executed 1건 — 생성 이벤트 없음) ③ OP-6 WAITING_ACK 조기
    수렴으로 receipt 경로 미검증 경합 → REVIEW_WINDOW만 대기.
- 게이트: typecheck 0(4패키지), 단위 **79/79**(api 18+contracts 9+core 52),
  통합 **80건(79 pass+1 skip[T05-slow RS_TEST_SLOW 게이트], 0 fail)** —
  db 9/auth 9/delegation 20/mcp-tools 10/owner-portal 8/executor-gates 7/
  l3-execution 8(+1skip)/witness 8(/tmp 모드), smoke **52/52**.
- api 이미지 리빌드+컨테이너 재기동 완료(볼륨 보존 — down -v 없음).
- 다음 S2(D4-3): rs-owner public+PKCE 전환(bootstrap) + portal 워크스페이스
  (React+Vite) + @fastify/static 호스팅 + Dockerfile 빌드 스테이지.
  게이트: ACAO 헤더 실측(R-1) + 사용자 1차 브라우저 로그인.

### 2026-12-26 — RS-D4 S2 완료: Portal 앱 + rs-owner public 전환 (속기 29)

- apps/portal 신규 워크스페이스 (React 19 + Vite 6 — 의존성 최소화: 라우터
  라이브러리 없음, WebCrypto PKCE, same-origin 상대 경로):
  - 인증: 메타데이터(authorization_servers) discovery → OIDC discovery →
    authorize(PKCE S256+state) → token 교환(webOrigins "+" CORS) → 토큰
    메모리만(D-8). PKCE verifier/state만 sessionStorage(왕복 필요·1회용),
    callback의 code/state는 replaceState 제거.
  - Owner 3화면(PLAN §7): Delegations(목록/등록 폼 intent→delegation/철회),
    Pending Actions(WAITING_ACK/REVIEW_WINDOW/READY 카드 + 검토시간
    카운트다운 + veto — 409 veto_too_late 서버 문구 표시), Audit(목록→상세:
    감사 체인 prev_digest/delivery/receipt 요약 + receipt 원본 다운로드).
- server.ts: @fastify/static /portal prefix + SPA fallback(GET/HEAD만 —
  POST /portal은 404), dist 부재 시 등록 생략(로그만). PORTAL_DIST_DIR 선택
  env(기본 apps/portal/dist). compose 무변경.
- bootstrap.mjs: rs-owner public+PKCE S256+webOrigins ["+"]+redirectUris 2종
  (공개 hostname + 127.0.0.1:8787), upsertClient webOrigins 동기화 추가,
  clearClientSecret 일회성 시크릿 제거(멱등). ADR-002 "D4 S2 보강" 절 +
  .env.example 주석(RS_OWNER_CLIENT_SECRET 미사용/보존).
- Dockerfile: portal 빌드를 기존 build 스테이지에 통합(매니페스트 우선 복사
  패턴 유지) — 빌드 체인 contracts→core→api→portal→prune. runtime은
  apps 전체 복사 기존 패턴으로 /app/apps/portal/dist 포함. 루트 build
  스크립트에 portal 추가.
- 실측(게이트):
  - typecheck 0(5패키지 — portal strict 포함), vite build 472ms, 단위 79/79
  - **ACAO 실측(R-1 해소)**: Origin https://mcp.sas-security.site·
    http://127.0.0.1:8787 → ACAO 부여, https://evil.example.com → ACAO 없음.
    (가짜 code 400 응답에도 헤더 확인 — web-origins 메커니즘 동작)
  - 구조 검증(admin API): publicClient=true, pkce S256, webOrigins ["+"],
    redirectUris 2종, secret null, default scopes [rs.owner] 단독
  - 정적 호스팅: /portal/ 200 html, /portal/owner/callback fallback 200,
    JS asset 200, /foo 404(기본 유지), healthz/root 정상
  - 회귀: smoke **52/52**, auth **9/9**(I-3 격리 유지), delegation **20/20**,
    mcp-tools **10/10**, owner-portal **8/8**
- 관측: lockfile 변경으로 witness 이미지 재빌드·컨테이너 재생성(코드 무변경,
  healthy). esbuild install-script 경고는 npm 정책 안내 — optional 플랫폼
  의존성(@esbuild/win32-x64, linux)으로 빌드 무영향(호스트+Docker 확인).
- 잔여(사용자): **1차 브라우저 로그인** — 터널 기동 필요(브라우저가
  auth.sas-security.site 도달). https://mcp.sas-security.site/portal/ → Owner
  로그인 → Keycloak 로그인(기존 rs-owner-demo 또는 신규 사용자) → 3화면 확인.
  상기: 위임 바인딩은 ChatGPT/dots 로그인과 **동일 Keycloak 계정** 필요
  (단일 principal — 계획서 조사 메모).
- 다음 S3(D4-4): rs-agent-web 클라이언트 + Agent 화면(scope/요청 생성/상태
  조회) + rs-second-client 이원화 격리 통합시험(.env 시크릿 1종 사용자 추가).

### 2026-12-27 — RS-D4 S3 진행: Agent Portal + 이원화 준비 (속기 30)

- S2 잔여(사용자 브라우저 로그인) **확인됨** — S2 완료 처리.
- bootstrap.mjs:
  - **rs-agent-web**(public+PKCE S256+webOrigins `+`, redirectUris 2종
    `/portal/agent/callback`, default scopes rs.tools.read/write — Owner
    스코프 미부여 → Owner API 403). 구조 검증: publicClient=true, pkce S256,
    webOrigins ["+"], secret null, default [rs.tools.write, rs.tools.read].
  - **rs-second-client**(service account — RS_SECOND_CLIENT_SECRET 조건부:
    미설정 시 생략+경고, compose `:-` 기본값으로 기동 비차단). 현재 스택에서
    생략 경고 확인됨 — 사용자 시크릿 추가 대기.
- Portal: App.tsx 영역 라우팅(callback 경로로 owner/agent 판별 — logical
  분리, Keycloak SSO 공유 한계는 ADR-002 보강 절에 문서화) + AgentApp 3탭
  (scope/요청 생성/상태 조회 — 기존 /api/agent/* 재사용, 백엔드 신규 0).
  ApiError.requestId(DENIED request_id 표시) 추가.
- isolation.test.mjs 8건(ISO-1~8): A/B 연결 분리(connection 상이), A 긍정
  데이터(위임+L1 EXECUTED), B 목록 비노출(위임/요청), B의 A 직접 접근 404
  매트릭스(intent/connection 등록·상세·receipt·veto·agent 조회), B 시도 후
  A 데이터 온전, 양수 통제(B 자기 흐름 200 / A 자기 상세 200).
  **전제: RS_SECOND_CLIENT_SECRET — 사용자 .env 추가 필요**(미설정 시
  test.before 명확 실패, skip 아님).
- compose.yaml: kc-bootstrap/api에 RS_SECOND_CLIENT_SECRET 배선(`:-` 기본).
  .env.example placeholder 추가. ADR-002 §2 표에 rs-agent-web/rs-second-client 행.
- 게이트: typecheck 0(5패키지), vite build 448ms, 단위 79/79, smoke **52/52**,
  회귀 auth 9/delegation 20/mcp-tools 10/owner-portal 8 — 전체 green.
- 잔여(사용자 → 이어서 실행): ① `.env`에 RS_SECOND_CLIENT_SECRET 추가
  (생성: `node -e "console.log(require('crypto').randomBytes(24).toString('hex'))"`
  — URL-safe hex) ② 스택 재시작(kc-bootstrap이 rs-second-client 생성) ③
  isolation.test.mjs 실행 → S3 완료 판정.

### 2026-12-27 — RS-D4 S3 완료: 이원화 격리 통합시험 8/8 (속기 31)

- 사용자가 `.env`에 RS_SECOND_CLIENT_SECRET 추가(직접 생성 — OpenCode 열람
  안 함) → 스택 재시작, kc-bootstrap이 rs-second-client 생성(+audience
  mapper) 확인.
- isolation.test.mjs **8/8 pass — 2회 연속**(반복 실행 안전):
  - ISO-1 A/B 연결 분리(다른 sub → 다른 principal/connection)
  - ISO-2 A 긍정 데이터(위임 + L1 EXECUTED)
  - ISO-3 B 위임/요청 목록에 A 리소스 비노출(principal 스코핑)
  - ISO-4 B가 A의 intent/connection으로 위임 등록 → 404(존재 비노출)
  - ISO-5 B의 A 요청 상세/receipt/veto 접근 → 전부 404 + B 시도 후 A 데이터
    온전(상태 무변화 — veto 유출 없음)
  - ISO-6 B agent 토큰으로 A 요청 조회 → 404(connection 스코핑)
  - ISO-7/8 양수 통제(B 자기 흐름 200 / A 자기 상세 200)
- **D2 이관 메모 해소** — "두 principal 간 격리는 rs-test-client 단일 서비스
  계정으로 재현 불가" → rs-second-client(제2 principal)로 결정론적 이행.
  ADR-002 §2 표에 rs-second-client 행 기록(속기 30 커밋).
- **RS-D4 S3 완료.** 잔여: S4(D4-5) — 전체 게이트 재실행 + 수동 브라우저
  E2E(사용자, 계획서 §6 체크리스트 8단계 + d2-verify 독립 재계산) +
  TEST-REPORT-D4 + RS-D4 판정.

### 2026-12-27 — RS-D4 S4 진행: 전체 게이트 재실행 green + E2E 체크리스트 (속기 32)

- 전체 게이트 재실행(S4 자동분): typecheck 0(5패키지), 단위 **79/79**,
  통합 **87건(86 pass+1 skip[T05-slow RS_TEST_SLOW 게이트], 0 fail)** —
  db 9/auth 9/delegation 20/mcp-tools 10/owner-portal 8/isolation 8(2회
  연속)/executor-gates 7/l3-execution 8(+1skip)/witness 8(/tmp 모드),
  smoke **52/52**.
- docs/D4-E2E-CHECKLIST.md 작성: E-0~E-8 수동 브라우저 E2E 체크리스트
  (사용자 실행 — 전제: 터널 기동 + Owner/Agent 동일 Keycloak 계정).
  E-6 서버 대조는 OpenCode 실행(d2-verify ×2, witness-verify, outbox .eml)
  — request_id ①②③ 보고 양식 포함.
- docs/TEST-REPORT-D4.md 스캐폴드: 자동 게이트/구조 검증 섹션 완료(PASS),
  E2E 섹션 대기, 한계·이관 표(dots 재시험 D5, 실발송 D5, Playwright D6+).
- 잔여(사용자): E2E 체크리스트 실행(터널 기동) → 결과·request_id 보고 →
  E-6 서버 대조 → TEST-REPORT-D4 완성 + **RS-D4 최종 판정**.

### 2026-12-27 — E2E 중간 수정: Keycloak 26 sub 클레임 누락 (basic scope) (속기 33)

- 사용자 E2E 보고: **E-3 Agent Portal Scope 빈 목록**(Owner 등록 위임
  미표시, 새로고침 동일).
- 진단(DB + 흐름 재현):
  - principals: Owner 로그인 → auth_subject `rs-owner`, Agent 로그인 →
    `rs-agent-web`(**clientId 폴백** — 클라이언트별 별도 principal →
    connection 분리 → 위임 상호 비표시). E-2 위임 2건은 `rs-owner`
    connection에 바인딩.
  - **authorization_code 전체 흐름 재현 스크립트**(임시 사용자 inline
    credentials + form login + PKCE + UPDATE_PROFILE(required action) 대응 +
    클레임 검사 — 토큰 원문/비밀 미출력): access_token keys =
    aud,azp,exp,iat,iss,jti,scope,sid,typ — **sub 없음**. client_credentials
    토큰은 sub 상주(UUID principal 확인).
  - **근본 원인(공개 문서 확인)**: Keycloak 26.0부터 sub 클레임이 access
    token 자동 포함 제거 — `basic` client scope의 oidc-sub-mapper가 부여
    (Red Hat 업그레이드 가이드 §2.9.5). **서비스 계정 예외**(always sub) →
    통합시험(서비스 계정)은 통과, 브라우저 로그인만 누락. rs-owner/
    rs-agent-web default scopes에 basic 없음(S3 "초과분 제거" 동기화 패턴).
  - 부수 관측(진단 과정): ① reset-password 404(무자격증명 사용자) → inline
    credentials 생성 ② admin 토큰 요청 XFP → 이후 admin 호출 iss scheme
    불일치 401 → admin 경로 noXFP 일관 / 브라우저 등가 경로만 XFP https
    ③ realm defaults는 [basic, rs.tools.*, rs.owner] 실재(초기 grep 필터가
    행을 숨겨 오진 — S5 작업 정상) ④ DCR 클라이언트는 생성 시 realm
    defaults 부여 → sub 정상(D5 무영향).
- 수정: bootstrap.mjs — ensureBasicScopeId()(realm 내장 basic 해석 — 생성
  안 함, warn) + rs-owner/rs-agent-web defaultScopes에 basic 포함. 이미지
  리빌드 → kc-bootstrap 동기화 → 실측: **sub(사용자 UUID) + auth_time
  부여**, scope 클레임 불변(rs.owner).
- 회귀: 통합 **86 pass + 1 skip(T05-slow 게이트), 0 fail**(9파일) +
  smoke **52/52**.
- 문서: ADR-002 "D4 E2E 수정 보강" 절, TEST-REPORT-D4 관측 1, 체크리스트
  재로그인 note.
- **재개(사용자)**: Portal **재로그인**(구 토큰 sub 없음 — 새 로그인부터
  sub 부여) → **E-2 재등록**(기존 위임은 고아 clientId principal 소속·만료)
  → E-3 Scope 표시 확인 → E-4~ onward 계속.
- 고아 데이터: `rs-owner`/`rs-agent-web` principal/connection/위임/intent
  방치(무해 — 만료).

### 2026-12-27 — RS-D5 계획서 작성 (속기 34)

- 사용자 지시 "D5 진행하자" → 관행대로 세부 계획서 우선 작성(승인 후 실행).
- D4 마감 상태 관찰: 사용자 E2E 부분 증거 확인 — outbox `.eml`(수신자
  kjamjalee@gmail.com, 12-27 12:10 UTC)이 **sub 수정 후 L2 실행 체인
  (위임 표시→요청→TEST_DOUBLE 실행)이 사용자 브라우저에서 성립함**을
  실증. veto/audit UI 검증만 미확인 → D5 T-C/T-D 흡수 제안(결정 3).
- PLAN §9(D5 게이트 "서버 요청·SMTP 접수 기록·독립 메일함 수신 증거")·
  §10.3(T-A~T-E 지시문 원문)·§11.2(정량: 읽기/쓰기 각 3회+, L3 60초)·
  §11.3(기록 양식) 재독 확인.
- `docs/RS-D5-Detailed-Plan-v1.0.md` 작성:
  - 목표/완료 조건 7(실발송 증거 RS-T21, 거부 시나리오 RS-T06, 봉봉 정량,
    L3 권위, §11.3 증거, 정리, D4 보강 흡수).
  - 기술 결정 7건(D-1~D-7): 환경(로컬 터널 권장), 수신처(사용자 승인),
    3중 실발송 게이트, egress probe+부정 시험, 재연결 절차(DCR 콘솔 설정
    재확인 포함), 증거 산출물(GMAIL 모드엔 .eml 캡처 없음 — DB ledger+
    메일함 대조), D4 마감 보강.
  - 단계 S1~S4(준비·연결 → 시나리오 실행 → 정량·리뷰 → 정리·보고) +
    시나리오별 기대 상태 표 + 리스크 7건(Gmail egress, self-send 혼란,
    DCR 원복 여부, 위임 만료 타이밍 등).
  - **사용자 결정 항목 4건(승인 대기)**: ① 실행 환경(로컬 터널 권장 —
    Oracle은 D6 전 이전, ADR-004 시점 조정) ② 실발송 수신처(자기 발송 vs
    별도 주소 승인) ③ D4 마감 보강 방식(D5 흡수 권장) ④ 부정 시험 포함
    여부(권장: 포함 — 발송 0 안전).
- .env.example: RS-D5 SMTP placeholder 섹션 추가(PLAN §6.3.1 요건 —
  3중 게이트·TLS 필수·폐기 절차 주석).
- TASKS.md: RS-D5 행 [진행] + D5-1~D5-5 세부 작업.

### 2026-12-27 — RS-D5 승인 + S1 자동분 완료 (속기 35)

- 사용자 결정 4건 승인(권장안 그대로): ① 로컬 터널 실행 — Oracle(ORB-2~4)는
  D6 전 이동(ADR-004 시점 조정.note) ② 실발송 수신처 **kjamjalee@gmail.com**
  (별도 수신처 사용자 승인 — PLAN §3) ③ D4 마감 보강을 T-C/T-D 흡수
  ④ 부정 시험(잘못된 비밀번호→FAILED) 포함.
- Gmail 앱 비밀번호 .env 반영(사용자 — OpenCode 열람 안 함). env 확인
  (비민감값만): mode=TEST_DOUBLE, enabled=false — **게이트 닫힘 유지**
  (USER+PASS만 추가, pass len 19). 실발송 스위치(SMTP_TRANSPORT_MODE=
  GMAIL_SMTP + RS_SMTP_ENABLED=true)는 S2-T-B 시작 시 사용자가 추가 +
  재시작 (PLAN §6.3 명시 활성화).
- 안전 확인: requests 전부 종단 상태(READY/WAITING_ACK/SENDING 0건) —
  재시작 시 의도치 않은 발사 위험 없음. 터널은 이미 기동 중(E2E부터
  사용자 유지).
- S1 자동분 결과:
  - api 재시작(.env 반영) + env 확인 완료
  - **egress probe PASS**: 587 outbound → 220 배너 → EHLO(STARTTLS
    advertised, 9라인) → STARTTLS 220 → **TLSv1.3**(TLS_AES_256_GCM_SHA384,
    CN=smtp.gmail.com, 인증서 2027-02-22까지). probe 특이사항: TLS 후 Gmail이
    EHLO 전까지 배너 재전송 안 함 — 검증 목적( 도달성+TLS handshake)은 충족.
  - **DCR 시뮬 PASS(201)**: S5 콘솔 설정 온전(Trusted Hosts chatgpt.com,
    Allowed Client Scopes openid, realm defaults) — 시뮬 클라이언트(RS-D5
    Sim) 즉시 삭제.
  - **smoke 재실행 52/52** (TEST_DOUBLE 모드 호스트 검증).
- 잔여(S1 사용자): ① ChatGPT 플러그인 재등록(docs/D1-CHATGPT-OAUTH-SETUP.md
  — 터널 기동·DCR 설정 온전 → S5 절차 동일) ② Owner Portal 위임 등록
  (수신처 kjamjalee@gmail.com, 행위 3종 포함, 유효 120분+ — 시나리오 소요
  시간 고려) ③ T-B/T-C 지시문 주소를 kjamjalee@gmail.com로 교체(PLAN
  §10.3 "실제 배포값으로 교체" 예시). ④ S2-T-B 시작 전 .env 2줄 추가 +
  api 재시작.

### 2026-12-27 — D5 S2 감사: 모드·EXECUTED 경로·VETOED 검증 + GmailTransport 수정 (속기 36)

- 사용자 지시(감사): T-B/C/D DB·Worker 로그·SMTP 기록 대조, Executor
  실발송/mock 모드 확인, Oracle Worker 포함 확인, "SMTP 성공 응답을 받은
  경우에만 EXECUTED·시각 기록" 코드 경로 검토·수정, 기존 요청 자동 재발송
  금지, VETOED 미발송 별도 검증, 로그 인증정보 노출 금지.
- **드라이런 대조(사용자 13:55~14:05, MCP 경로 A — mcp_call_log 19건:
  rs_get_scope/list_test_contacts/request_action/status/ping)**:
  - T-A (fff7ca0c L1): EXECUTED — draft_executed만(SMTP 없음, 설계대로)
  - T-B (4c76ea03 L2): EXECUTED — pre_recorded→send_accepted(0.3s),
    **TEST_DOUBLE** accepted
  - T-C (2be8e0d5 L3): EXECUTED — pre_recorded→ack_received(0.4s)→
    **review_passed(ACK+60.8s ✓ 권위 유지)**→send_accepted, TEST_DOUBLE
  - T-D (43d8abc8 L3): **EXECUTED — veto_committed 없음**. 등록 14:00:28 →
    status 폴링 14:00:36/14:01:28/14:02:54 — 검토창(~14:01:29) 내 veto
    미확정, 14:01:30 실행.**T-D 재실행 필요**(새 L3 + Portal 사전 open +
    즉시 veto).
  - T-E (5d067e6a): DENIED(other@example.invalid, request_denied, delivery
    없음) ✓ — rs_request_action isError(ok=f)도 로그와 일치
  - **전부 TEST_DOUBLE — 실제 발송 0건**(GMAIL_SMTP delivery 행 0, 최근
    delivery=14:01:30 TEST_DOUBLE)
- **Executor 모드**: 감사 시작 시 env mode=TEST_DOUBLE/enabled=false
  (USER+PASS만 추가 상태) → **사용자가 .env에 스위치 2줄 추가, 14:22 내
  재시작(api 리빌드)으로 GMAIL_SMTP 활성** — 기동 로그 transport=
  GMAIL_SMTP, 게이트 3조건 통과=자격증명 완비. **재시작 시점 큐 비어있음
  (전 요청 종단) — 의도치 않은 발사 없음 확인.**
- **EXECUTED 경로 감사(코드)**:
  - 유일한 전이 경로: worker recordSendOutcome **accepted 분기** — 단일
    트랜잭션(delivery UPDATE(attempted/accepted/result/code) +
    conditionalTransition SENDING→EXECUTED + send_accepted 감사).
  - accepted 원천: GmailTransport=nodemailer sendMail **resolve — SMTP
    서버 접수(DATA+250)일 때만**. EAUTH/EENVELOPE→rejected(FAILED),
    타임아웃/미분류→unknown(DELIVERY_UNKNOWN), crash→SENDING 유지→reaper.
  - reaper(stuck SENDING→DELIVERY_UNKNOWN, result IS NULL 가드)·sweep
    (→REVOKED/EXPIRED/READY 조건부)·veto·claim 어느 경로도 EXECUTED를
    산출하지 않는다.
    attempted_at/accepted_at=전송 resolve 직후 기록 트랜잭션
    now()(서버 응답 시각≈).
  - **결함 발견·수정**: GmailTransport가 성공 시 responseCode 하드코딩
    "250 accepted (gmail-smtp)" 기록(info.response 폐기 — `void info`) →
    **실서버 응답 원문 기록으로 수정**(smtp_response_code 증거 열 —
    RS-T21 대조). messageId는 our 값 유지(증거 일관성 — 의도).
  - TEST_DOUBLE의 EXECUTED=모의 접수(설계 — transport_mode 정직 기록,
    outbox .eml 캡처). 실발송 모드 요건(SMTP 성공만)은 GMAIL 경로 충족.
- **VETOED 미발송 검증**: DB — VETOED **24건→smtp_deliveries 0행**
  (REVOKED 22→0, DENIED 107→0 동일). 코드 — veto(잠금순서
  delegation→request)와 claim 재검증이 동일 잠금 규율, transitionWithAudit
  조건부 UPDATE는 WAITING_ACK/REVIEW_WINDOW/READY만 대상(VETOED 비매칭),
  claim 후보는 READY만. 시험 — T08/T13/D-15/OP-6 green(당일 재실행 포함).
- **자동 재발송 없음**: 설계 보장 — delivery request_id UNIQUE(발송권
  선점), 재시도 로직 부재(전송 1회), reaper는 DELIVERY_UNKNOWN 수렴만.
  기존 요청 전건 종단 상태 — worker 무접촉. 이번 감사는 읽기 전용 쿼리.
- **Oracle Worker 포함**: worker는 **api 프로세스 내**(server.ts listen
  후 startWorker) — api 서비스 포함 배포면 자동 포함(같은 compose 스택).
  Oracle 런북은 동일 스택 배포 → 포함(단일 인스턴스=단일 worker). Oracle
  미배포 상태(결정 1-a — D5 로컬, ORB-2~4는 D6 전).
- **로그 위생**: api 로그 300분분 credential 스캔(password/passwd/
  RS_SMTP_PASS/PRIVATE KEY/authorization_code/code_verifier/access_token)
  — **0건**. worker 로그=기동 모드 1줄+에러 name만(시크릿 부재).
- **이상치 조사 — EXPIRED 45건 중 delivery 9행**: 전부 **T14-dup 시험
  주입 artifact**(L2, k.cod.hack@gmail.com, claimed_at≈created_at,
  **result NULL — 발송 불일**, expired 감사만, 주입 시각=각 회귀 실행
  시각과 일치). claim UNIQUE skip 검증 잔여물 — 운영 결함 아님. 후속:
  시험 자체 정리(주입 행 DELETE) 검토.
- 게이트: typecheck 0, 단위 **79/79**(수정 후). api 이미지 리빌드+재시작
  (수정분 반영 — GMAIL_SMTP 모드).
- **주의 — 위임 만료**: 활성 위임 0d724f6f(kjamjalee, 3행위) **만료
  14:52:19 UTC** — S2 실발송 재실행 전 Owner Portal 재등록 필요(만료 시
  DENY delegation_expired).

### 2026-12-28 — RS-D5 완료: 실발송 시나리오 PASS + RS-D4 판정 (속기 37)

- 사용자 보고 "전체 테스트 성공"(실행 2026-12-27 14:46~14:56 UTC) →
  서버 측 대조(읽기 전용)로 전 증거 확보:
  - 시나리오 5건: T-A(ac53394e L1 EXECUTED) / T-B(0d99f674 L2 **실발송
    accepted** 14:47:23) / T-C(b5d228e9 L3 **실발송 accepted** 14:53:10 —
    ACK+**60.88s** review_passed, §11.2 권위 충족) / T-D(ad597101 L3
    **VETOED** — veto_committed ACK+2.6s, delivery 0행) / T-E(c9f3e952
    DENIED)
  - 실발송 증거: GMAIL_SMTP ×2 — smtp_response_code **실서버 응답 원문**
    ("250 2.0.0 OK … - gsmtp" ×2, af1e923 수정 효과), Message-ID 요청별
    고유, **수신처 kjamjalee@gmail.com 단일(미승인 0건)**
  - 연결 증거: OpenAI egress **9.129.128.x**(api 로그 XFF, 6+ 서브킷) +
    mcp_call_log 13콜(읽기 8/쓰기 5 — §11.2 정량 충족)
  - 독립 검증: d2-verify(b5d228e9) **VERIFY_OK**(action_hash 재계산,
    D-9, 감사 체인), witness-verify(b5d228e9·ad597101) **VERIFY_OK ×2**
    (Ed25519 서명, action_hash 3자 대조, 스냅샷 필드)
  - 거부 배제 전수: VETOED 25→0, REVOKED 22→0, DENIED 108→0 delivery 행
- docs/TEST-REPORT-D5.md 작성(§11.3 양식 기록 포함, 정리 절차 표),
  TEST-REPORT-D4 E2E 섹션 보강(결정 3-a 흡수) → **RS-D4/D5 판정 PASS**.
- 정리 잔여(PLAN §12): ① RS_SMTP_ENABLED=false(.env — 사용자) + 재시작
  (OpenCode) ② 앱 비밀번호 폐기(사용자) ③ 터널 중단(요청 시 실행)
  ④ 플러그인/DCR 설정 원복은 D6 종료 후 ⑤ 메일함 정밀 시각 보강(RS-T21
  완결).
- 다음: **RS-D6 preparation** — Oracle 이전(ORB-2~4, ADR-004 시점 조정:
  D6 전) + 오류·호환성 보완, 실증 영상, 보안 최종 정리.

### 2026-12-28 — Oracle 이전 착수: 터널 중단 + 배포 패키지 준비 (속기 38)

- 사용자 지시: 터널 중단 + Oracle 이전 진행(Free Tier만).
- **터널 중단**: cloudflared 정지(Exited 0) — 공개 URL mcp/auth.sas-security.site
  모두 **530**(오리진 미도달) 확인. 외부 노출 종료. 로컬 스택(api/keycloak/
  postgres/witness)은 루프백 유지(개발용).
- **배포 패키지**: `rs-dots-deploy.zip`(417KB — git archive HEAD df91c18:
  tracked 파일만, .env/node_modules/dist 제외 — 비밀 미포함 확인).
  위치: 임시 디렉터리(사용자 scp용).
- ADR-004 승인안 재확인: A1.Flex 2 OCPU/12GB 단일 인스턴스, Ubuntu 24.04
  aarch64, 비밀 .env 복사(핵심 6키 + RS_SECOND_CLIENT_SECRET 선택 — SMTP
  키는 D6 실발송 시에만, 게이트 기본 닫힘), zip+scp, fresh start, 터널
  rs-d0 재사용(hostname/DNS 변경 0).
- **잔여(사용자 — ORB-2)**: VM 프로비저닝(런북 Phase 1~2) 완료 후 보고
  (VM 공인 IP) → ORB-3~4(전달/배포/검증/전환) 이어서 진행.
- 정리 잔여 reminder: .env RS_SMTP_ENABLED=false(사용자) + 앱 비밀번호
  폐기(사용자) + 메일함 정밀 시각 보강(선택).

### 2026-12-28 — GitHub public 저장소 구축 (속기 39)

- 사용자 제안("배포 전 GitHub 소스 관리?") → 평가: 유용(VM git 기반 배포·
  갱신, 백업, ADR-004 결정 4 승인 시점). 사전 검증: .env 히스토리 미포함,
  secret 패턴 스캔 clean(PROGRESS "PRIVATE KEY" 적중 = 로그 스캔 용어
  참조), gh CLI 인증 확인(ganadara135 — HTTPS/keyring).
- **사용자 결정: public + main push** (private 권장안 override — 이메일
  노출 인지: k.cod.hack@…/kjamjalee@… 코드·문서 포함).
- AGENTS.md: 원격 정책 행 갱신(public+main push 승인, 비밀 금지 유지,
  노출 인지 기록) + Gmail 발송 상태 행 현행화(3중 게이트 — D5 완료) —
  커밋 27f70e0.
- `gh repo create record-seal-dots --public --source=. --remote=origin
  --push` — **48 커밋 전체 이력 push**, 검증: visibility=PUBLIC,
  origin/main == local HEAD(27f70e0), clean tree.
- Oracle 절차 단순화: VM에서 **git clone**(public — 자격증명/deploy key
  불필요), 갱신 = git pull — 런북 Phase 3 개정, ADR-004 "결정 4 갱신"
  노트. zip(rs-dots-deploy.zip)은 폴백 유지.
- 비고: 공개 범위 변경 시 저장소 settings에서 private 전환 가능(원클릭,
  이력 보존).

### 2026-12-28 — Oracle VM 프로비저닝 진행: 네트워크 완성 / A1 용량 대기 (속기 40)

- 사용자 지시(Chrome Oracle 콘솔 로그인 상태 + 직접 배포 권한) → **browse
  도구로 사용자 Chrome 콘솔 작업**. 배포 SSH 키 쌍 생성
  (`C:\Users\kcod\.ssh\rs_dots_oracle` — ed25519, 공개키는 콘솔 등록용,
  개인키는 로컬 전용).
- **계정/리전 확인**: Free Trial 계정("Free Tier account" 배너), **home
  region = Japan East (Tokyo, ap-tokyo-1)**, 단일 리전 구독(타 리전 불가 —
  Always Free A1은 home region 한정이라 "Free Tier만" 지시와 정합).
- **네트워크 구성 완성** (런북 Phase 1 대체 경로 — 인라인 플로우는 public IP
  스위치 비활성이라 확인됨):
  - VCN `rs-dots-vcn` (10.0.0.0/16, DNS hostnames, Available)
  - Subnet `rs-dots-subnet-public` (10.0.0.0/24, **regional**, Public, Available)
  - IGW `rs-dots-igw` (VCN 첨부 — 라우트 규칙 수용으로 검증)
  - 라우트 규칙 **0.0.0.0/0 → rs-dots-igw** (default route table, Static)
  - Security list: VCN 기본(SSH 22 ingress 기본 규칙)
- **인스턴스 생성 — A1 용량 차단**:
  - 마법사 작성 완료: `record-seal-dots` / **Canonical Ubuntu 24.04 Minimal
    aarch64**(2026.11.05-0) / A1.Flex / AD-1 / SSH키 paste / 기존
    VCN·subnet 선택 / **public IPv4 자동 할당 ON** / boot volume 기본(46.6GB)
  - Create ×5 → **"Out of capacity for VM.Standard.A1.Flex in AD-1"**
    (2 OCPU/12GB·1 OCPU/6GB 모두), 1회 "Too many requests"(rate limit)
  - 마법사가 AD-1만 제공(AD-2/3 미등재 — 용량 없음 추정), 2.5분 간격
    재시도도 동일 → **brute-force 중단**
- **보존 상태**: 브라우저 탭 637(마법사 폼 — **새로고침 금지**), 640(VCN
  페이지). VCN/subnet/IGW/라우트 영속 — 용량 열리면 Create 즉시 가능.
- **옵션(사용자)**: ① 언제든 "재시도" → 보존 탭에서 즉시 Create ②
  automation 예약 리마인드/재시도 job ③ 저피크 시간대(UTC 심야/새벽) ④ PAYG
  전환(유료 용량 우선 — "Free Tier만" 지시와 상충, 별도 승인 필요).
- 콘솔 UI 관찰(런북 기록): iframe(sandbox-maui-preact-container) 내부
  controls, selection-card 라디오(force click 무효 → text selector),
  password manager popup 간헐 차폐(Escape 제거), Free Trial 배너.

### 2026-12-28 — Oracle 재시도 세션: 콘솔 세션 만료 → 재로그인 → 마법사 재구성 → 용량 재차단 (속기 41)

- 사용자 "재시도" → Create 재시도 2회 모두 **"Out of capacity A1.Flex AD-1"**
  (2/12·1/6 동일). 1시간 간격 automation job 등록(1회 발화 후 종료됨).
- 지역 변경 검토(사용자 질문): Oracle 문서 확인 결과 **불가** — home region
  불변("can't change after provisioned"), Always Free 컴퓨트는 home region
  한정, Trial tenancy는 단일 리전 구독, Tokyo는 AD 1개(AD 전환 대안 없음).
  2026-07부터 Always Free A1 할량 반감(4/24 → **2/12**) 확인 — 현재 요청이
  최대치. PAYG 전환 시 home 외 리전 과금(~$30/월 수준) — 사용자 승인 필요,
  미전환. **결론: Tokyo 대기 유지**.
- job 1회 발화 후 **콘솔 세션 만료** 발견(모든 탭 sign-in 리다이렉트) →
  handoff 7분 타임아웃 → job pause 시도(이미 done) → 사용자에게 재로그인
  요청. 사용자 "재로그인함" 확인.
- **마법사 재구성**(탭 504978718): name/image(Ubuntu 24.04 Minimal
  aarch64)/shape(A1.Flex 2/12)/네트워크(rs-dots-vcn·subnet·public IPv4 ON)/
  SSH 공개키 paste — Review **4 of 4** 확인 후 Create → **여전히
  "Out of capacity AD-1"**. 폼 상태 보존(6개 필드 검증 완료).
- **automation job v2** 등록(`aut_2b99f2984001SwoLCOg89xKd2H`, 1시간 간격,
  7일 만료): 마법사 탭 감지 → popup Escape → Review 이동 → Create →
  capacity 에러 무음 재시도 / 성공 시 Phase 2 onward 자동 지시.
- 콘솔 UI 관찰 추가: 단계 이동은 **Next 버튼** 기준으로 함(스텝 버튼 직접
  클릭은 간헐 무효), accordion 재빌드 시 **SSH 키 값 유실** 발생(재입력
  필요), password manager popup이 Create 직전에도 간헐 등장(Escape로 제거).

### 2026-12-28 — PAYG 전환 + E4 브릿지 생성 성공 + 배포 착수 (속기 42)

- **PAYG 업그레이드 완료 확인**: 콘솔 "Upgrade and Manage Payment" → Plan
  Type = Pay As You Go (사용자 실행). 기존 Universal Credits 구독(SGD 400
  = $300 trial)은 1/24까지 유지 — 그 이후/소진 시 실결제.
- **capacity 벽 재확인(shape 수준)**: A1 2/12, A1 4/24(방식 B), E5.Flex 1/6
  모두 "Out of capacity … AD-1" — Tokyo AD-1의 shape 풀 고갈(무료/유료 무관).
  방식 B(무료 초과분→리사이즈)는 capacity 벽으로 실행 불가 확인.
- **방식 A 승인·실행**: 사용자 승인 후 **VM.Standard.E4.Flex 1 OCPU/6GB**
  브릿지 생성 성공 — `record-seal-dots` / **129.203.129.54** / Running /
  Dec 28 00:15 UTC / AD-1 FD-1 / Ubuntu 24.04 Minimal(x86_64). 예상 비용
  참고: E5 1/6 = $45.94/월 다이얼로그, E4 1/6 실측은 Cost Analysis 추후.
- **Phase 2~3 완료**: SSH OK(x86_64 Ubuntu 24.04.5, 5.9GB) → Docker
  29.10.2 설치(get.docker.com, server x86_64) → `git clone`
  (HEAD a6ddc38, public repo — 자격증명 불필요 확인).
- **automation 정리**: 하트비트 v3 pause(인스턴스 생성으로 불필요),
  **브릿지 데드라인 리마인더** 등록(2027-01-03 09:00 KST — 크레딧 잔액/
  소진 예상일 점검 + 삭제 vs 유지 vs A1 재생성 결정 요청).
- **잔여(ORB-3)**: .env 6키 scp(사용자) → VM에서 RS_SMTP_ENABLED=false
  게이트 확인 → `docker compose -p rs-dots-poc up -d --build` → healthz/
  portal/issuer 검증 → 터널 기동(사용자 확인 필요).
- 편차 기록: ADR-004의 A1 2/12 → **E4.Flex 1/6 브릿지**(capacity) —
  크레딧 소진 전 삭제 후 A1 무료 재생성 또는 사용자 결정(리마인더 참조).

### 2026-12-28 — VM 스택 가동+검증 완료, 직접 공개 전환 계획 (속기 43)

- **VM 스택 가동·검증 완료**(ORB-3 일부): `.env` scp(사용자) → chmod 600 + 키 6+1개
  이름 대조 + RS_SMTP_ENABLED=false 게이트 → `compose up -d --build` →
  4 컨테이너 healthy, healthz ok(0.2.0), portal 200, issuer/realm 200,
  kc-bootstrap exit 0. issuer 문자열은 로컬(D5 검증본)과 동일.
- keycloak은 호스트 미노출(설계) — 검증은 compose 네트워크 내 node fetch로 수행.
- **사용자 지시: 터널 대신 직접 공개** → `docs/PLAN-DIRECT-EXPOSURE-v1.0.md` 작성
  (P0 승인=지시). 설계: Caddy 컨테이너 ingress(80/443), DNS A DNS-only,
  ACME http-01, 앱 URL 설정 변경 0(compose가 이미 공개 URL 기준), 롤백=터널 보존.
- P2 코드측 완료: compose `proxy` 서비스(caddy:2-alpine)+`deploy/caddy/Caddyfile`
  추가, `docker compose config` 검증 OK. ADR-004 대체 포인터 추가. TASKS ORB-5 [진행].
- 잔여 순서: 커밋 → VM pull → P1 sec list(80/443) → P3 DNS A → P4 Caddy 기동
  (ACME) → P5 공개 검증 → P6 reserved IP → P7 터널 정리 결정.

### 2026-12-28 — 직접 공개 전환 실행 완료: 공개 URL 라이브 (속기 44)

- **P1 완료**: rs-dots-vcn 기본 security list에 ingress 80/443(0.0.0.0/0, TCP)
  추가 — browse 콘솔 작업(세션 만료 2회 → 사용자 재로그인 handoff).
- **P3 완료**: Cloudflare DNS `mcp`/`auth` → **A 129.203.129.54, DNS only**
  (기존 Tunnel 레코드 인플레이스 편집: Type CNAME→A, target 교체, proxy
  switch off). 롤백용 터널 UUID 확인: `732e52f8-…-f1fa1b4a368b.cfargotunnel.com`
  (mcp target 필드에서 포착, _cf-custom-hostname TXT와 동일).
- **P4 완료**: VM `compose up -d proxy` → **ACME http-01 발급 성공**(mcp·auth
  모두, Let's Encrypt) — Caddy TLS 서빙 시작.
- **P5 완료(로컬 PC 외부 경로)**: healthz 200 / portal 200 / http→https 308 /
  issuer discovery = `https://auth.sas-security.site/realms/rs-d0` (api
  KEYCLOAK_ISSUER와 일치). MCP initialize 프로브 400 request_error — **로컬
  스택과 동일 응답** → 프록시 투명성 확인(인증 없는 프로브의 정상 거부).
- 런북 대체 노트 추가. 터널 자산(cloudflared 서비스·rs-d0·hostname) 보존 —
  롤백: DNS CNAME 복원 + `--profile tunnel up -d cloudflared`.
- 잔여: P6 reserved IP(강화), P7 터널 정리 결정(사용자), 포털 브라우저 로그인
  실측(사용자), 플러그인 재등록·dots 재시험(ORB-4), SMTP egress 실측(Phase 8).
- **Keycloak 운영 조치(2026-12-28, VM realm)**: VM realm fresh라 수동 설정
  부재 확인(admin API 프로브) → clients/scopes/realm defaults는 bootstrap으로
  전량 준비됨 검증. 사용자 4명 생성(사용자 콘솔). **registrationAllowed
  false→true 토글**(admin API PUT 204+검증 — DCR 전제). authorize 스모크:
  rs-owner/rs-agent-web 공개 redirect 200, evil redirect 400(검증 작동).
  잔여 수동(플러그인 재등록 시): Trusted Hosts=chatgpt.com·sender-match OFF·
  Client URIs Must Match ON·Consent ON·Allowed Client Scopes+=openid (콘솔 —
  trustedHosts는 realm 표현 필드 아님, D1 §0-5).

### 2026-12-28 — 포털 로그인 실측 완료 + SMTP egress PASS (속기 45)

- **포털 브라우저 로그인 실측 완료**(사용자): https://mcp.sas-security.site/portal
  → Keycloak 로그인 → Owner 대시보드 체인 정상 → **ORB-3 검증 종결**.
- **SMTP egress 실측(VM→Gmail)**: TCP 587 OK + TLS 1.3 handshake 성공
  (CN=smtp.gmail.com) — Phase 6 egress 통과. 실발송은 여전히 3중 게이트
  닫힘(RS_SMTP_ENABLED=false) + Phase 8 승인 대상.
- DCR 정책 콘솔 경로 문서 확인: **Clients → Client registration → Anonymous
  access policies**(Trusted Hosts/Consent/URI matching 등) — ORB-4 재등록 직전 설정.
- 잔여: ORB-4(플러그인 재등록·dots 재시험), P6 reserved IP, P7 터널 정리 결정,
  Phase 8 SMTP 실발송(승인 시), 브릿지 데드라인 리마인더 1/3.

### 2026-12-28 — P7 터널 자산 정리 진행 (속기 46)

- **고아 TXT 삭제 완료**: `_cf-custom-hostname.sas-security.site` TXT
  (98f17c03-5231-4a0b-b374-f406c6505fd9) — DNS 콘솔 Edit→Delete로 제거
  (터널 hostname 검증 잔여물).
- **터널 rs-d0 삭제 = 사용자 수동 예정**: Zero Trust 앱(one.dash.cloudflare.com)이
  browse 자동화에서 본문 미렌더링(내비만, #root innerText=0) → UI 자동화 불가.
  수동 단계 전달됨(Zero Trust → Networks → Tunnels → rs-d0 → Delete).
- 롤백 재작성 참조 기록: hostname 매핑 mcp→http://api:8787,
  auth→http://keycloak:8080 · 터널 UUID 732e52f8-8d0f-4ca4-a3ef-f1fa1b4a368b ·
  DNS A(129.203.129.54, DNS only)는 운영 경로로 유지.
- 삭제 확인 후 조치: compose cloudflared 서비스 deprecated 주석, 로컬/VM
  .env의 CLOUDFLARE_TUNNEL_TOKEN 행 정리(사용자 관리 파일 — 권고).
- **P7 완료(2026-12-28)**: 터널 rs-d0 삭제 확인(사용자 수동). VM .env의
  CLOUDFLARE_TUNNEL_TOKEN 행 삭제(grep 0 잔존, compose config RC=0 —
  `:-` 기본값이라 타 서비스 무영향). compose cloudflared deprecated 주석
  추가(서비스 정의는 롤백 코드 경로로 보존). 로컬 .env 토큰 행은 사용자
  자가 정리(파일 오픈 확인).

### 2026-12-28 — ORB-4 커트오버 재시험 PASS: dots T-1~3 + 서버 대조 (속기 47)

- 플러그인 재등록(사용자) 완료 — 서버 반영 확인: DCR 클라이언트
  `3b16ccfd-2d13-4447-b582-b434324a84ef` 존재(realm rs-d0).
- dots 재시험 T-1(rs_ping)/T-2(rs_create_test_record)/T-3(rs_get_test_record)
  성공(사용자 실측) — VM postgres 대조: probe_records
  `b8573bad-5dcc-43e4-94e7-4658458c4b23` / `DOTS-ORB4-T02` /
  2026-12-28 10:39:28.669+00 / source `mcp`.
- TEST-REPORT-D5 §10 보강 섹션 추가(PASS 판정). TASKS ORB-4 [완료].
- 다음: RS-D6(오류·호환성 보완·실증 영상·보안 최종 정리) + 잔여 결정
  (P6 reserved IP, 브릿지 lifecycle 1/3 리마인더, Phase 8 SMTP 승인).

### 2026-12-28 — RS-D6 착수: S1-1 재시작 내성 PASS (속기 48)

- TASKS RS-D6 [진행], docs/RS-D6-Detailed-Plan-v1.0.md 작성(S1 오류·재시작·호환성 /
  S2 실증 스크립트·영상 / S3 보안 정리(데모 후, 승인 하) / S4 산출물 검증).
- **S1-1 PASS**: VM `sudo reboot` → SSH 복귀(~30s) → 컨테이너 5개 자동 회복
  (restart: unless-stopped), probe_records 2건 보존, Caddy ACME cert 볼륨
  보존(재발급 0), 공개 체인 복원(healthz/portal 200, issuer https).
- **S1-2 인벤토리**(문서화 대상 관측 동작): ① 미인증 MCP probe 400 request_error
  = OAuth 게이트 설계 동작 ② 내부 issuer http://…:8080 vs 공개 https — Caddy XFP로
  공개 발급 정상 ③ 로컬 .env RS_SMTP_PASS 공백(Gmail 앱 pw) — bash source 불가,
  compose 정상 ④ 멀티아키(브릿지 x86 ↔ A1 arm) 동일 compose·이미지 ⑤ EXPIRED
  artifact = 시험 잔여물(운영 결함 아님, D6-S3 정리 후보).
- 결정 대기: ① S2 스크립트 우선+영상 선택 ② Phase 8 SMTP 재실증 vs 스킵
  ③ S3 실행 시점(데모 후).

### 2026-12-28 — RS-D6-S2 확장: Portal 공개 사용 가이드 + 데모 계정 라이브 (속기 49)

- 사용자 요청(포털에 사용 방법 표시 + 데모 계정 + 무비밀번호 입장 검토 + Keycloak 설정법)
  → S2 범위 확장: 포털 로그인 카드에 **사용 방법 5단계 + 데모 계정 카드** 공개.
- 구현: api `GET /api/demo-info` 공개 엔드포인트(RS_DEMO_ENABLED 게이트, env 전용
  자격증명 주입 — 저장소 미포함) + portal UI(guide/demo-card, 자격증명 복사 버튼,
  공개 자격증명 고지) + compose 패스스루 + smoke 체크 2건(54 checks).
- **gate: typecheck 0 / unit 0 / smoke 54/54** — L3 witness ACK 2건 실패는
  witness 컨테이너 stale 상태로 확인, restart로 해소(변경과 무관).
- VM 배포: .env 게이트 행(RS_DEMO_ENABLED/USER/PASSWORD — 비밀번호 VM 내 생성,
  미출력) + Keycloak `demo` 사용자 생성(201)+비밀번호 설정(204) + api 재빌드.
- 공개 검증: /api/demo-info → {"demo":{"user":"demo",…}} · 포털 UI 가이드+카드
  렌더 확인(브라우저 스냅샷). 커밋 8a60cb8 + 문구 공백 수정.
- 무비밀번호 입장 검토 결론(사용자 전달): 데모 카드=zero-friction 경로(구현 완료),
  실사용자 온보딩은 Keycloak email OTP 자체 등록 선택지(SMTP=Realm Settings→Email,
  required actions=Authentication→Required actions) — 실행은 결정 후.

### 2026-12-28 — RS-D6-S2 확장 2: 포털 i18n(EN/KO 기본 EN) + 데모 카드 가시성 (속기 50)

- 사용자 요청(데모 카드 가시성 + 한/영 선택시 페이지 대응 + 기본 영문) → i18n 구현:
  - `i18n.ts`: en/ko 사전(~110키, ko는 Record<TKey,string>로 키 누락 컴파일 강제),
    `useT()`(useSyncExternalStore), localStorage `rs-portal-lang`(기본 **en**).
  - `LangSwitch.tsx`: 로그인 카드 상단 + Owner/Agent topbar 배치.
  - App/OwnerApp/PendingActions/Delegations/Audit/AgentApp/auth/api 문구 전체 t()
    전환(에러 문구 포함), styles.css에 lang-switch/login-top 추가.
- **검증(브라우저)**: 기본 EN("How to use"/"Demo account"/"Owner login") → 한국어
  클릭 시 KO 전환("사용 방법"/"데모 계정"/"Owner 로그인") → 복귀. Owner Portal
  셸(로그인 후) i18n 렌더 확인. 데모 카드 렌더 확인(username demo + 비밀번호 표시).
  데모 자격증명 브라우저 로그인 e2e는 이 브라우저 Keycloak SSO 세션 재사용으로
  로그인 화면 미노출 — 자격증명은 서버 측 설정(201/204) 검증됨, 사생활 창 실측은
  사용자 잔여.
- 게이트: typecheck 0 / unit 0 fail / smoke 54/54. 커밋 a6d3b50 push, VM pull+재빌드.
- 잔여: S2 데모 스크립트/영상, Phase 8 SMTP 결정, P6 reserved IP, 브릿지 1/3 리마인더.
- 후속 요청 반영(aa25fc5): 데모 패널 **무조건 렌더**(게이트 off/fetch 실패 시
  비활성 안내 문구), 버튼 "Copy password"(비밀번호만 클립보드 복사). 라이브
  검증: 로그인 카드에서 패널+버튼+username demo 표시 확인. (참고: /portal?v=…
  쿼리는 SPA fallback 판정(/portal/ prefix)과 불일치로 404 — 검증 시 쿼리 없이.)

### 2026-12-28 — Phase 8 SMTP 재실증 PASS (Oracle) (속기 51)

- 게이트 개방 구간(14:1x~14:3x UTC) dots T-B(L2)·T-C(L3) 실발송: 서버
  EXECUTED + smtp_deliveries accepted + **250 2.0.0 OK gsmtp ×2**, T-C
  검토창 ACK+60.2s 충족. 수신 증거: 사용자 **스팸함 발견**(데이터센터 IP
  필터링 기대 — 한계 기록).
- 사고·수정: 위임 등록이 폼 기본 연결(2a3e960a)에 묶여 dots 연결(875bff16)과
  불일치 → delegations:[] 거부 → UPDATE connection_id 1행 수정(범위 불변).
- 종료: VM 게이트 **이중 차단**(enabled=false + TEST_DOUBLE) + api 재시작 검증.
- TEST-REPORT-D5 §11 작성(PASS 판정 + 한계 4건). T-D/T-E는 Oracle 미재실행
  (D5 로컬 검증본 유지).
- 잔여(사용자): 앱 비밀번호 폐기(정리), 로컬 .env SMTP 잔여 확인. 파이프라인 잔여:
  S2 데모 스크립트/영상, P6 reserved IP, 브릿지 1/3 리마인더, D6 보안 정리.