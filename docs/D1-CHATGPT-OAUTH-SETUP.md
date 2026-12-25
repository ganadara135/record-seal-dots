# RS-D1 ChatGPT Plugin 등록·시험 절차 (OAuth — S5)

> **상태 (2026-12-26)**: 이 절차로 **실측 성공** — RS-T01/T02-GPT·DOTS PASS
> (docs/TEST-REPORT-D1.md). 재시험 시 아래 "실측으로 확인된 설정" 절과
> 0-5의 확정 내용을 참고할 것.

목표: 터널 경유로 **인증된(OAuth) MCP 서버**에 일반 ChatGPT와 봉봉(dots)이
read → write → read를 수행하고, 서버가 발급한 record_id로 대조한다
(RS-D1 완료 조건 — 계획서 §1, PLAN.md §10.1 변형).

> **주의**
> - `/mcp`는 S3부터 **OAuth 필수**다. D0식 no-auth 등록은 더 이상 동작하지 않는다.
> - 터널 기동 = 외부 공개. **비민감 고정 fixture만** 사용하고 시험 후 즉시 내린다.
> - 이 절차 수행 전 OpenCode 작업분(S5 구성 전환)은 완료·검증된 상태다
>   (로컬 게이트: 통합 18/18, smoke 인증 30/30 — PROGRESS.md 속기 12).

---

## 0. 사전 확인

### 0-1. 로컬 스택

```powershell
docker compose -p rs-dots-poc ps
# api / keycloak / postgres 모두 healthy, one-shot 2종 Exited(0)
```

### 0-2. 터널 대시보드 설정 (사용자 — DNS 포함 확인됨)

터널 `rs-d0` → **Public hostname** 2개:

| Subdomain | Domain | Path | Type | URL |
|---|---|---|---|---|
| `mcp` | `sas-security.site` | (비워 둠) | HTTP | `http://api:8787` ← **서비스명 변경(mcp→api) 반영 필수** |
| `auth` | `sas-security.site` | (비워 둠) | HTTP | `http://keycloak:8080` ← **신규 추가** |

`auth` 추가 시 Cloudflare가 CNAME을 자동 생성한다(DNS 변경 — 승인된 항목).
기존 `demo` 레코드는 건드리지 않는다.

```powershell
docker compose -p rs-dots-poc --profile tunnel up -d cloudflared
docker compose -p rs-dots-poc logs -f cloudflared   # "Registered tunnel connection" 확인
```

### 0-3. 외부 도달성 확인 (외부 네트워크 권장)

```powershell
curl.exe https://mcp.sas-security.site/healthz
# → {"status":"ok","service":"record-seal-dots",...}

curl.exe https://auth.sas-security.site/realms/rs-d0/.well-known/openid-configuration
# → "issuer": "https://auth.sas-security.site/realms/rs-d0" 확인 — **M-1 실측 항목**
#   issuer가 http://로 나오면 cloudflared의 X-Forwarded-Proto 전달 문제 → 기록 후 보고
```

### 0-4. Keycloak 사용자 생성 (커넥터 로그인용)

ChatGPT 커넥터의 OAuth 로그인(authorization code + PKCE)에 사용할
`rs-d0` realm 전용 계정을 만든다. **마스터 realm 관리자가 아니라 rs-d0 realm 사용자**다.

1. 브라우저에서 `https://auth.sas-security.site/admin` 접속
2. 로그인: `.env`의 `KC_BOOTSTRAP_ADMIN_USERNAME`(admin) / `KC_BOOTSTRAP_ADMIN_PASSWORD`
3. 좌상단 realm 드롭다운 → **Record Seal D0 (RS-D1)** 선택
4. **Users → Create new user**: username 예 `rs-owner-demo` → Create
5. **Credentials** 탭 → Set password → 임시 비밀번호 입력, **Temporary ON**(첫 로그인 변경 권장)
6. 비밀번호는 이 문서/채팅에 기록하지 않는다 (본인이 보관)

### 0-5. rs-agent redirect URI — **실측 완료 (2026-12-25)**

결론: ChatGPT는 **동적 클라이언트 등록(RFC 7591, DCR)을 브라우저 측에서
수행**한다. `rs-agent` 수동 등록 경로는 사용되지 않는다.

- callback URL: stable `https://chatgpt.com/connector_platform_oauth_redirect`
  (RFC 9207 경로 — DCR 시 제시 redirect와 실제 authorize callback이 다름)
- CIMD(Client ID Metadata Documents)는 Keycloak 26.5 미지원 → **DCR-only 경로**
- Keycloak 익명 DCR 호환 설정(필수):
  - Anonymous client registration **ON**, Trusted Hosts = `chatgpt.com`,
    sender-match check **OFF**(DCR이 브라우저에서 출발하므로), Client URIs
    Must Match **ON**, Consent Required **ON**
  - Client registration policies → Allowed Client Scopes에 **`openid` 추가**
    (ChatGPT DCR 요청 scope에 `openid` 포함 — 미허용 시 403)
  - realm default client scopes에 `rs.tools.read/write/owner` 지정
    (DCR 클라이언트에 자동 배정 — 미지정 시 authorize "Invalid scopes" 거부)
- ChatGPT 측 "This app does not provide a browser setup URL" 에러는
  Allowed Client Scopes 403의 외피였다 — 플러그인 **완전 삭제 후 재추가**로
  새 클라이언트가 등록된다.

---

## 1. ChatGPT에 커스텀 MCP 서버 등록 (OAuth)

1. ChatGPT → **Settings** → **Apps and Connectors**(또는 Plugins) → **Advanced
   settings** → **Add custom MCP server**
2. 입력:
   - Name: `Record Seal D1 (test)`
   - URL: `https://mcp.sas-security.site/mcp`
3. 인증: **OAuth** 선택지 확인 → 진행. (no-auth 선택지가 있으면 누르지 말 것 —
   서버가 401을 반환하므로 불가. 인증 필수로 강제되면 그 자체가 D1 설계 검증.)
4. 로그인: 0-4에서 만든 rs-d0 realm 계정(`rs-owner-demo`)으로 로그인
5. 권한·위험 안내 확인 후 승인
6. 도구 3종(`rs_ping`, `rs_create_test_record`, `rs_get_test_record`) 노출 확인

---

## 2. 일반 ChatGPT 시험 (T-1 → T-2 → T-3)

> **T-1**: Record Seal D1 플러그인으로 rs_ping을 호출해서 서버 상태와 서버 시각을 알려줘.
> **T-2**: rs_create_test_record로 테스트 기록을 하나 만들고 record_id를 알려줘. 라벨은 "GPT-D1-T02-test"로 해줘.
> **T-3**: 방금 받은 record_id를 rs_get_test_record로 조회해서 label과 created_at을 알려줘.

기대: T-2에서 서버 발급 UUID 수신, T-3에서 동일 record 조회.

서버 대조:
```powershell
docker compose -p rs-dots-poc logs --tail 100
docker compose -p rs-dots-poc exec -T api node /app/tools/call-log.mjs
```

---

## 3. 봉봉(dots) 시험

봉봉 대화에서 T-1~T-3 동일 반복(플러그인명은 실제 등록명으로).
T-2 라벨 예: `"Dots-D1-T02-test"`.

- 플러그인이 안 보이면: 재시작/재로그인 후 재시도 → 그래도 없으면 **계정/플랫폼
  제한으로 기록**(일반 ChatGPT 성공만으로 dots 성공 판정 금지 — PLAN.md §2.2).
- 승인 요청 UI가 나오면 그대로 진행하며 그 동작을 기록한다.

---

## 4. 서버 로그 대조 체크리스트

- [ ] 호출 IP가 OpenAI egress 대역으로 기록되는가 (D0과 동일 패턴 기대)
- [ ] T-2 record_id와 T-3 조회 record_id가 일치하는가
- [ ] `mcp_call_log`에 tools/call 기록이 있는가 (session 8자리 축약, 토큰 원문 없음)
- [ ] Keycloak 측: admin console → Events에서 로그인/토큰 발급 이벤트 확인(선택)

---

## 5. 기록

각 시험마다 PLAN.md §11.3 양식으로 `docs/TEST-REPORT-D1.md`에 기록:
- surface(dots/일반 ChatGPT), 판정(PASS/FAIL/READ_ONLY/BLOCKED/NOT_TESTED)
- record_id, 시각, 서버 대조 결과, 사용자 승인 동작, 실패 시 재현 절차
- **M-1 실측 결과**(0-3 issuer 확인), **redirect_uri 실측 형식**(0-5), **DCR 지원 여부**
  → 이 3건은 ADR-002 "미해결" 절 보강 재료

---

## 6. 시험 종료 후 정리

1. ChatGPT에서 `Record Seal D1 (test)` 플러그인 삭제/연결 해제
2. 터널 중단:
   ```powershell
   docker compose -p rs-dots-poc --profile tunnel stop cloudflared
   ```
3. Keycloak rs-d0 realm의 시험 사용자 비밀번호 재설정 또는 사용자 비활성(선택)
4. 결과를 TEST-REPORT-D1.md + PROGRESS.md에 기록 (인증 값 포함 금지)

---

## 판정 기준 (RS-D1 완료 조건 매핑)

| 결과 | 판정 | 후속 |
|---|---|---|
| 봉봉 write+read 성공, 서버 대조 일치 | RS-D1 완료 | RS-D2 진행 |
| 일반 ChatGPT만 성공 | 경로 C 성공, dots 미확인 | 봉봉 재시도 후 B 경로 검토 |
| OAuth 등록 차단(DCR 강제 등) | BLOCKED (인프라) | B 경로(Agent Web Portal) 우선 |
| 읽기만 가능 | READ_ONLY | 쓰기 권한/승인 문제 기록 |