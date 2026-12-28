# PLAN-DIRECT-EXPOSURE-v1.0 — Cloudflare Tunnel 대신 직접 공개(direct exposure) 전환 계획서

- 작성: 2026-12-28 · 상태: **사용자 지시 기반 초안 (P0 승인 = 본 문서 확정 지시)**
- 상위 결정: ADR-004(Oracle 이전)의 "Cloudflare Tunnel 재사용" 결정을 **본 계획서가 대체**한다
  (사용자 지시 2026-12-28: "터널방식 말고 직접으로 가자. 먼저 계획서를 만들고 진행").
- 대상 환경: Oracle VM `record-seal-dots` (브릿지 E4.Flex, 129.203.129.54) — ADR-004 "실행 편차" 참조.

## 1. 목표와 범위

- 목표: 소비자에게 `https://mcp.sas-security.site/portal`, `https://mcp.sas-security.site/mcp`,
  `https://auth.sas-security.site` 를 **Cloudflare 터널 없이 VM 직접 서비스**로 공개한다.
- 범위: 인그레스(리버스 프록시+TLS), 방화벽(인바운드), DNS 레코드, reserved IP, compose 인그레스 서비스 추가.
- 범위 외: WAF/CDN(Cloudflare proxy OFF 전제), 모니터링/알림, HA(VM 2대), 애플리케이션 코드 변경
  (compose URL 설정은 이미 공개 URL 기준 — 코드 수정 0건 목표).

## 2. 현재 vs 목표 아키텍처

현재(터널 설계, 미기동 상태):

```
소비자 → CF Edge → ❌터널 커넥터 0 (530)   [VM 인바운드 0, api는 127.0.0.1만]
```

목표(직접 공개):

```
소비자 ─HTTPS 443─→ VM Caddy 컨테이너 (rs-dots-proxy)
                     ├─ mcp.sas-security.site → reverse_proxy api:8787
                     └─ auth.sas-security.site → reverse_proxy keycloak:8080
        ─HTTP 80───→ ACME http-01 챌린지 + HTTPS 리다이렉트 (인증서 자동 발급/갱신)
 VM 인바운드: 22(SSH) + 80 + 443 (그 외 미개방)
api(127.0.0.1:8787)·keycloak(미노출)·postgres·witness는 그대로 내부 전용 유지
```

핵심: **Caddy 컨테이너가 유일한 인그레스** — 앱 포트는 호스트에 노출하지 않는다.
Caddy는 X-Forwarded-Proto/Host를 자동 설정 → Keycloak `KC_PROXY_HEADERS=xforwarded` +
`KC_HOSTNAME=auth.sas-security.site` 조합으로 공개 issuer가
`https://auth.sas-security.site/realms/rs-d0` 로 발급된다 (compose.yaml S5 주석의 설계와 동일 메커니즘).

## 3. 설계 결정

| # | 결정 | 근거/대안 |
|---|---|---|
| D1 | 인그레스 = **Caddy 컨테이너** (compose `proxy` 서비스) | 자동 ACME·자동 X-Forwarded-*·리다이렉트 기본값. 호스트 설치 대안: keycloak 호스트 포트 추가 필요 → 기각 |
| D2 | DNS = **Cloudflare DNS-only(A 레코드, 회색 구름)** | "직접"의 요지 = CF 데이터 경로 제외. 대안(하이브리드): A+주황 구름 = CF proxy만 사용(터널 아님) — IP 은폐/WAF 유지, CF 의존 남음. 기본은 DNS-only, 하이브리드는 §8 참조 |
| D3 | 인증서 = **ACME http-01** (포트 80 개방) | DNS-01 대안: CF API 토큰 필요(비밀정보 추가) → 기각. 포트 80은 리다이렉트 전용으로 노출 |
| D4 | 공인 IP = **ephemeral 유지 후 reserved IP 전환(강화 단계)** | 브릿지 VM 수명 내에는 ephemeral로 충분. terminate→A1 전환 시 DNS A 갱신 필요 → reserved 전환으로 내성 확보 |
| D5 | 터널 자산 = **보존(미기동)** | cloudflared 서비스 정의·터널 rs-d0·hostname 매핑 유지 → 롤백 경로. 정리 여부는 전환 검증 후 사용자 결정 |
| D6 | 앱 compose URL 설정 = **변경 0** | `RS_PUBLIC_BASE_URL`, `KEYCLOAK_ISSUER`, `KC_HOSTNAME`, `TRUST_PROXY` 모두 이미 공개 URL/프록시 신뢰 기준 (compose.yaml 119~149행) |
| D7 | 단일 환경 원칙 유지 | 로컬 터널 off 지속. 로컬 스택은 개발 루프백 전용 |

## 4. 실행 단계 (Phase)

| Phase | 작업 | 담당 | 비고 |
|---|---|---|---|
| P0 | 본 계획서 확정 | 사용자 지시(완료) | 커밋 = 계획서 |
| P1 | 콘솔: Security list에 **80/443 ingress** 추가 (0.0.0.0/0) | browse(사용자 Chrome) 또는 사용자 | 22 유지. 아직 리스너 없음 → 안전 |
| P2 | compose `proxy`(Caddy) 서비스 + `deploy/caddy/Caddyfile` 추가 → 커밋/push → VM `git pull` → 이미지 pull | me (SSH+git) | 컨테이너는 **기동하지 않음** (DNS 선행 필요) |
| P3 | DNS: `mcp`·`auth` CNAME→**A 레코드 129.203.129.54 (DNS-only)** | browse(CF) 또는 사용자 | 터널 CNAME은 삭제(롤백용 값은 문서에 기록) |
| P4 | VM: `docker compose up -d proxy` → ACME 발급 확인 → 전체 스택 재기동 불필요(api/keycloak는 이미 가동) | me | Caddy 기동 순간 443 리스닝 시작 |
| P5 | 공개 검증: §7 체크리스트 | me |issuer https 일치 포함 |
| P6 |reserved IP 전환(강화) + VM 재시작 내성 확인 | browse 또는 사용자 | 실패 시 §8 폴백 |
| P7 | 터널 자산 정리 결정 + TEST-REPORT/PROGRESS 기록 | 사용자+me |rs-d0 삭제 여부 |

순서 요점: **P3(DNS)가 P4(Caddy 기동) 선행** — ACME http-01은 도메인이 이 VM을 가리킨 후에만 발급 성공.
DNS 전환~인증서 발급 사이 수 분간 https는 실패하나, 터널이 이미 죽은 상태라 회귀 0.

## 5. 변경 목록 (요약)

1. `compose.yaml`: `proxy` 서비스(caddy:2-alpine, ports 80/443+udp, Caddyfile 마운트, cert 볼륨) + 볼륨 2개 추가
2. `deploy/caddy/Caddyfile`: 두 사이트 reverse_proxy (신규 파일)
3. Oracle Security list: 80/443 ingress 규칙 (콘솔)
4. Cloudflare DNS: mcp/auth = A(129.203.129.54, DNS-only) (콘솔)
5. (P6) reserved public IP 전환 (콘솔)
6. 코드/`.env`/터널 토큰: **변경 0**

## 6. 리스크와 롤백

| 리스크 | 대응 |
|---|---|
| ACME 발급 실패(레이트리밋/도달 불가) | Caddy 재시도로 자동 재시도; 지속 실패 시 DNS-01(CF 토큰 — 사용자 비밀 결정) 폴백 |
| DNS 전파 지연 | TTL 낮게(300s) 설정 후 전환; 구버전 캐시 잔존은 수 분 |
| 브릿지 VM terminate로 IP 유실 | P6 reserved 전환으로 내성; 전환 전 유실 시 DNS A 갱신(문서화) |
| Keycloak issuer 불일치(클라이언트 검증 실패) | Caddy XFP로 issuer=https 공개 URL — api `KEYCLOAK_ISSUER`와 문자열 일치 검증(P5) |
| 롤백 필요 시 | DNS CNAME을 터널 값으로 복원 + `--profile tunnel up -d cloudflared` (자산 보존 D5) |

## 7. 검증 체크리스트 (P5)

1. `curl -sI https://mcp.sas-security.site/healthz` → 200
2. `curl -sI https://mcp.sas-security.site/portal` → 200 (정적 포털)
3. `curl -s https://auth.sas-security.site/realms/rs-d0/.well-known/openid-configuration` → issuer == `https://auth.sas-security.site/realms/rs-d0`
4. MCP initialize POST → 200/406 OAuth challenges 정상 (스모크 스크립트 재사용 가능)
5. 포털 로그인 리다이렉트 체인(브라우저) — 사용자 실측
6. 외부 스캔 관점: 22/80/443 외 closed (VM security list 기준)
7. `http://` 접근 → 308 HTTPS 리다이렉트 확인
8. 인증서 만료 자동 갱신: Caddy 로그에 renewal 스케줄 확인

## 8. 하이브리드 옵션 (참고, 기본 아님)

DNS A 레코드 + **Cloudflare proxy(주황 구름) ON**: 터널 없이 CF Edge가 IP 은폐+WAF 제공,
VM은 443만 개방(80 불요 — CF가 TLS 종단 후 origin은 http 가능… 단 ACME는 CF 경유 필요 등 추가 복잡).
"직접"의 단순함을 원하면 DNS-only가 기본. 선택 시 본 문서 P3/P4 수정 필요.

## 9. 승인 기록

- 2026-12-28: 사용자 — "터널방식 말고 정성(직접)으로 가자. 먼저 계획서를 만들고 진행" → P0 확정.
- DNS 변경·외부 공개는 본 계획서 범위 내이며 동일 지시로 승인됨 (P3).
