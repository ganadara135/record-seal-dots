import { useCallback, useEffect, useState } from "react";
import { completeLogin, isCallbackPath, startLogin } from "./auth";
import { AgentApp } from "./agent/AgentApp";
import { OwnerApp } from "./owner/OwnerApp";

/**
 * Portal 루트 — callback 토큰 교환 → 영역별 앱 (RS-D4 S2 owner / S3 agent).
 * 영역은 callback 경로로 판별 (토큰 메모리 전용 — 교환 시점 1회 복원).
 * 인증/라우트 분리는 PLAN §7 "Owner 로그인 정보와 세션 공유 금지"의
 * 서버 측 대응(스코프 가드)과 함께 logical 분리다 — Keycloak SSO 세션은
 * IdP 측 공유가 기본이며, 통제는 /api 스코프 403이 수행한다 (ADR-002 보강).
 */

const OWNER_LOGIN = {
  clientId: "rs-owner",
  callbackPath: "/portal/owner/callback",
  scopes: "rs.owner",
} as const;

const AGENT_LOGIN = {
  clientId: "rs-agent-web",
  callbackPath: "/portal/agent/callback",
  scopes: "rs.tools.read rs.tools.write",
} as const;

type Area = "owner" | "agent";
type LoginConfig = { clientId: string; callbackPath: string; scopes: string };
type DemoInfo = { user: string; password: string };

export default function App() {
  const area: Area = window.location.pathname.startsWith("/portal/agent")
    ? "agent"
    : "owner";
  const [token, setToken] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [booting, setBooting] = useState(isCallbackPath(window.location.pathname));
  const [loginBusy, setLoginBusy] = useState(false);
  // RS-D6 — 데모 계정 카드(공개 정보). 게이트 off 시 null → 카드 숨김.
  const [demo, setDemo] = useState<DemoInfo | null>(null);

  useEffect(() => {
    if (isCallbackPath(window.location.pathname)) {
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch("/api/demo-info");
        if (!res.ok) {
          return;
        }
        const json = (await res.json()) as { demo?: DemoInfo | null };
        if (!cancelled) {
          setDemo(json.demo ?? null);
        }
      } catch {
        /* 데모 카드는 선택 정보 — fetch 실패 시 숨김(로그인 무영향) */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!isCallbackPath(window.location.pathname)) {
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const exchanged = await completeLogin();
        if (!cancelled && exchanged !== null) {
          setToken(exchanged);
        }
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : "로그인 처리에 실패했습니다");
        }
      } finally {
        if (!cancelled) {
          setBooting(false);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const handleLogin = useCallback((opts: LoginConfig) => {
    setLoginBusy(true);
    setError(null);
    void startLogin(opts).catch((err: unknown) => {
      setError(err instanceof Error ? err.message : "로그인 시작에 실패했습니다");
      setLoginBusy(false);
    });
    // 성공 시 페이지가 이동(assign)되므로 busy 유지
  }, []);

  if (booting) {
    return (
      <div className="shell">
        <div className="card">
          <p>로그인 처리 중…</p>
        </div>
      </div>
    );
  }

  if (token !== null) {
    return area === "agent" ? (
      <AgentApp token={token} onLogout={() => setToken(null)} />
    ) : (
      <OwnerApp token={token} onLogout={() => setToken(null)} />
    );
  }

  return (
    <div className="shell">
      <div className="card login-card">
        <h1>Record Seal Portal</h1>
        <p className="muted">Keycloak 로그인 — authorization code + PKCE</p>
        {error !== null && <p className="error">{error}</p>}
        <div className="login-actions">
          <button type="button" onClick={() => handleLogin(OWNER_LOGIN)} disabled={loginBusy}>
            Owner 로그인
          </button>
          <button type="button" onClick={() => handleLogin(AGENT_LOGIN)} disabled={loginBusy}>
            Agent 로그인
          </button>
        </div>
        <p className="muted small">
          Owner = 위임 등록/철회·veto·감사 조회(PLAN §7 화면 3종). Agent = scope 조회·요청
          등록·상태 조회(경로 B 대체 접점 — 요청만 등록하며 실행하지 않는다). 토큰은
          메모리에만 보관되므로 새로고침 시 재로그인이 필요합니다.
        </p>
        <div className="guide">
          <h2>사용 방법</h2>
          <ol>
            <li>
              Record Seal은 <strong>AI 에이전트 행위를 기록·봉인</strong>하는 MCP 서버입니다 —
              중요한 행위는 Owner 검토(검토창)를 통과해야만 실행됩니다.
            </li>
            <li>
              바로 체험: 아래 데모 계정(또는 자기 계정)으로 로그인 → <em>Owner 로그인</em>.
            </li>
            <li>
              Owner: 위임 등록 → 검토창 내 승인/거부(veto) → 영수증(receipt)·감사 조회.
            </li>
            <li>
              Agent: dots/ChatGPT에서 MCP(<code>https://mcp.sas-security.site/mcp</code>)로
              연결 후 rs_ping 등 도구 호출.
            </li>
            <li>증거: receipt·Witness digest·SMTP 발송 이력 대조.</li>
          </ol>
          {demo !== null && (
            <div className="demo-card">
              <p>
                <strong>데모 계정</strong> — 공개 자격증명입니다. 데이터는 데모 principal별로
                격리되며 주기 초기화될 수 있습니다.
              </p>
              <p className="muted small">
                username <code>{demo.user}</code> · password <code>{demo.password}</code>
              </p>
              <button
                type="button"
                onClick={() => {
                  void navigator.clipboard?.writeText(`${demo.user}\n${demo.password}`);
                }}
              >
                자격증명 복사
              </button>
            </div>
          )}
          <p className="muted small">
            비밀번호 없는 입장: 위 데모 카드가 공개 자격증명 기반 zero-friction 입장 경로입니다.
            실사용자 온보딩은 Keycloak email OTP 자체 등록(무비밀번호)이 선택지입니다
            (RS-D6 계획서 참조).
          </p>
        </div>
      </div>
    </div>
  );
}