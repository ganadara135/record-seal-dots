import { type FormEvent, useCallback, useEffect, useState } from "react";
import { apiFetch, isoOrDash, shortId } from "../api";

/**
 * 화면 1 — Delegations (PLAN §7): Agent 연결, 대상/행위 범위, 유효기간,
 * 제한, 철회 버튼. 등록은 intent 생성 → 위임 등록 2단계 (기존 Owner API).
 */

export interface OwnerDelegationRow {
  delegation_id: string;
  intent_id: string;
  intent_description: string;
  connection_id: string;
  allowed_recipients: string[];
  actions: string[];
  valid_until: string;
  max_actions: number | null;
  revoked: boolean;
  created_at: string;
}

interface OwnerConnectionRow {
  connection_id: string;
  auth_subject: string;
  active: boolean;
  created_at: string;
  last_seen_at: string | null;
}

const ACTION_OPTIONS: Array<{ value: string; label: string }> = [
  { value: "list_test_contacts", label: "수신처 목록 조회 (L0)" },
  { value: "create_draft", label: "초안 저장 (L1)" },
  { value: "send_test_email", label: "테스트 이메일 발송 (L2/L3)" },
];

export function Delegations({ token }: { token: string }) {
  const [rows, setRows] = useState<OwnerDelegationRow[]>([]);
  const [connections, setConnections] = useState<OwnerConnectionRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [description, setDescription] = useState("");
  const [connectionId, setConnectionId] = useState("");
  const [actions, setActions] = useState<string[]>(["create_draft", "send_test_email"]);
  const [recipient, setRecipient] = useState("");
  const [minutes, setMinutes] = useState("30");
  const [maxActions, setMaxActions] = useState("3");

  const load = useCallback(async () => {
    try {
      const [delRes, connRes] = await Promise.all([
        apiFetch<{ delegations: OwnerDelegationRow[] }>("/api/owner/delegations", token),
        apiFetch<{ connections: OwnerConnectionRow[] }>("/api/owner/connections", token),
      ]);
      setRows(delRes.delegations);
      setConnections(connRes.connections);
      setConnectionId((prev) =>
        prev === "" ? (connRes.connections[0]?.connection_id ?? "") : prev
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "조회에 실패했습니다");
    }
  }, [token]);

  useEffect(() => {
    void load();
  }, [load]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const intent = await apiFetch<{ intent_id: string }>("/api/owner/intents", token, {
        method: "POST",
        body: { description },
      });
      const body: Record<string, unknown> = {
        intent_id: intent.intent_id,
        connection_id: connectionId,
        allowed_actions: actions,
        allowed_recipient: recipient,
        valid_until_minutes: Number(minutes),
      };
      if (maxActions.trim() !== "") {
        body.max_actions = Number(maxActions);
      }
      await apiFetch<{ delegation_id: string }>("/api/owner/delegations", token, {
        method: "POST",
        body,
      });
      setNotice("위임이 등록되었습니다.");
      setDescription("");
      setRecipient("");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "등록에 실패했습니다");
    } finally {
      setBusy(false);
    }
  };

  const revoke = async (id: string) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await apiFetch(`/api/owner/delegations/${id}/revoke`, token, { method: "POST" });
      setNotice("위임을 철회했습니다.");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "철회에 실패했습니다");
    } finally {
      setBusy(false);
    }
  };

  const toggleAction = (value: string) => {
    setActions((prev) =>
      prev.includes(value) ? prev.filter((a) => a !== value) : [...prev, value]
    );
  };

  return (
    <section>
      <h2>Delegations</h2>
      {error !== null && <p className="error">{error}</p>}
      {notice !== null && <p className="notice">{notice}</p>}

      <table>
        <thead>
          <tr>
            <th>의도</th>
            <th>연결</th>
            <th>허용 행위</th>
            <th>수신처</th>
            <th>유효기간</th>
            <th>한도</th>
            <th>상태</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 && (
            <tr>
              <td colSpan={8} className="muted">
                위임이 없습니다 — 아래 양식으로 등록하세요.
              </td>
            </tr>
          )}
          {rows.map((r) => (
            <tr key={r.delegation_id}>
              <td title={r.intent_description}>
                {r.intent_description.length > 40
                  ? `${r.intent_description.slice(0, 40)}…`
                  : r.intent_description}
              </td>
              <td title={r.connection_id}>{shortId(r.connection_id)}</td>
              <td>
                {r.actions.map((a) => (
                  <span key={a} className="chip">
                    {a}
                  </span>
                ))}
              </td>
              <td>{r.allowed_recipients.join(", ") || "—"}</td>
              <td>{isoOrDash(r.valid_until)}</td>
              <td>{r.max_actions ?? "—"}</td>
              <td>
                {r.revoked ? <span className="badge revoked">철회됨</span> : <span className="badge active">활성</span>}
              </td>
              <td>
                <button
                  type="button"
                  disabled={r.revoked || busy}
                  onClick={() => void revoke(r.delegation_id)}
                >
                  철회
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <form className="card form" onSubmit={(e) => void submit(e)}>
        <h3>위임 등록</h3>
        <label>
          의도 설명
          <textarea
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            required
            minLength={1}
            maxLength={2000}
            rows={2}
            placeholder="예: 가상 거래처 진행 상황 테스트 메일 전달 (비민감 fixture)"
          />
        </label>
        <label>
          Agent 연결
          <select value={connectionId} onChange={(e) => setConnectionId(e.target.value)} required>
            {connections.length === 0 && <option value="">연결 없음 — Agent 최초 호출 필요</option>}
            {connections.map((c) => (
              <option key={c.connection_id} value={c.connection_id}>
                {shortId(c.connection_id)} ({c.auth_subject})
                {c.active ? "" : " [비활성]"}
              </option>
            ))}
          </select>
        </label>
        <fieldset>
          <legend>허용 행위</legend>
          {ACTION_OPTIONS.map((opt) => (
            <label key={opt.value} className="check">
              <input
                type="checkbox"
                checked={actions.includes(opt.value)}
                onChange={() => toggleAction(opt.value)}
              />
              {opt.label}
            </label>
          ))}
        </fieldset>
        <div className="row">
          <label>
            허용 수신처 (고정 테스트 주소)
            <input
              type="text"
              value={recipient}
              onChange={(e) => setRecipient(e.target.value)}
              required
              maxLength={254}
              placeholder="k.cod.hack@gmail.com"
            />
          </label>
          <label>
            유효(분)
            <input
              type="number"
              value={minutes}
              onChange={(e) => setMinutes(e.target.value)}
              required
              min={1}
              max={1440}
            />
          </label>
          <label>
            발송 한도 (선택)
            <input
              type="number"
              value={maxActions}
              onChange={(e) => setMaxActions(e.target.value)}
              min={1}
              placeholder="비우면 제한 없음"
            />
          </label>
        </div>
        <button type="submit" disabled={busy || actions.length === 0 || connectionId === ""}>
          {busy ? "처리 중…" : "위임 등록"}
        </button>
      </form>
    </section>
  );
}