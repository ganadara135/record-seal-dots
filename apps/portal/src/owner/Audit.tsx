import { useCallback, useEffect, useState } from "react";
import { apiFetch, downloadJson, isoOrDash, shortId } from "../api";

/**
 * 화면 3 — Audit / SMTP Delivery (PLAN §7): 요청 상태, 요청 ID, digest,
 * 시간, 증거 다운로드, 발송권, SMTP 접수/실패/불확실 상태, Message-ID,
 * 독립 수신 확인 여부.
 *
 * 감사 체인은 서버의 prev_digest 연결을 순서대로 표시한다 (해시 체인만으로
 * 재작성 방지를 주장하지 않는다 — PLAN §5.2 한계 문서화). digest 독립
 * 재계산은 tools/d2-verify.mjs / witness-verify.mjs CLI(S4 E2E 대조).
 */

interface RequestSummaryRow {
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

interface AuditEventRow {
  event_id: string;
  event_type: string;
  actor: string;
  occurred_at: string;
  digest: string;
  prev_digest: string | null;
  details: string | null;
}

interface DeliveryRow {
  message_id: string;
  target: string;
  result: string | null;
  transport_mode: string;
  error_category: string | null;
  claimed_at: string;
  attempted_at: string | null;
  accepted_at: string | null;
}

interface ReceiptSummaryRow {
  witness_id: string;
  action_hash: string;
  signed_at: string;
}

interface RequestDetail {
  request_id: string;
  action_type: string;
  target: string | null;
  fixture_id: string | null;
  fixture_classification: string | null;
  level: string | null;
  status: string;
  policy_version: string | null;
  action_hash: string;
  input_hash: string | null;
  created_at: string;
  expires_at: string | null;
  review_until: string | null;
  executed_at: string | null;
  audit_events: AuditEventRow[];
  delivery: DeliveryRow | null;
  receipt: ReceiptSummaryRow | null;
}

export function Audit({ token }: { token: string }) {
  const [rows, setRows] = useState<RequestSummaryRow[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<RequestDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadList = useCallback(async () => {
    try {
      const res = await apiFetch<{ requests: RequestSummaryRow[] }>(
        "/api/owner/requests",
        token
      );
      setRows(res.requests);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "조회에 실패했습니다");
    }
  }, [token]);

  useEffect(() => {
    void loadList();
  }, [loadList]);

  const openDetail = async (requestId: string) => {
    setError(null);
    setNotice(null);
    try {
      const d = await apiFetch<RequestDetail>(`/api/owner/requests/${requestId}`, token);
      setSelectedId(requestId);
      setDetail(d);
    } catch (err) {
      setError(err instanceof Error ? err.message : "상세 조회에 실패했습니다");
    }
  };

  const backToList = () => {
    setSelectedId(null);
    setDetail(null);
    void loadList();
  };

  const downloadReceipt = async (requestId: string) => {
    setNotice(null);
    setError(null);
    try {
      await downloadJson(
        `/api/owner/requests/${requestId}/receipt`,
        token,
        `receipt-${requestId.slice(0, 8)}.json`
      );
      setNotice("receipt를 다운로드했습니다 — tools/witness-verify.mjs 대조에 사용 (D5).");
    } catch (err) {
      setError(err instanceof Error ? err.message : "다운로드에 실패했습니다");
    }
  };

  if (selectedId !== null && detail !== null) {
    return (
      <section>
        <h2>Audit 상세</h2>
        <button type="button" onClick={backToList}>
          ← 목록으로
        </button>
        {error !== null && <p className="error">{error}</p>}
        {notice !== null && <p className="notice">{notice}</p>}

        <div className="card">
          <div className="card-head">
            <strong title={detail.request_id}>{detail.request_id}</strong>
            <span className={`badge status-${detail.status}`}>{detail.status}</span>
            {detail.level !== null && <span className="badge">{detail.level}</span>}
          </div>
          <dl className="detail-grid">
            <dt>행위</dt>
            <dd>{detail.action_type}</dd>
            <dt>수신처</dt>
            <dd>{detail.target ?? "—"}</dd>
            <dt>fixture</dt>
            <dd>
              {detail.fixture_id ?? "—"}
              {detail.fixture_classification !== null
                ? ` (${detail.fixture_classification})`
                : ""}
            </dd>
            <dt>정책 버전</dt>
            <dd>{detail.policy_version ?? "—"}</dd>
            <dt>action_hash</dt>
            <dd className="hash" title={detail.action_hash}>
              {detail.action_hash}
            </dd>
            <dt>input_hash</dt>
            <dd className="hash" title={detail.input_hash ?? ""}>
              {detail.input_hash ?? "—"}
            </dd>
            <dt>접수</dt>
            <dd>{isoOrDash(detail.created_at)}</dd>
            <dt>만료</dt>
            <dd>{isoOrDash(detail.expires_at)}</dd>
            <dt>검토시간</dt>
            <dd>{isoOrDash(detail.review_until)}</dd>
            <dt>실행 시각</dt>
            <dd>{isoOrDash(detail.executed_at)}</dd>
          </dl>
        </div>

        {detail.delivery !== null && (
          <div className="card">
            <h3>SMTP Delivery {detail.delivery.transport_mode === "TEST_DOUBLE" ? "(TEST_DOUBLE)" : "(GMAIL_SMTP)"}</h3>
            <dl className="detail-grid">
              <dt>Message-ID</dt>
              <dd className="hash">{detail.delivery.message_id}</dd>
              <dt>수신처</dt>
              <dd>{detail.delivery.target}</dd>
              <dt>결과</dt>
              <dd>
                <span className={`badge result-${detail.delivery.result ?? "none"}`}>
                  {detail.delivery.result ?? "(미시도)"}
                </span>
              </dd>
              <dt>오분류</dt>
              <dd>{detail.delivery.error_category ?? "—"}</dd>
              <dt>선점</dt>
              <dd>{isoOrDash(detail.delivery.claimed_at)}</dd>
              <dt>시도</dt>
              <dd>{isoOrDash(detail.delivery.attempted_at)}</dd>
              <dt>접수</dt>
              <dd>{isoOrDash(detail.delivery.accepted_at)}</dd>
            </dl>
          </div>
        )}

        {detail.receipt !== null && (
          <div className="card">
            <h3>Witness receipt (독립 ACK)</h3>
            <dl className="detail-grid">
              <dt>witness_id</dt>
              <dd className="hash">{detail.receipt.witness_id}</dd>
              <dt>action_hash</dt>
              <dd className="hash" title={detail.receipt.action_hash}>
                {detail.receipt.action_hash}
              </dd>
              <dt>서명 시각</dt>
              <dd>{isoOrDash(detail.receipt.signed_at)}</dd>
            </dl>
            <button type="button" onClick={() => void downloadReceipt(detail.request_id)}>
              receipt 원본 다운로드
            </button>
          </div>
        )}

        <div className="card">
          <h3>감사 체인 ({detail.audit_events.length}건)</h3>
          <table>
            <thead>
              <tr>
                <th>#</th>
                <th>이벤트</th>
                <th>actor</th>
                <th>시각</th>
                <th>digest</th>
                <th>prev_digest</th>
                <th>details</th>
              </tr>
            </thead>
            <tbody>
              {detail.audit_events.map((ev, index) => (
                <tr key={ev.event_id}>
                  <td>{index + 1}</td>
                  <td>{ev.event_type}</td>
                  <td title={ev.actor}>{ev.actor}</td>
                  <td>{isoOrDash(ev.occurred_at)}</td>
                  <td className="hash" title={ev.digest}>
                    {ev.digest.slice(0, 12)}…
                  </td>
                  <td className="hash" title={ev.prev_digest ?? ""}>
                    {ev.prev_digest === null ? "( genesis)" : `${ev.prev_digest.slice(0, 12)}…`}
                  </td>
                  <td className="details-cell" title={ev.details ?? ""}>
                    {ev.details === null ? "—" : ev.details.slice(0, 60)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    );
  }

  return (
    <section>
      <h2>Audit / SMTP Delivery</h2>
      {error !== null && <p className="error">{error}</p>}
      {notice !== null && <p className="notice">{notice}</p>}
      <table>
        <thead>
          <tr>
            <th>요청</th>
            <th>행위</th>
            <th>수신처</th>
            <th>fixture</th>
            <th>등급</th>
            <th>상태</th>
            <th>접수 시각</th>
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 && (
            <tr>
              <td colSpan={7} className="muted">
                요청이 없습니다.
              </td>
            </tr>
          )}
          {rows.map((r) => (
            <tr
              key={r.request_id}
              className="clickable"
              onClick={() => void openDetail(r.request_id)}
            >
              <td title={r.request_id}>{shortId(r.request_id)}</td>
              <td>{r.action_type}</td>
              <td>{r.target ?? "—"}</td>
              <td>{r.fixture_id ?? "—"}</td>
              <td>{r.level ?? "—"}</td>
              <td>
                <span className={`badge status-${r.status}`}>{r.status}</span>
              </td>
              <td>{isoOrDash(r.created_at)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}