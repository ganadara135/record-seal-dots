import { useState } from "react";
import { Audit } from "./Audit";
import { Delegations } from "./Delegations";
import { PendingActions } from "./PendingActions";
import { LangSwitch } from "../LangSwitch";
import { useT, type TKey } from "../i18n";

/**
 * Owner Portal 셸 — PLAN §7 화면 3종 (Delegations / Pending Actions /
 * Audit·SMTP Delivery). 탭 전환은 클라이언트 상태(라우터 라이브러리 없음 —
 * RS-D4 계획서 D-1 의존성 최소화).
 *
 * RS-D6-S2 — i18n(EN/KO, 기본 EN) + LangSwitch(topbar).
 */

type Tab = "pending" | "delegations" | "audit";

const TABS: Array<{ id: Tab; labelKey: TKey }> = [
  { id: "pending", labelKey: "pa.tab" },
  { id: "delegations", labelKey: "del.tab" },
  { id: "audit", labelKey: "audit.tab" },
];

export function OwnerApp({ token, onLogout }: { token: string; onLogout: () => void }) {
  const t = useT();
  const [tab, setTab] = useState<Tab>("pending");
  return (
    <div className="shell">
      <header className="topbar">
        <strong>Record Seal — Owner Portal</strong>
        <nav>
          {TABS.map((item) => (
            <button
              key={item.id}
              type="button"
              className={tab === item.id ? "tab active" : "tab"}
              onClick={() => setTab(item.id)}
            >
              {t(item.labelKey)}
            </button>
          ))}
        </nav>
        <LangSwitch />
        <button type="button" onClick={onLogout}>
          {t("common.logout")}
        </button>
      </header>
      <main>
        {tab === "pending" && <PendingActions token={token} />}
        {tab === "delegations" && <Delegations token={token} />}
        {tab === "audit" && <Audit token={token} />}
      </main>
      <footer className="muted small">{t("owner.footer")}</footer>
    </div>
  );
}