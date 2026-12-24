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