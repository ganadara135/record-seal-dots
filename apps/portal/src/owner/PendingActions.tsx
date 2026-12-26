import { useCallback, useEffect, useState } from "react";
import { apiFetch, ApiError, isoOrDash, shortId } from "../api";

/**
 * 화면 2 — Pending Actions (PLAN §7): 중요 행위의 요청 스냅샷, 독립 ACK 여부,
 * 검토시간, Veto 버튼. 중요 행위가 없으면 빈 화면.
 *
 * veto는 기존 Owner API(POST /api/owner/requests/:id/veto) 호출 — 검토시간 중
 * 거부(D5 시연 경로, PLAN §10.4). 409 veto_too_late는 서버 문구를 그대로 표시
 * (선점 이후 거부는 발송을 차단할 수 없음 — 메일 회수 불가).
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

function remainingLabel(reviewUntil: string | null, nowMs: number): string {
  if (reviewUntil === null) {
    return "—";
  }
  const remainMs = new Date(reviewUntil).getTime() - nowMs;
  if (Number.isNaN(remainMs)) {
    return "—";
  }
  if (remainMs <= 0) {
    return "검토시간 경과";
  }
  const totalSec = Math.floor(remainMs / 1000);
  const mm = String(Math.floor(totalSec / 60)).padStart(2, "0");
  const ss = String(totalSec % 60).padStart(2, "0");
  return `${mm}:${ss}`;
}

export function PendingActions({ token }: { token: string }) {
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
      setError(err instanceof Error ? err.message : "조회에 실패했습니다");
    }
  }, [token]);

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
      setNotice(`요청을 거부했습니다 (VETOED): ${shortId(requestId)}`);
      await load();
    } catch (err) {
      if (err instanceof ApiError) {
        setError(`veto 실패 (${err.code}): ${err.message}`);
      } else {
        setError(err instanceof Error ? err.message : "veto에 실패했습니다");
      }
    } finally {
      setBusyId(null);
    }
  };

  return (
    <section>
      <h2>Pending Actions</h2>
      <p className="muted small">
        WAITING_ACK = 독립 확인(Witness) 대기 · REVIEW_WINDOW = 검토시간(카운트다운) ·
        READY = 발송 대기(검토 없음). 이 화면의 거부는 veto이며, 실행 전 상태에서만
        발송을 차단합니다.
      </p>
      {error !== null && <p className="error">{error}</p>}
      {notice !== null && <p className="notice">{notice}</p>}

      {rows.length === 0 && <p className="muted">대기 중인 행위가 없습니다.</p>}

      <div className="cards">
        {rows.map((r) => (
          <div key={r.request_id} className="card">
            <div className="card-head">
              <strong title={r.request_id}>{shortId(r.request_id)}</strong>
              <span className={`badge status-${r.status}`}>{r.status}</span>
              {r.level !== null && <span className="badge">{r.level}</span>}
            </div>
            <dl className="detail-grid">
              <dt>행위</dt>
              <dd>{r.action_type}</dd>
              <dt>수신처</dt>
              <dd>{r.target ?? "—"}</dd>
              <dt>fixture</dt>
              <dd>{r.fixture_id ?? "—"}</dd>
              <dt>접수</dt>
              <dd>{isoOrDash(r.created_at)}</dd>
              <dt>만료</dt>
              <dd>{isoOrDash(r.expires_at)}</dd>
              <dt>검토시간</dt>
              <dd>
                {r.status === "REVIEW_WINDOW"
                  ? `${remainingLabel(r.review_until, nowMs)} (~${isoOrDash(r.review_until)})`
                  : isoOrDash(r.review_until)}
              </dd>
              <dt>독립 ACK</dt>
              <dd>
                {r.status === "WAITING_ACK"
                  ? "대기 중"
                  : r.status === "REVIEW_WINDOW" || r.status === "READY"
                    ? "완료 (REVIEW_WINDOW 진입 시 기록)"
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
                placeholder="거부 사유 (선택, 최대 500자)"
                maxLength={500}
              />
              <button
                type="button"
                className="danger"
                disabled={busyId !== null}
                onClick={() => void veto(r.request_id)}
              >
                {busyId === r.request_id ? "처리 중…" : "Veto (거부)"}
              </button>
            </div>
          </div>
        ))}
      </div>

      <button type="button" onClick={() => void load()} disabled={busyId !== null}>
        새로고침
      </button>
    </section>
  );
}