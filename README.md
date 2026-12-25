# record-seal-dots

Record Seal × ChatGPT Dots(봉봉) 실증 프로젝트의 **RS-D0 단계** 저장소.
상세 계획은 [PLAN.md](PLAN.md) v1.1을 따른다.

RS-D0의 목표는 본체 구현이 아니라 **최소 MCP probe 서버를 만들어 실제 ChatGPT/봉봉과
연동 가능한지(연결 가능성)를 검증하는 것**이다.PLAN.md §2.3.

## 범위 (RS-D0)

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

포함하지 않는 것(의도적): 인증/OAuth, 위임·정책 엔진, Gmail SMTP, Owner Portal,
블록체인 앵커링. 이는 RS-D1 이후 범위이다.

## 빠른 시작

### Docker (권장)

전제: `.env`에 `POSTGRES_PASSWORD` 설정 (S2부터 필수 — 없으면 compose가 거부).

```powershell
docker compose -p rs-dots-poc config          # 검증
docker compose -p rs-dots-poc up -d --build   # 기동 (api + postgres)
docker compose -p rs-dots-poc ps              # 상태 (모두 healthy 확인)
docker compose -p rs-dots-poc logs --tail 100 # api 시작 로그에 migration 적용 기록
```

- api 컨테이너가 **시작 시 `db/migrations`를 자동 실행**(node-pg-migrate)한 뒤 리스닝한다.
- postgres는 호스트 포트를 노출하지 않는다(compose 네트워크 내부 전용).
  관리 접근: `docker compose -p rs-dots-poc exec postgres psql -U rs_api -d rs_api`
- 서버는 호스트 `127.0.0.1:8787`로만 노출된다(외부 직접 노출 없음).
- 종료: `docker compose -p rs-dots-poc down` (`-v` 금지 — 데이터 볼륨 보존).

### 로컬 (Node.js 24+ / 개발용)

`DATABASE_URL`이 필요하며(S2부터 필수), postgres가 호스트에 노출되지 않으므로
**compose 스택 기동을 권장**한다. 호스트에서 직접 실행하려면 도달 가능한
PostgreSQL을 별도로 준비해야 한다:

```powershell
npm ci
npm run build
$env:DATABASE_URL="postgres://rs_api:<비밀번호>@<호스트>:5432/rs_api"
node apps/api/dist/server.js   # 시작 시 migration 자동 실행
```

## 테스트

```powershell
npm run typecheck     # tsc --noEmit (워크스페이스 전체)
npm run build         # contracts → core → api
npm test              # 단위 테스트 (apps/api/tests/unit)
npm run smoke         # 실행 중인 서버 대상 smoke test (27 checks)
# 대상 변경:
$env:MCP_BASE_URL="http://127.0.0.1:8787/mcp"; npm run smoke
```

통합 시험(PostgreSQL 스키마/제약 — 컨테이너 안에서 실행, compose 스택 기동 필요):

```powershell
docker compose -p rs-dots-poc run --rm -v "${PWD}:/work" -w /work api node --test tests/integration/
# 별도 rs_api_test DB를 자동 생성/사용하며 운영 DB(rs_api)를 건드리지 않는다.
```

### MCP Inspector

```powershell
# 웹 UI (브라우저)
npx -y @modelcontextprotocol/inspector
# → Transport: Streamable HTTP, URL: http://127.0.0.1:8787/mcp (또는 터널 공개 URL)

# CLI (헤드리스 검증 — RS-D0에서 실제로 사용함)
npx -y @modelcontextprotocol/inspector --cli --transport http --server-url http://127.0.0.1:8787/mcp --method tools/list
npx -y @modelcontextprotocol/inspector --cli --transport http --server-url http://127.0.0.1:8787/mcp --method tools/call --tool-name rs_ping
npx -y @modelcontextprotocol/inspector --cli --transport http --server-url http://127.0.0.1:8787/mcp --method tools/call --tool-name rs_create_test_record --tool-arg label=inspector-test
npx -y @modelcontextprotocol/inspector --cli --transport http --server-url http://127.0.0.1:8787/mcp --method tools/call --tool-name rs_get_test_record --tool-arg record_id=<record_id>
```

### 보조 도구

```powershell
# 최근 MCP 호출 로그 — postgres가 호스트 미노출이라 컨테이너 안에서만 실행:
docker compose -p rs-dots-poc exec -T api node /app/tools/call-log.mjs
docker compose -p rs-dots-poc exec -T -e LIMIT=10 api node /app/tools/call-log.mjs

# 재시작 전후 영속성 확인 (HTTP 기반 — 호스트에서 실행 가능)
node tools/persist-check.mjs create            # record_id 출력
node tools/persist-check.mjs get <record_id>   # 조회
```

## 외부 연결 (사용자 작업, 별도 확인 필요)

1. Cloudflare Tunnel: [docs/D0-CLOUDFLARE-TUNNEL.md](docs/D0-CLOUDFLARE-TUNNEL.md)
2. ChatGPT Plugin 등록 및 봉봉 시험: [docs/D0-CHATGPT-PLUGIN-SETUP.md](docs/D0-CHATGPT-PLUGIN-SETUP.md)

목표 공개 주소: `https://mcp.sas-security.site/mcp`
**DNS 변경 및 외부 공개는 사용자 확인 후에만 진행한다** (PLAN.md 제한 사항).
기존 `demo.sas-security.site` 및 AWS 운영환경은 변경하지 않는다.

## 보안 원칙

- 비밀정보를 코드·로그·문서·Git에 남기지 않는다. `.env`는 Git 제외, `.env.example`에만 placeholder.
- D0는 인증 없는 공개 probe다. **비민감 고정 fixture만** 처리하며, 단기 노출 후 터널을 내린다.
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
| [docs/D0-CHATGPT-PLUGIN-SETUP.md](docs/D0-CHATGPT-PLUGIN-SETUP.md) | Plugin 등록·시험 절차 |
| [docs/TEST-REPORT-D0.md](docs/TEST-REPORT-D0.md) | RS-D0 연결 시험 보고서 — **PASS(경로 A)** |
| [docs/ADR-001-SCOPE.md](docs/ADR-001-SCOPE.md) · [ADR-002-AUTH](docs/ADR-002-AUTH.md) · [ADR-003-ENFORCEMENT](docs/ADR-003-ENFORCEMENT.md) | RS-D1 설계 결정 (제안 — 검토 대기) |
| [docs/RS-D1-Detailed-Plan-v1.0.md](docs/RS-D1-Detailed-Plan-v1.0.md) | RS-D1 세부 계획서 (제안 — 검토 대기) |