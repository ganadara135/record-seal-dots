import { useCallback, useEffect, useState } from "react";
import { completeLogin, isCallbackPath, startLogin } from "./auth";
import { OwnerApp } from "./owner/OwnerApp";

/**
 * Portal 루트 — callback 토큰 교환 → Owner 앱 (RS-D4 S2).
 * Agent 화면(/portal/agent)은 S3에서 이 구조에 라우트 그룹으로 추가된다.
 */

const OWNER_LOGIN = {
  clientId: "rs-owner",
  callbackPath: "/portal/owner/callback",
  scopes: "rs.owner",
} as const;

export default function App() {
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

  const handleLogin = useCallback(() => {
    setLoginBusy(true);
    setError(null);
    void startLogin(OWNER_LOGIN).catch((err: unknown) => {
      setError(err instanceof Error ? err.message : "로그인 시작에 실패했습니다");
      setLoginBusy(false);
    });
    // 성공 시 페이지가 이반(assign)되므로 busy 유지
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
    return <OwnerApp token={token} onLogout={() => setToken(null)} />;
  }

  return (
    <div className="shell">
      <div className="card login-card">
        <h1>Record Seal Portal</h1>
        <p className="muted">Owner 로그인 — Keycloak rs-owner (authorization code + PKCE)</p>
        {error !== null && <p className="error">{error}</p>}
        <button type="button" onClick={handleLogin} disabled={loginBusy}>
          {loginBusy ? "이동 중…" : "Owner 로그인"}
        </button>
        <p className="muted small">
          Agent 전용 화면(경로 B 대체 접점)은 RS-D4 S3에 추가됩니다. 토큰은 메모리에만
          보관되므로 새로고침 시 재로그인이 필요합니다.
        </p>
      </div>
    </div>
  );
}