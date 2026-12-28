import { useCallback, useEffect, useState } from "react";
import { apiFetch, ApiError, isoOrDash, shortId } from "../api";
import { useT } from "../i18n";

/**
 * 화면 2 — Pending Actions (PLAN §7): 중요 행위의 요청 스냅샷, 독립 ACK 여부,
 * 검토시간, Veto 버튼. 중요 행위가 없으면 빈 화면.
 *
 * veto는 기존 Owner API(POST /api/owner/requests/:id/veto) 호출 — 검토시간 중
 * 거부(D5 시연 경로, PLAN §10.4). 409 veto_too_late는 서버 문구를 그대로 표시
 * (선점 이후 거부는 발송을 차단할 수 없음 — 메일 회수 불가).
 *
 * RS-D6-S2 — i18n(EN/KO, 기본 EN).
 */

const PENDING_STATUSES = ["WAITING_ACK", "REVIEW_WINDOW", "READY"] as const;

interface PendingRequestRow {
  request_id: string;
  action_type: string;
  target: string | null;
  fixture_id: string | null;
  level: string | null;
  status: string;
  created_at: string;
  expires_at: string | null;
  review_until: string | null;
}

function remainingLabel(reviewUntil: string | null, nowMs: number, elapsedLabel: string): string {
  if (reviewUntil === null) {
    return "—";
  }
  const remainMs = new Date(reviewUntil).getTime() - nowMs;
  if (Number.isNaN(remainMs)) {
    return "—";
  }
  if (remainMs <= 0) {
    return elapsedLabel;
  }
  const totalSec = Math.floor(remainMs / 1000);
  const mm = String(Math.floor(totalSec / 60)).padStart(2, "0");
  const ss = String(totalSec % 60).padStart(2, "0");
  return `${mm}:${ss}`;
}

export function PendingActions({ token }: { token: string }) {
  const t = useT();
  const [rows, setRows] = useState<PendingRequestRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const load = useCallback(async () => {
    try {
      const res = await apiFetch<{ requests: PendingRequestRow[] }>(
        "/api/owner/requests",
        token
      );
      setRows(res.requests.filter((r) => (PENDING_STATUSES as readonly string[]).includes(r.status)));
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : t("common.loadFail"));
    }
  }, [token, t]);

  useEffect(() => {
    void load();
  }, [load]);

  // 검토시간 카운트다운 (1s tick — 표시 전용, 판정은 서버)
  useEffect(() => {
    const hasWindow = rows.some((r) => r.status === "REVIEW_WINDOW" && r.review_until !== null);
    if (!hasWindow) {
      return;
    }
    const timer = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [rows]);

  const veto = async (requestId: string) => {
    setBusyId(requestId);
    setError(null);
    setNotice(null);
    try {
      const reason = reasons[requestId] ?? "";
      await apiFetch(`/api/owner/requests/${requestId}/veto`, token, {
        method: "POST",
        body: reason.trim() === "" ? {} : { reason: reason.trim() },
      });
      setNotice(t("pa.vetoed", shortId(requestId)));
      await load();
    } catch (err) {
      if (err instanceof ApiError) {
        setError(t("pa.vetoFail", err.code, err.message));
      } else {
        setError(err instanceof Error ? err.message : t("pa.vetoFailGen"));
      }
    } finally {
      setBusyId(null);
    }
  };

  return (
    <section>
      <h2>{t("pa.tab")}</h2>
      <p className="muted small">{t("pa.desc")}</p>
      {error !== null && <p className="error">{error}</p>}
      {notice !== null && <p className="notice">{notice}</p>}

      {rows.length === 0 && <p className="muted">{t("pa.empty")}</p>}

      <div className="cards">
        {rows.map((r) => (
          <div key={r.request_id} className="card">
            <div className="card-head">
              <strong title={r.request_id}>{shortId(r.request_id)}</strong>
              <span className={`badge status-${r.status}`}>{r.status}</span>
              {r.level !== null && <span className="badge">{r.level}</span>}
            </div>
            <dl className="detail-grid">
              <dt>{t("pa.dtAction")}</dt>
              <dd>{r.action_type}</dd>
              <dt>{t("pa.dtTarget")}</dt>
              <dd>{r.target ?? "—"}</dd>
              <dt>{t("pa.dtFixture")}</dt>
              <dd>{r.fixture_id ?? "—"}</dd>
              <dt>{t("pa.dtCreated")}</dt>
              <dd>{isoOrDash(r.created_at)}</dd>
              <dt>{t("pa.dtExpires")}</dt>
              <dd>{isoOrDash(r.expires_at)}</dd>
              <dt>{t("pa.dtReview")}</dt>
              <dd>
                {r.status === "REVIEW_WINDOW"
                  ? `${remainingLabel(r.review_until, nowMs, t("pa.elapsed"))} (~${isoOrDash(r.review_until)})`
                  : isoOrDash(r.review_until)}
              </dd>
              <dt>{t("pa.dtAck")}</dt>
              <dd>
                {r.status === "WAITING_ACK"
                  ? t("pa.ackWaiting")
                  : r.status === "REVIEW_WINDOW" || r.status === "READY"
                    ? t("pa.ackDone")
                    : "—"}
              </dd>
            </dl>
            <div className="row">
              <input
                type="text"
                value={reasons[r.request_id] ?? ""}
                onChange={(e) =>
                  setReasons((prev) => ({ ...prev, [r.request_id]: e.target.value }))
                }
                placeholder={t("pa.reasonPh")}
                maxLength={500}
              />
              <button
                type="button"
                className="danger"
                disabled={busyId !== null}
                onClick={() => void veto(r.request_id)}
              >
                {busyId === r.request_id ? t("common.processing") : t("pa.vetoBtn")}
              </button>
            </div>
          </div>
        ))}
      </div>

      <button type="button" onClick={() => void load()} disabled={busyId !== null}>
        {t("common.refresh")}
      </button>
    </section>
  );
}