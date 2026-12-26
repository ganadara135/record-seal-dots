import { type FormEvent, useCallback, useEffect, useState } from "react";
import { apiFetch, ApiError, isoOrDash, shortId } from "../api";

/**
 * Agent Portal (경로 B 대체 접점 — PLAN §2.2/§7) 최소 화면:
 * scope 조회, 요청 생성, 상태 조회. 기존 /api/agent/* REST만 사용(백엔드 신규 0).
 *
 * PLAN §7 준수: "scope와 사용자에게 위임된 요청 생성/상태 조회만" —
 * 실행/veto/ACK/Owner API는 노출하지 않는다(ADR-003 불변식 2).
 * fixture만 표시(실제 사용자 데이터 없음). 요청은 "등록"만 — 실행은 서버
 * 워커가 결정론적으로 처리하며, SENDING/DELIVERY_UNKNOWN은 발송 성공이 아니다.
 */

interface AgentDelegation {
  delegation_id: string;
  actions: string[];
  allowed_recipients: string[];
  valid_until: string;
  max_actions: number | null;
  revoked: boolean;
}

interface RequestResult {
  request_id?: string;
  status?: string;
  level?: string | null;
  review_until?: string | null;
  executed_at?: string | null;
  message?: string;
}

type Tab = "scope" | "request" | "status";

const TABS: Array<{ id: Tab; label: string }> = [
  { id: "scope", label: "Scope (위임)" },
  { id: "request", label: "요청 생성" },
  { id: "status", label: "상태 조회" },
];

export function AgentApp({ token, onLogout }: { token: string; onLogout: () => void }) {
  const [tab, setTab] = useState<Tab>("scope");
  return (
    <div className="shell">
      <header className="topbar">
        <strong>Record Seal — Agent Portal</strong>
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
        {tab === "scope" && <ScopeView token={token} />}
        {tab === "request" && <RequestView token={token} />}
        {tab === "status" && <StatusView token={token} />}
      </main>
      <footer className="muted small">
        이 화면은 요청만 등록합니다 — 실행(SMTP 발송)은 서버 워커가 결정론적으로 처리합니다.
        READY/WAITING_ACK/SENDING/DELIVERY_UNKNOWN은 발송 성공을 의미하지 않습니다.
      </footer>
    </div>
  );
}

/** 위임 목록 로딩 (Scope/Request 공용 — 상대 검증:직전 등록분 포함). */
function useDelegations(token: string) {
  const [rows, setRows] = useState<AgentDelegation[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch<AgentDelegation[]>("/api/agent/delegations", token);
      setRows(res);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "조회에 실패했습니다");
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    void load();
  }, [load]);

  return { rows, error, loading, reload: load };
}

function ScopeView({ token }: { token: string }) {
  const { rows, error, loading, reload } = useDelegations(token);
  return (
    <section>
      <h2>위임된 범위</h2>
      {error !== null && <p className="error">{error}</p>}
      {loading && <p className="muted">불러오는 중…</p>}
      {!loading && rows.length === 0 && (
        <p className="muted">활성 위임이 없습니다 — Owner에게 위임 등록을 요청하세요.</p>
      )}
      <div className="cards">
        {rows.map((r) => (
          <div key={r.delegation_id} className="card">
            <div className="card-head">
              <strong title={r.delegation_id}>{shortId(r.delegation_id)}</strong>
            </div>
            <dl className="detail-grid">
              <dt>허용 행위</dt>
              <dd>
                {r.actions.map((a) => (
                  <span key={a} className="chip">
                    {a}
                  </span>
                ))}
              </dd>
              <dt>허용 수신처</dt>
              <dd>{r.allowed_recipients.join(", ") || "—"}</dd>
              <dt>유효기간</dt>
              <dd>{isoOrDash(r.valid_until)}</dd>
              <dt>한도</dt>
              <dd>{r.max_actions ?? "—"}</dd>
            </dl>
          </div>
        ))}
      </div>
      <button type="button" onClick={() => void reload()}>
        새로고침
      </button>
    </section>
  );
}

function RequestView({ token }: { token: string }) {
  const { rows, error: loadError, loading } = useDelegations(token);
  const [delegationId, setDelegationId] = useState("");
  const [actionType, setActionType] = useState("create_draft");
  const [recipient, setRecipient] = useState("");
  const [fixtureId, setFixtureId] = useState("PUBLIC_FIXTURE_01");
  const [idempotencyKey, setIdempotencyKey] = useState(() => `RS-D4-AGENT-${crypto.randomUUID()}`);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<RequestResult | null>(null);
  const [denied, setDenied] = useState<{ message: string; requestId?: string } | null>(null);

  // 위임 선택 기본값 + 수신처 자동 채움 (위임의 허용 수신처 — 단일 허용 수신처)
  useEffect(() => {
    if (delegationId === "" && rows.length > 0) {
      setDelegationId(rows[0]?.delegation_id ?? "");
    }
  }, [rows, delegationId]);

  useEffect(() => {
    const found = rows.find((r) => r.delegation_id === delegationId);
    const first = found?.allowed_recipients[0];
    if (first !== undefined && first !== "") {
      setRecipient(first);
    }
  }, [delegationId, rows]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setResult(null);
    setDenied(null);
    try {
      const res = await apiFetch<RequestResult>("/api/agent/requests", token, {
        method: "POST",
        body: {
          delegation_id: delegationId,
          action_type: actionType,
          recipient,
          fixture_id: fixtureId,
          idempotency_key: idempotencyKey,
        },
      });
      setResult(res);
    } catch (err) {
      if (err instanceof ApiError) {
        setDenied({
          message: err.message,
          ...(err.requestId === undefined ? {} : { requestId: err.requestId }),
        });
      } else {
        setDenied({ message: err instanceof Error ? err.message : "요청에 실패했습니다" });
      }
    } finally {
      setBusy(false);
    }
  };

  if (loading) {
    return (
      <section>
        <p className="muted">위임 로딩 중…</p>
      </section>
    );
  }
  if (rows.length === 0) {
    return (
      <section>
        <h2>요청 생성</h2>
        <p className="muted">
          활성 위임이 없습니다 — 요청을 등록할 수 없습니다. Owner에게 문의하세요.
        </p>
      </section>
    );
  }

  return (
    <section>
      <h2>요청 생성 (등록만)</h2>
      <p className="muted small">
        서버에 등록된 고정 fixture만 사용 — 임의 수신처/자유 입력은 거부됩니다(DENIED).
      </p>
      {loadError !== null && <p className="error">{loadError}</p>}
      <form className="card form" onSubmit={(e) => void submit(e)}>
        <label>
          위임
          <select
            value={delegationId}
            onChange={(e) => setDelegationId(e.target.value)}
            required
          >
            {rows.map((r) => (
              <option key={r.delegation_id} value={r.delegation_id}>
                {shortId(r.delegation_id)} ({r.actions.join(", ")})
              </option>
            ))}
          </select>
        </label>
        <label>
          행위
          <select value={actionType} onChange={(e) => setActionType(e.target.value)}>
            <option value="create_draft">create_draft (L1 초안)</option>
            <option value="send_test_email">send_test_email (L2/L3 발송 요청)</option>
          </select>
        </label>
        <label>
          수신처
          <input
            type="text"
            value={recipient}
            onChange={(e) => setRecipient(e.target.value)}
            required
            maxLength={254}
          />
        </label>
        <label>
          Fixture ID
          <input
            type="text"
            value={fixtureId}
            onChange={(e) => setFixtureId(e.target.value)}
            required
            placeholder="PUBLIC_FIXTURE_01 / RESTRICTED_FIXTURE_01"
          />
        </label>
        <label>
          Idempotency key
          <input
            type="text"
            value={idempotencyKey}
            onChange={(e) => setIdempotencyKey(e.target.value)}
            required
          />
        </label>
        <button type="submit" disabled={busy || delegationId === ""}>
          {busy ? "처리 중…" : "요청 등록"}
        </button>
      </form>

      {result !== null && (
        <div className="card">
          <h3>접수됨</h3>
          <dl className="detail-grid">
            <dt>request_id</dt>
            <dd className="hash" title={result.request_id ?? ""}>
              {result.request_id ?? "—"}
            </dd>
            <dt>status</dt>
            <dd>
              <span className={`badge status-${result.status ?? ""}`}>{result.status ?? "—"}</span>
            </dd>
            <dt>level</dt>
            <dd>{result.level ?? "—"}</dd>
            <dt>review_until</dt>
            <dd>{isoOrDash(result.review_until ?? null)}</dd>
            <dt>message</dt>
            <dd>{result.message ?? ""}</dd>
          </dl>
        </div>
      )}

      {denied !== null && (
        <div className="card">
          <h3>거부됨 (DENIED)</h3>
          <p className="error">{denied.message}</p>
          {denied.requestId !== undefined && (
            <p className="muted small hash">request_id: {denied.requestId}</p>
          )}
        </div>
      )}
    </section>
  );
}

function StatusView({ token }: { token: string }) {
  const [requestId, setRequestId] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<RequestResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const lookup = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setResult(null);
    setError(null);
    try {
      setResult(
        await apiFetch<RequestResult>(
          `/api/agent/requests/${encodeURIComponent(requestId.trim())}`,
          token
        )
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "조회에 실패했습니다");
    } finally {
      setBusy(false);
    }
  };

  return (
    <section>
      <h2>상태 조회</h2>
      <p className="muted small">
        WAITING_ACK/REVIEW_WINDOW는 완료로 안내하지 않습니다 — 접수 ID로 재조회하세요.
      </p>
      <form className="card form row" onSubmit={(e) => void lookup(e)}>
        <input
          type="text"
          value={requestId}
          onChange={(e) => setRequestId(e.target.value)}
          placeholder="request_id (UUID)"
          required
        />
        <button type="submit" disabled={busy}>
          {busy ? "조회 중…" : "조회"}
        </button>
      </form>
      {error !== null && <p className="error">{error}</p>}
      {result !== null && (
        <div className="card">
          <dl className="detail-grid">
            <dt>request_id</dt>
            <dd className="hash" title={result.request_id ?? ""}>
              {result.request_id ?? "—"}
            </dd>
            <dt>status</dt>
            <dd>
              <span className={`badge status-${result.status ?? ""}`}>{result.status ?? "—"}</span>
            </dd>
            <dt>level</dt>
            <dd>{result.level ?? "—"}</dd>
            <dt>review_until</dt>
            <dd>{isoOrDash(result.review_until ?? null)}</dd>
            <dt>executed_at</dt>
            <dd>{isoOrDash(result.executed_at ?? null)}</dd>
            <dt>message</dt>
            <dd>{result.message ?? ""}</dd>
          </dl>
        </div>
      )}
    </section>
  );
}