import { useState } from "react";
import { Audit } from "./Audit";
import { Delegations } from "./Delegations";
import { PendingActions } from "./PendingActions";

/**
 * Owner Portal 셸 — PLAN §7 화면 3종 (Delegations / Pending Actions /
 * Audit·SMTP Delivery). 탭 전환은 클라이언트 상태(라우터 라이브러리 없음 —
 * RS-D4 계획서 D-1 의존성 최소화).
 */

type Tab = "pending" | "delegations" | "audit";

const TABS: Array<{ id: Tab; label: string }> = [
  { id: "pending", label: "Pending Actions" },
  { id: "delegations", label: "Delegations" },
  { id: "audit", label: "Audit / Delivery" },
];

export function OwnerApp({ token, onLogout }: { token: string; onLogout: () => void }) {
  const [tab, setTab] = useState<Tab>("pending");
  return (
    <div className="shell">
      <header className="topbar">
        <strong>Record Seal — Owner Portal</strong>
        <nav>
          {TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              className={tab === t.id ? "tab active" : "tab"}
              onClick={() => setTab(t.id)}
            >
              {t.label}
            </button>
          ))}
        </nav>
        <button type="button" onClick={onLogout}>
          로그아웃
        </button>
      </header>
      <main>
        {tab === "pending" && <PendingActions token={token} />}
        {tab === "delegations" && <Delegations token={token} />}
        {tab === "audit" && <Audit token={token} />}
      </main>
      <footer className="muted small">
        fixture 전용 시연 환경(PLAN §7) · 이 화면은 조회와 veto만 수행합니다 — 발송
        (SMTP) 실행은 서버 워커가 결정론적으로 처리하며, 화면에서 직접 발송하지
        않습니다.
      </footer>
    </div>
  );
}