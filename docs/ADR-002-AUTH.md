# ADR-002: 인증 — OAuth/OIDC 제공자와 역할 분리

- 상태: **승인** (2026-12-25 — Keycloak 선택 포함 사용자 전체 승인. 미해결 항목은
  2026-12-26 D1 실측으로 보강 완료 — §"실측 결과 보강")
- 작성: OpenCode
- 관련: PLAN.md §2.1, §2.3, §4.1, §5.1, §6.2, §8

## 배경

- PLAN.md §8: "PoC용 표준 OAuth/OIDC 제공자(예: 별도 Keycloak dev realm
  또는 호환 제공자). 직접 OAuth 구현 지양. Owner와 Agent
  client/audience/scopes 분리."
- PLAN.md §8: 공개 URL에서 issuer/redirect URI가 일치하는지 검사 필요.
- ChatGPT 커스텀 MCP는 인증 설정을 지원한다(사용자 계정에서 메뉴 확인
  완료). D0의 no-auth는 연결 가능성 검증 전용이며 본체에서는 인증 필수.
- PLAN.md §4.1: OAuth 세션/자격증명만으로 봉봉 신원을 증명할 수 없으므로,
  서버 로그에는 연결 principal만 식별하고 "봉봉"이라는 이름을 신뢰된
  신원으로 저장하지 않는다.

## 결정

### 1. 제공자: Keycloak (Docker, 로컬 dev realm `rs-d0`)

- compose 스택 안의 서비스로 추가(rs-dots-poc 프로젝트, 로컬 볼륨).
- 선정 이유: 외부 의존 0, 비밀정보 최소화(로컬 secret), PLAN.md 제안과
  일치, OAuth 2.1 authorization code + PKCE 지원, MCP 커넥터가 요구하는
  표준 프로토콜.
- 대안 거부 사유:
  - Auth0 등 호스팅 IdP: 외부 의존·네트워크 노출·플랜 제한. 로컬 실증에
    과하고 "비밀정보 저장/외부 서비스 설치 승인" 원칙과 마찰.
  - 직접 JWT 구현: PLAN.md "직접 OAuth 구현 지양" 위반, 보안 부채.

### 2. 클라이언트/역할 분리 (PLAN.md §5.1 principals, agent_connections 매핑)

| 클라이언트 | 용도 | grant | scope | 비고 |
|---|---|---|---|---|
| `rs-agent` | ChatGPT MCP 커넥터 | authorization code + PKCE | `rs.tools.read`, `rs.tools.write` | audience: api. write 스코프의 실제 도구(rs_request_action)는 D2 |
| `rs-owner` | Owner Portal 로그인 (D4) | authorization code | `rs.owner` | Agent 토큰은 Owner API 거부(PLAN.md §6.2) |

- OAuth subject → server-side mapping으로 principal 식별(봉봉 신원 비신뢰 —
  PLAN.md §4.1). agent_connections.row에 연결 이력 기록.
- audience 분리는 resource indicator(`rs-api`, `rs-owner-api`)로 검증.

### 3. 공개 경로와 issuer 일치

- 터널 public hostname 2개 운영:
  - `mcp.sas-security.site` → MCP/API (기존)
  - `auth.sas-security.site` → Keycloak (**권장**) — issuer URI가 명확하고
    경로 프록시 설정보다 단순하다.
- 대안: 동일 호스트 하위 경로(`mcp.sas-security.site/realms/rs-d0/...`) —
  Keycloak hostname 옵션과 ingress 경로 규칙이 필요해 복잡. 비권장.
- redirect/callback URI: ChatGPT 등록 시 제시되는 callback URL을 Keycloak
  client에 등록. 실제 callback 형식은 D1에서 실측 확인 후 이 ADR에 보강
  (PLAN.md §2.1 미확정 항목).

### 4. MCP 인증 방식

- Streamable HTTP + OAuth 2.1 (MCP authorization spec). 공식 SDK의 OAuth
  protection 사용(직접 구현 지양).
- 미인증 요청 → 401 + `WWW-Authenticate` → 커넥터가 flow 수행.
- D1 전환 시 ChatGPT 플러그인 재등록 + 봉봉 연결 재시험(RS-T01/T02)이
  D1 완료 조건에 포함된다.

### 5. 비밀정보 관리

- Keycloak master/realm 자격증명은 `.env`/secret 파일에만(기존 D0 규칙
  동일: Git·로그·프롬프트 금지).
- Keycloak admin API는 터널로 노출하지 않는다(로컬/내부 전용).
- dev realm은 개발용 — 실증 종료 후 폐기 절차를 PLAN.md §12 정리에 포함.

## 결과

- compose에 keycloak 서비스 + 볼륨 추가(메모리 약 0.5~1GB).
- 터널 public hostname 2개(mcp, auth) — 노출면적이 넓어지므로 "노출 시간
  최소화" 원칙을 더 엄격히 적용(시험 시간대만 기동).
- ChatGPT 플러그인 재등록 필요. 등록 절차 문서(docs/D0-CHATGPT-PLUGIN-SETUP.md)를
  D1에서 OAuth 버전으로 갱신.

## 미해결 (D1 착수 후 실측 확인)

1. ChatGPT 커스텀 MCP의 OAuth 세부: 동적 client registration(RFC 7591)
   지원 여부, callback URL 형식, 도구별 승인 UX. PLAN.md §2.1이 미확정으로
   표시한 항목 — 실제 계정에서 확인 후 이 ADR을 보강한다.
2. `auth.sas-security.site`의 DNS/터널 구성 실측(CNAME 추가 — 사용자 확인
   대상, 기존 레코드 무관).
3. Keycloak 리소스 사용량 실측 및 compose 헬스체크 설정.

## 실측 결과 보강 (2026-12-25~26, S5 — RS-T01/T02-GPT·DOTS PASS)

위 미해결 3건 모두 실측으로 확인됨 (증거: docs/TEST-REPORT-D1.md,
PROGRESS.md 속기 13~16):

1. **DCR 지원 = 예, CIMD = 아니오** → DCR-only 경로 확정.
   - ChatGPT는 **브라우저 측에서 DCR**을 수행한다(CLIENT_REGISTER 이벤트의
     ipAddress = 사용자 home IP). Keycloak Trusted Hosts는 `chatgpt.com`,
     sender-match check **off**가 정답.
   - callback은 stable 경로 `https://chatgpt.com/connector_platform_oauth_redirect`
     (RFC 9207) 사용 — DCR 시 제시 redirect와 실제 authorize callback이 다름.
   - 도구 승인 UX: write 도구(rs_create_test_record) 호출 시 ChatGPT가
     사용자 승인 확인 요청(readOnlyHint=false 반영 확인).
   - Keycloak 호환 설정(필수): 익명 DCR 허용 + Trusted Hosts +
     Allowed Client Scopes 정책이 `openid`를 허용해야 함(미포함 시 403 —
     ChatGPT DCR 요청에 `openid` 포함). DCR 클라이언트에는 realm default
     client scopes로 `rs.tools.*`/`rs.owner`가 자동 배정되어야 authorize 통과.
2. **auth.sas-security.site 터널 구성 = 동작 확인** — hostname
   `auth.sas-security.site → http://keycloak:8080`, issuer는 공개 URI
   `https://auth.sas-security.site/realms/rs-d0`(iss 검증) + JWKS는 내부
   URI(split-horizon). 시험 종료 후 터널 중단 확인(HTTP 530).
3. **Keycloak 리소스 = 설계 추정치 범위 내** — compose 헬스체크
   (service_healthy)로 api 기동 순서 제어, 5시간+ 안정 가동 확인.
   memory 제한 미설정이나 호스트 여유 범위에서 정상.