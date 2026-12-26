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

export default function App() {
  const area: Area = window.location.pathname.startsWith("/portal/agent")
    ? "agent"
    : "owner";
  const [token, setToken] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [booting, setBooting] = useState(isCallbackPath(window.location.pathname));
  const [loginBusy, setLoginBusy] = useState(false);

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
      </div>
    </div>
  );
}