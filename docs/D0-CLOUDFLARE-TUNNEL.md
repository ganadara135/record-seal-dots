# RS-D0 Cloudflare Tunnel 연결 설정 예시

목표 공개 주소: **`https://mcp.sas-security.site/mcp`** (안정 도메인 경로)
즉시 시험 주소: **`https://<무작위>.trycloudflare.com/mcp`** (옵션 0, DNS 변경 없음)

> **주의 (PLAN.md 제한 사항)**
> - DNS 변경 및 외부 공개는 **사용자 확인 후** 진행한다. 이 문서의 어떤 경로도
>   사용자가 직접 실행·승인하기 전에는 기동하지 않는다.
> - 기존 `demo.sas-security.site` 레코드와 AWS/Lightsail 운영환경은 **변경하지 않는다.**
> - D0 서버는 인증이 없다. **비민감 고정 fixture만** 오가며, 시험이 끝나면 즉시 터널을 내린다.

전제 조건:

1. 로컬에 `rs-dots-api` 컨테이너가 running + healthy일 것 (RS-D1 S1까지 구 이름 `rs-dots-mcp`):
   ```powershell
   docker compose -p rs-dots-poc ps
   ```
2. 옵션 A/B를 쓸 경우에만 `.env`(Git 제외)에 터널 토큰 저장 — 토큰은 비밀이다.

---

## 0. 핵심: DNS 관리 주체 확인 (Gabia 케이스)

도메인 **등록(registrars)** 과 **DNS zone 호스팅**은 별개다.
`sas-security.site`를 Gabia에서 등록·관리하는 경우:

- **Cloudflare Tunnel의 public hostname은 Cloudflare가 호스팅하는 DNS zone
  (해당 계정의 zone) 안의 proxied CNAME이어야 라우팅된다.**
- 터널의 CNAME 대상(`<UUID>.cfargotunnel.com`)은 Cloudflare 내부 전용 주소
  (사설 ULA IPv6)를 가리키므로, **Gabia DNS에 CNAME만 추가하면 도달하지 못한다**
  (시간 초과 또는 1033/530 오류).
- 즉, "Gabia에 그대로 두고 CNAME 한 줄"로는 안정 도메인 터널이 동작하지 않는다.

### 경로 비교

| 경로 | DNS 변경 | 안정 URL | 난이도/위험 | 적합 |
|---|---|---|---|---|
| **옵션 0: Quick Tunnel** | 없음 | 아님 (재시작시 변경) | 가장 낮음 | **D0 즉시 연결 시험 (권장)** |
| 옵션 A: zone 전체를 Cloudflare로 이전 | nameserver 변경 + 레코드 전체 재작성 | 예 (`mcp.sas-security.site`) | 중대 — 기존 `demo` 레코드 유실 시 기존 데모 중단 | 안정 도메인 필요 시, 신중히 |
| ~~옵션 C: `mcp` 서브도메인만 위임~~ | — | — | **Enterprise 전용 — Free/Plus에서 불가** (2026-12-24 확인) | 사용 불가 |

---

## 옵션 0 (D0 즉시 시험 권장): Quick Tunnel — DNS 변경 없음

Cloudflare 계정/토큰/DNS 변경이 전혀 필요 없다. `cloudflared`가 아웃바운드 연결만으로
무작위 `https://<무작위>.trycloudflare.com` URL을 발급한다.

```powershell
# 기동 (사용자 확인 후 — 기동 자체가 외부 공개)
docker compose -p rs-dots-poc --profile quick up -d quicktunnel

# URL 확인 (logs에서 "Trycloudflare" 줄)
docker compose -p rs-dots-poc logs quicktunnel

# 외부 네트워크에서 확인
curl.exe https://<무작위>.trycloudflare.com/healthz
```

ChatGPT 플러그인 등록 URL: `https://<무작위>.trycloudflare.com/mcp`

**제한 (반드시 인지)**:

- URL은 재시작하면 바뀐다 → 플러그인 재등록 필요. D0 단기 연결 확인용으로만.
- Cloudflare가 프로덕션 용도로 부적절다고 표기 (rate limit/안정성 보장 없음).
- 인증 없음 — 비민감 fixture만, 시험 후 즉시 종료:
  ```powershell
  docker compose -p rs-dots-poc --profile quick stop quicktunnel
  ```

**Quick tunnel로 연결 가능성(PASS/FAIL)을 먼저 확인하고, 안정 도메인이 필요하면
그때 옵션 A/C를 결정하는 순서를 권장한다.** D0 판정에는 URL 형태와 무관하게
"실제 ChatGPT/봉봉이 MCP를 호출했는가"가 핵심이다.

---

## 옵션 A: 원격 관리형 터널 (토큰 방식) — zone이 Cloudflare 호스팅일 때만

> 전제: `sas-security.site`의 **DNS zone이 Cloudflare 계정에 활성** 상태여야 한다.
> 현재 Gabia 관리면 → 옵션 0을 먼저 쓰고, 안정 도메인은 §안정 도메인 결정 참고.

### 1) 터널 생성 (Cloudflare 대시보드)

1. [Zero Trust 대시보드](https://one.dash.cloudflare.com/) → **Networks → Tunnels → Create a tunnel**
2. 커넥터 유형: **Cloudflared**, 이름 예: `rs-d0`
3. 생성 후 표시되는 **토큰을 복사**한다 (비밀).

### 2) 토큰을 .env에 저장 (로컬)

```powershell
Copy-Item .env.example .env
# .env의 CLOUDFLARE_TUNNEL_TOKEN=<복사한 토큰>
```

`.env`는 `.gitignore`되어 있다. 토큰을 커밋·공유·스크린샷하지 않는다.

### 3) 터널 컨테이너 기동

```powershell
docker compose -p rs-dots-poc --profile tunnel up -d cloudflared
docker compose -p rs-dots-poc logs -f cloudflared
# "Registered tunnel connection" 확인
```

### 4) Public hostname 매핑 (대시보드)

터널 `rs-d0` → **Public hostname** 탭:

| 항목 | 값 |
|---|---|
| Subdomain | `mcp` |
| Domain | `sas-security.site` (Cloudflare 계정에 zone이 있어야 선택 가능) |
| Path | (비워 둠 — 전체 경로부터 매핑, `/mcp`·`/healthz` 모두 터널 경유) |
| Type | HTTP |
| URL | `http://api:8787` |

> **서비스명 변경 주의 (RS-D1 S1~, 2026-12-25)**: compose 서비스명이 `mcp` → `api`로
> 변경되었다. 대시보드에 이미 `http://mcp:8787`로 설정된 public hostname이 있다면
> **`http://api:8787`로 갱신**한 뒤 터널을 기동한다 (구 설정은 502/도달 불가).

zone이 Cloudflare에 있으면 대시보드가 CNAME을 자동 생성한다.
(zone 이전이 필요한 경우의 일반 안내는 아래 §안정 도메인 결정 참고 —
`sas-security.site`는 2026-12-25 Cloudflare 이전 완료.)

### 5) 외부 도달성 확인

외부 네트워크(스마트폰 테더링 등)에서:

```powershell
curl.exe https://mcp.sas-security.site/healthz
```

---

## 옵션 B: 로컬 관리형 터널 (config.yml 방식) — 참고

zone 요건은 옵션 A와 동일하다. D0에는 옵션 A(토큰)가 더 간단하므로 권장하지 않는다.

```yaml
# cloudflared/config.yml (예시)
tunnel: rs-d0
credentials-file: /etc/cloudflared/rs-d0.json
ingress:
  - hostname: mcp.sas-security.site
    service: http://api:8787
  - service: http_status:404
```

```powershell
cloudflared tunnel login
cloudflared tunnel create rs-d0        # rs-d0.json — 비밀, Git 제외
cloudflared tunnel route dns rs-d0 mcp.sas-security.site   # DNS 변경 — 사용자 확인 후
```

---

## 안정 도메인(mcp.sas-security.site)을 원한다면 — 사용자 결정 사항

DNS 변경이 수반되므로 PLAN.md 제한에 따라 **사용자 확인 후** 진행.

### 옵션 A_full: zone 전체를 Cloudflare로 이전 (sas-security.site 안정 URL의 유일 경로)

1. **현재 Gabia(또는 현 DNS 호스팅)의 레코드 전체를 내보내기/스크린샷**
   (특히 `demo.sas-security.site` → 기존 AWS 대상 레코드, MX/TXT 등 전부).
2. Cloudflare에 zone 추가 → Cloudflare가 nameserver 2개 제시.
3. Gabia 관리 화면에서 nameserver를 Cloudflare 것으로 변경 (전파 수 시간 가능).
4. Cloudflare DNS에 **기존 레코드를 동일하게 재작성** — 기존 데모 유지를 위해
   `demo` 레코드는 **DNS only(회색 구름)** 로 복사. 프록시(주황)로 바꾸면 기존 데모
   동작이 달라질 수 있음.
5. 데모 정상 동작 확인 후 터널 public hostname 추가.

> 위험: 3~4단계 실수 시 기존 `demo.sas-security.site` 중단. PLAN.md의
> "기존 데모 변경 금지"와 충돌할 수 있으므로 **전체 레코드 목록 확인 후** 실행.

### 옵션 C (서브도메인만 위임): Enterprise 전용 — 사용 불가

- 2026-12-24 공식 문서·API 실측 확인: 서브도메인(`mcp.sas-security.site`)을
  **별도 zone으로 추가하는 것은 Enterprise 계정 전용**이다.
- Enterprise 이외 플랜에서 시도하면 오류 **1116** 발생:
  "Please ensure you are providing the root domain and not any subdomains"
- 공식 근거: <https://developers.cloudflare.com/dns/zone-setups/subdomain-setup/setup/>
  ("Subdomain setup is only available for Enterprise accounts")
- 따라서 "Gabia에 `mcp` NS 위임 레코드 추가" 경로는 Free/Plus에서 성립하지 않는다.

### 기타 안정 URL 대안 (sas-security.site를 건드리고 싶지 않은 경우)

- **별도 도메인**(기존 보유 또는 신규 구매)을 Cloudflare에 **전체**로 추가하고
  그 도메인의 서브도메인(예: `mcp.<다른도메인>`) 사용 — A_full과 동일 메커니즘,
  기존 도메인 무영향.
- ngrok free static domain, Tailscale Funnel 등 타 벤더 — DNS 변경 불필요하나
  벤더 종속·플랜 확인 필요.

---

## 시험 종료 후 정리 (권장)

```powershell
# quick tunnel (옵션 0)
docker compose -p rs-dots-poc --profile quick stop quicktunnel
# 토큰 터널 (옵션 A)
docker compose -p rs-dots-poc --profile tunnel stop cloudflared
```

- ChatGPT 플러그인 연결도 삭제 (docs/D0-CHATGPT-PLUGIN-SETUP.md §정리).
- 테스트 기록은 비민감 fixture이므로 볼륨 유지 가능. 볼륨 삭제 여부는 사용자 결정.

## 보안 점검표 (외부 공개 전)

- [ ] 사용 경로 확인: quick(무작위 URL) / tunnel(안정 도메인) — 혼용 금지
- [ ] `mcp` 서비스 포트가 `127.0.0.1`에만 바인딩 (`docker compose -p rs-dots-poc ps`)
- [ ] 서버가 노출하는 것은 `/`, `/healthz`, `/mcp`뿐
- [ ] rate limit 활성 (기본 300req/min)
- [ ] label 입력 제한 확인 (URL/이메일/제어문자 거부)
- [ ] 터널 토큰이 `.env`에만 있고 Git 이력에 없는가
- [ ] 기존 `demo.sas-security.site` 레코드 무변경 확인 (옵션 A_full은 이전 전 목록 대조)
- [ ] 시험 종료 후 터널 중단 계획 확인