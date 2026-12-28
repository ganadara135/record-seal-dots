import { useCallback, useEffect, useState } from "react";
import { completeLogin, isCallbackPath, startLogin } from "./auth";
import { AgentApp } from "./agent/AgentApp";
import { OwnerApp } from "./owner/OwnerApp";
import { LangSwitch } from "./LangSwitch";
import { useT } from "./i18n";

/**
 * Portal 루트 — callback 토큰 교환 → 영역별 앱 (RS-D4 S2 owner / S3 agent).
 * 영역은 callback 경로로 판별 (토큰 메모리 전용 — 교환 시점 1회 복원).
 * 인증/라우트 분리는 PLAN §7 "Owner 로그인 정보와 세션 공유 금지"의
 * 서버 측 대응(스코프 가드)과 함께 logical 분리다 — Keycloak SSO 세션은
 * IdP 측 공유가 기본이며, 통제는 /api 스코프 403이 수행한다 (ADR-002 보강).
 *
 * RS-D6-S2 — i18n(EN/KO, 기본 EN) + 공개 사용 가이드 + 데모 계정 카드.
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
  const t = useT();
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
          setError(err instanceof Error ? err.message : t("login.flowFail"));
        }
      } finally {
        if (!cancelled) {
          setBooting(false);
        }
      }
    })();
  }, []);

  const handleLogin = useCallback((opts: LoginConfig) => {
    setLoginBusy(true);
    setError(null);
    void startLogin(opts).catch((err: unknown) => {
      setError(err instanceof Error ? err.message : t("login.startFail"));
      setLoginBusy(false);
    });
    // 성공 시 페이지가 이동(assign)되므로 busy 유지
  }, []);

  if (booting) {
    return (
      <div className="shell">
        <div className="card">
          <p>{t("login.booting")}</p>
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
        <div className="login-top">
          <h1>Record Seal Portal</h1>
          <LangSwitch />
        </div>
        <p className="muted">{t("login.subtitle")}</p>
        {error !== null && <p className="error">{error}</p>}
        <div className="login-actions">
          <button type="button" onClick={() => handleLogin(OWNER_LOGIN)} disabled={loginBusy}>
            {t("login.ownerBtn")}
          </button>
          <button type="button" onClick={() => handleLogin(AGENT_LOGIN)} disabled={loginBusy}>
            {t("login.agentBtn")}
          </button>
        </div>
        <p className="muted small">{t("login.hint")}</p>
        <div className="guide">
          <h2>{t("guide.title")}</h2>
          <ol>
            <li>{t("guide.s1")}</li>
            <li>{t("guide.s2")}</li>
            <li>{t("guide.s3")}</li>
            <li>{t("guide.s4")}</li>
            <li>{t("guide.s5")}</li>
          </ol>
          <div className="demo-card">
            <p>
              <strong>{t("guide.demoTitle")}</strong>
              {demo !== null ? <> — {t("guide.demoNote")}</> : null}
            </p>
            {demo !== null ? (
              <>
                <p className="muted small">
                  username <code>{demo.user}</code> · password <code>{demo.password}</code>
                </p>
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard?.writeText(demo.password);
                  }}
                >
                  {t("guide.demoCopy")}
                </button>
              </>
            ) : (
              <p className="muted small">{t("guide.demoDisabled")}</p>
            )}
          </div>
          <p className="muted small">{t("guide.passwordless")}</p>
        </div>
      </div>
    </div>
  );
}