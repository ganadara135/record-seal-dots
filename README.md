# record-seal-dots

Record Seal × ChatGPT Dots(봉봉) 실증 프로젝트 저장소 — 현재 **RS-D1 단계**
(S1 구조 재편, S2 PostgreSQL, S3 Keycloak/OAuth 완료).
상세 계획은 [PLAN.md](PLAN.md) v1.1 + [docs/RS-D1-Detailed-Plan-v1.0.md](docs/RS-D1-Detailed-Plan-v1.0.md)(승인)를 따른다.

RS-D0(연결 가능성 검증)는 **PASS(경로 A: 커스텀 MCP Plugin → 봉봉)** 로 완료됐다 —
상세는 [docs/TEST-REPORT-D0.md](docs/TEST-REPORT-D0.md). 현재는 본체 기반 단계이다.

## 범위

- MCP Streamable HTTP 서버 (`POST/GET/DELETE /mcp`)
- 제한된 공개 health 엔드포인트 (`GET /healthz`)
- 도구 3종 (비민감 고정 fixture만 사용):

| 도구 | 입력 | 출력 | 종류 |
|---|---|---|---|
| `rs_ping` | 없음 | 서버 상태 + 서버 시각(UTC ISO-8601) | 읽기 |
| `rs_create_test_record` | `label` (선택, 기본 `rs-d0-fixture`) | `record_id`(UUID), `created_at` — **서버 발급** | 쓰기 |
| `rs_get_test_record` | `record_id` (UUID) | 기록 또는 `found=false` | 읽기 |

- 테스트 기록 영속화 (D0: SQLite → **D1 S2부터: PostgreSQL 16** + SQL migration)
- MCP 호출 로그 (stdout JSON lines + `mcp_call_log` 테이블)
- rate limit, 요청 크기 제한, 세션 수/유휴 제한
- **OAuth 리소스 서버 (S3~)**: `/mcp`와 agent/owner 경로는 스코프 가드 필수
  (Keycloak realm `rs-d0`, scopes: `rs.tools.read`/`rs.tools.write`/`rs.owner`)
- API 계약 스터브 (`/api/agent/*`, `/api/owner/*` — 권한 가드 + 501, 구현은 D2/D4)

포함하지 않는 것(의도적): 위임·정책 엔진(D2), Witness·Gmail SMTP(D3),
Owner Portal UI(D4), 블록체인 앵커링(후속).

## 빠른 시작

### Docker (권장)

전제: `.env`에 시크릿 4개 설정 (누락 시 compose가 `:?` 가드로 거부):

| 키 | 용도 |
|---|---|
| `POSTGRES_PASSWORD` | DB(api/postgres) — URL-safe(hex/base64url) 유지 |
| `KC_BOOTSTRAP_ADMIN_PASSWORD` | Keycloak 관리자(첫 기동 1회 초기화) |
| `RS_OWNER_CLIENT_SECRET` | rs-owner 클라이언트 시크릿 |
| `RS_TEST_CLIENT_SECRET` | rs-test-client 시크릿(통합시험/smoke 토큰) |

생성 예: `node -e "console.log(require('crypto').randomBytes(24).toString('hex'))"` (키별로 별도 값)

```powershell
docker compose -p rs-dots-poc config          # 검증
docker compose -p rs-dots-poc up -d --build   # 기동 (api + postgres + keycloak)
docker compose -p rs-dots-poc ps              # 상태 (모두 healthy 확인)
docker compose -p rs-dots-poc logs --tail 100 # api 시작 로그에 migration 적용 기록
```

- 기동 순서: postgres → db-bootstrap(keycloakdb 생성) → keycloak → kc-bootstrap(realm rs-d0 +
  클라이언트/스코프/audience mapper, idempotent) → api. one-shot 컨테이너는 재시작 안 함.
- api 컨테이너가 **시작 시 `db/migrations`를 자동 실행**(node-pg-migrate)한 뒤 리스닝한다.
- postgres·keycloak 모두 호스트 포트를 노출하지 않는다(compose 네트워크 내부 전용).
  관리 접근: `docker compose -p rs-dots-poc exec postgres psql -U rs_api -d rs_api`
  (Keycloak 관리 콘솔은 S5에서 터널 경유 `auth.sas-security.site`로만 접근 예정)
- 서버는 호스트 `127.0.0.1:8787`로만 노출된다(외부 직접 노출 없음).
- 종료: `docker compose -p rs-dots-poc down` (`-v` 금지 — 데이터 볼륨 보존).

### 로컬 (Node.js 24+ / 개발용)

`DATABASE_URL`과 `KEYCLOAK_ISSUER`가 필요하며(S2/S3부터 필수), postgres·keycloak이 호스트에
노출되지 않으므로 **compose 스택 기동을 권장**한다. 호스트에서 직접 실행하려면 도달 가능한
PostgreSQL/Keycloak을 별도로 준비해야 한다:

```powershell
npm ci
npm run build
$env:DATABASE_URL="postgres://rs_api:<비밀번호>@<호스트>:5432/rs_api"
$env:KEYCLOAK_ISSUER="http://<keycloak 호스트>:8080/realms/rs-d0"
node apps/api/dist/server.js   # 시작 시 migration 자동 실행
```

## 테스트

```powershell
npm run typecheck     # tsc --noEmit (워크스페이스 전체)
npm run build         # contracts → core → api
npm test              # 단위 테스트 — api 8 + contracts 7 + core 13 = 28건
                      # (apps/api/tests/unit, packages/*/tests — 워크스페이스 일괄 실행)
npm run smoke         # 호스트 실행 — 비인증 모드(부분 검사): healthz 공개 + /mcp 401 + metadata
                      # 전체 suite(30 checks)는 아래 "인증 모드"로 컨테이너 네트워크 안에서 실행
```

통합 시험(스키마/제약 9 + 권한 차단 9 = 18건 — 컨테이너 안에서 실행, compose 스택 기동 필요):

```powershell
docker compose -p rs-dots-poc run --rm -v "${PWD}:/work" -w /work `
  -e RS_TEST_API_URL=http://api:8787 `
  -e RS_TEST_TOKEN_URL=http://keycloak:8080/realms/rs-d0/protocol/openid-connect/token `
  api node --test tests/integration/
# db.test: 별도 rs_api_test DB를 자동 생성/사용 — 운영 DB(rs_api)를 건드리지 않는다.
# auth.test: I-1~I-9 권한 차단 매트릭스 (RS_TEST_CLIENT_SECRET은 api 서비스 env에서 상속).
```

smoke 인증 모드(전체 suite — client_credentials 토큰 사용):

```powershell
docker compose -p rs-dots-poc run --rm -v "${PWD}:/work" -w /work `
  -e MCP_BASE_URL=http://api:8787/mcp `
  -e RS_TEST_TOKEN_URL=http://keycloak:8080/realms/rs-d0/protocol/openid-connect/token `
  api node tests/smoke.mjs
```

### MCP Inspector

> **S3부터 `/mcp`는 OAuth 필수**라 Inspector 직접 연결은 401을 받는다.
> 로컬 시험은 smoke/통합 시험(위)으로 대체하고, 실제 커넥터 검증은
> S5(터널 + ChatGPT 플러그인 재등록)에서 수행한다. 아래 D0-era 명령은
> 비인증이 허용하던 시기 참고용이다.

```powershell
# 웹 UI (브라우저)
npx -y @modelcontextprotocol/inspector
# → Transport: Streamable HTTP, URL: http://127.0.0.1:8787/mcp (또는 터널 공개 URL)

# CLI (헤드리스 검증 — RS-D0에서 실제로 사용함, S3 이전 동작)
npx -y @modelcontextprotocol/inspector --cli --transport http --server-url http://127.0.0.1:8787/mcp --method tools/list
```

### 보조 도구

```powershell
# 최근 MCP 호출 로그 — postgres가 호스트 미노출이라 컨테이너 안에서만 실행:
docker compose -p rs-dots-poc exec -T api node /app/tools/call-log.mjs
docker compose -p rs-dots-poc exec -T -e LIMIT=10 api node /app/tools/call-log.mjs

# 재시작 전후 영속성 확인 (S3부터 /mcp 인증 필요 — 컨테이너 네트워크 안에서 실행)
docker compose -p rs-dots-poc run --rm -v "${PWD}:/work" -w /work `
  -e MCP_BASE_URL=http://api:8787/mcp `
  -e RS_TEST_TOKEN_URL=http://keycloak:8080/realms/rs-d0/protocol/openid-connect/token `
  api node /work/tools/persist-check.mjs create            # record_id 출력
# (docker compose -p rs-dots-poc restart api 후)
docker compose -p rs-dots-poc run --rm -v "${PWD}:/work" -w /work `
  -e MCP_BASE_URL=http://api:8787/mcp `
  -e RS_TEST_TOKEN_URL=http://keycloak:8080/realms/rs-d0/protocol/openid-connect/token `
  api node /work/tools/persist-check.mjs get <record_id>   # 조회
```

## 외부 연결 (사용자 작업, 별도 확인 필요)

1. Cloudflare Tunnel: [docs/D0-CLOUDFLARE-TUNNEL.md](docs/D0-CLOUDFLARE-TUNNEL.md)
2. **ChatGPT Plugin 등록 및 봉봉 시험 (OAuth — 현재 절차)**:
   [docs/D1-CHATGPT-OAUTH-SETUP.md](docs/D1-CHATGPT-OAUTH-SETUP.md)
3. (참고) D0 no-auth 시절 절차: [docs/D0-CHATGPT-PLUGIN-SETUP.md](docs/D0-CHATGPT-PLUGIN-SETUP.md)
   — S3부터 `/mcp`가 OAuth 필수라 더 이상 동작하지 않는다.

목표 공개 주소: `https://mcp.sas-security.site/mcp`
**DNS 변경 및 외부 공개는 사용자 확인 후에만 진행한다** (PLAN.md 제한 사항).
기존 `demo.sas-security.site` 및 AWS 운영환경은 변경하지 않는다.

## 보안 원칙

- 비밀정보를 코드·로그·문서·Git에 남기지 않는다. `.env`는 Git 제외, `.env.example`에만 placeholder.
- S3부터 `/mcp`는 **OAuth 필수**(Keycloak, ADR-002). **비민감 고정 fixture만** 처리하며,
  터널 노출은 단기 운영 후 중단한다(PLAN.md §12).
- 토큰 원문은 어떤 로그에도 남기지 않는다(세션 ID는 8자리 축약, 검증 실패는 name만).
- 로그에는 세션 토큰 전문 대신 앞 8자리만, 에러는 name+축약 message만 기록한다.
- 라벨 입력은 문자 집합/길이 제한으로 injection·개인정보·URL 유입을 차단한다.
- 실제 Gmail 발송 기능은 없다. SMTP는 RS-D3 이후 범위이며 그때도 승인된 테스트 구성만 사용한다.

## 문서

| 파일 | 내용 |
|---|---|
| [PLAN.md](PLAN.md) | 전체 실증 계획 v1.1 |
| [TASKS.md](TASKS.md) | 작업 분해 및 상태 |
| [PROGRESS.md](PROGRESS.md) | 진행 상황·시험 결과 로그 |
| [AGENTS.md](AGENTS.md) | 저장소/실행 권한 경계 (AI 에이전트 규칙) |
| [docs/D0-CLOUDFLARE-TUNNEL.md](docs/D0-CLOUDFLARE-TUNNEL.md) | 터널 설정 예시 |
| [docs/D1-CHATGPT-OAUTH-SETUP.md](docs/D1-CHATGPT-OAUTH-SETUP.md) | Plugin 등록·시험 절차 (OAuth — S5) |
| [docs/D0-CHATGPT-PLUGIN-SETUP.md](docs/D0-CHATGPT-PLUGIN-SETUP.md) | (과거) D0 no-auth 시절 절차 |
| [docs/TEST-REPORT-D0.md](docs/TEST-REPORT-D0.md) | RS-D0 연결 시험 보고서 — **PASS(경로 A)** |
| [docs/ADR-001-SCOPE.md](docs/ADR-001-SCOPE.md) · [ADR-002-AUTH](docs/ADR-002-AUTH.md) · [ADR-003-ENFORCEMENT](docs/ADR-003-ENFORCEMENT.md) | RS-D1 설계 결정 (**승인** 2026-12-25) |
| [docs/RS-D1-Detailed-Plan-v1.0.md](docs/RS-D1-Detailed-Plan-v1.0.md) | RS-D1 세부 계획서 (**승인** 2026-12-25) |