# RS-D0 Cloudflare Tunnel 연결 설정 예시

목표 공개 주소: **`https://mcp.sas-security.site/mcp`**

> **주의 (PLAN.md 제한 사항)**
> - DNS 변경 및 외부 공개는 **사용자 확인 후** 진행한다. 아래 절차 중 DNS 레코드 생성/변경이
>   필요한 단계는 대시보드가 자동 생성하더라도 사용자가 직접 승인·실행한다.
> - 기존 `demo.sas-security.site` 레코드와 AWS/Lightsail 운영환경은 **변경하지 않는다.**
>   `mcp.sas-security.site`는 신규 호스트명이다.
> - D0 서버는 인증이 없다. **비민감 고정 fixture만** 오가며, 시험이 끝나면 즉시 터널을 내린다.

전제 조건:

1. Cloudflare 계정에 `sas-security.site` zone이 Cloudflare DNS로 처리되고 있을 것 (사용자 확인 필요).
2. 로컬에 `rs-dots-mcp` 컨테이너가 running + healthy일 것:
   ```powershell
   docker compose -p rs-dots-poc ps
   ```
3. `.env` 파일 (Git 제외)에 터널 토큰을 저장할 것 — 토큰은 비밀이다.

---

## 옵션 A (권장): 원격 관리형 터널 (토큰 방식)

대시보드에서 터널을 만들고, 로컬에서는 토큰만 넣어 실행한다. 설정이 단순하고
public hostname 매핑을 UI에서 관리할 수 있다.

### 1) 터널 생성 (Cloudflare 대시보드)

1. [Zero Trust 대시보드](https://one.dash.cloudflare.com/) → **Networks → Tunnels → Create a tunnel**
2. 커넥터 유형: **Cloudflared**
3. 이름 예: `rs-d0`
4. 생성 후 표시되는 **토큰을 복사**한다 (이 값은 비밀).

### 2) 토큰을 .env에 저장 (로컬)

```powershell
Copy-Item .env.example .env
# .env 열어서 다음 줄의 값을 복사한 토큰으로 교체:
#   CLOUDFLARE_TUNNEL_TOKEN=<복사한 토큰>
```

`.env`는 `.gitignore`되어 있다. 토큰을 커밋·공유·스크린샷하지 않는다.

### 3) 터널 컨테이너 기동

```powershell
docker compose -p rs-dots-poc --profile tunnel up -d cloudflared
docker compose -p rs-dots-poc logs -f cloudflared
# "Registered tunnel connection" 확인
```

`cloudflared`는 compose 네트워크에서 `mcp:8787`로 접근하므로 별도 포트 노출이 필요 없다.

### 4) Public hostname 매핑 (대시보드)

터널 `rs-d0` → **Public hostname** 탭:

| 항목 | 값 |
|---|---|
| Subdomain | `mcp` |
| Domain | `sas-security.site` |
| Path | (비워 있음 — 전체 경로부터 매핑, `/mcp`·`/healthz` 모두 터널 경유) |
| Type | HTTP |
| URL | `http://mcp:8787` |

저장하면 Cloudflare가 `mcp.sas-security.site` CNAME 레코드를 **자동 생성**한다.
이것이 DNS 변경에 해당하므로, 계정에 zone이 없거나 수동 관리를 선호하면 사용자가 직접
레코드를 확인·추가한다. 기존 `demo` 레코드는 건드리지 않는다.

### 5) 외부 도달성 확인

로컬이 아닌 외부 네트워크(스마트폰 테더링 등)에서:

```powershell
curl.exe https://mcp.sas-security.site/healthz
# {"status":"ok","service":"record-seal-dots",...}
```

MCP 엔드포인트 자체는 브라우저 GET보다 MCP 클라이언트(Inspector/ChatGPT)로 확인한다.

---

## 옵션 B (참고): 로컬 관리형 터널 (config.yml 방식)

토큰 대신 credentials 파일을 직접 관리하는 방식이다. 옵션 A가 더 간단하므로 D0에는 옵션 A를 권장한다.

```yaml
# cloudflared/config.yml (예시 —credentials-file 경로는 호스트에 맞게 조정)
tunnel: rs-d0
credentials-file: /etc/cloudflared/rs-d0.json
ingress:
  - hostname: mcp.sas-security.site
    service: http://mcp:8787
  - service: http_status:404
```

```powershell
# 1회성 초기화 (호스트에서)
cloudflared tunnel login
cloudflared tunnel create rs-d0        # rs-d0.json 생성 — 비밀, Git 제외
cloudflared tunnel route dns rs-d0 mcp.sas-security.site   # DNS 변경 — 사용자 확인 후
```

compose에 추가할 경우 (profile 예시):

```yaml
  cloudflared-local:
    image: cloudflare/cloudflared:latest
    profiles: ["tunnel-local"]
    command: ["tunnel", "--no-autoupdate", "--config", "/etc/cloudflared/config.yml", "run"]
    volumes:
      - ./cloudflared:/etc/cloudflared:ro
    depends_on:
      mcp:
        condition: service_healthy
```

---

## 시험 종료 후 정리 (권장)

```powershell
docker compose -p rs-dots-poc --profile tunnel stop cloudflared   # 외부 노출 종료
# 또는 대시보드에서 터널 삭제/Public hostname 제거
```

- 공개 URL을 ChatGPT 플러그인에 등록했다면 플러그인 연결도 삭제한다
  (docs/D0-CHATGPT-PLUGIN-SETUP.md §정리 참조).
- 테스트 기록은 비민감 fixture이므로 볼륨에 남아 있어도 되지만, 필요하면 사용자가
  볼륨(`rs-dots-poc_rs-dots-data`) 삭제를 직접 결정한다.

## 보안 점검표 (외부 공개 전)

- [ ] `mcp` 서비스 포트가 `127.0.0.1`에만 바인딩되어 있는가 (`docker compose -p rs-dots-poc ps`)
- [ ] `/healthz` 외 불필요 경로 미노출 (서버가 expon하는 것은 `/`, `/healthz`, `/mcp`뿐)
- [ ] rate limit 활성 (기본 300req/min)
- [ ] 라벨 입력 제한 확인 (URL/이메일/제어문자 거부)
- [ ] 터널 토큰이 `.env`에만 있고 Git 이력에 없는가 (`git status`, `git log -p` 확인)
- [ ] 기존 `demo.sas-security.site` 레코드 무변경 확인
- [ ] 시험 종료 후 터널 중단 계획 확인