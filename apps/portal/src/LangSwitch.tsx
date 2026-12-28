import { useSyncExternalStore } from "react";
import { getLang, setLang, subscribe, t, type Lang } from "./i18n";

/**
 * RS-D6-S2 — EN/KO 언어 전환 스위치. 기본 EN(localStorage ko 저장 시 KO).
 * 로그인 카드·topbar 등 셸 3곳에 배치한다.
 */
export function LangSwitch() {
  useSyncExternalStore(subscribe, getLang, () => "en" as Lang);
  const current = getLang();
  return (
    <span className="lang-switch" role="group" aria-label={t("lang.label")}>
      <button
        type="button"
        className={current === "en" ? "lang active" : "lang"}
        onClick={() => setLang("en")}
      >
        EN
      </button>
      <button
        type="button"
        className={current === "ko" ? "lang active" : "lang"}
        onClick={() => setLang("ko")}
      >
        한국어
      </button>
    </span>
  );
}

export type { Lang };