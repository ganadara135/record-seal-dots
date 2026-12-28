import { type FormEvent, useCallback, useEffect, useState } from "react";
import { apiFetch, isoOrDash, shortId } from "../api";
import { useT } from "../i18n";

/**
 * 화면 1 — Delegations (PLAN §7): Agent 연결, 대상/행위 범위, 유효기간,
 * 제한, 철회 버튼. 등록은 intent 생성 → 위임 등록 2단계 (기존 Owner API).
 *
 * RS-D6-S2 — i18n(EN/KO, 기본 EN).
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

const ACTION_OPTIONS: Array<{ value: string; labelKey: "del.actL0" | "del.actL1" | "del.actL23" }> = [
  { value: "list_test_contacts", labelKey: "del.actL0" },
  { value: "create_draft", labelKey: "del.actL1" },
  { value: "send_test_email", labelKey: "del.actL23" },
];

export function Delegations({ token }: { token: string }) {
  const t = useT();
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
      setError(err instanceof Error ? err.message : t("common.loadFail"));
    }
  }, [token, t]);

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
      setNotice(t("del.registered"));
      setDescription("");
      setRecipient("");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("del.registerFail"));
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
      setNotice(t("del.revokedNotice"));
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("del.revokeFail"));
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
      <h2>{t("del.tab")}</h2>
      {error !== null && <p className="error">{error}</p>}
      {notice !== null && <p className="notice">{notice}</p>}

      <table>
        <thead>
          <tr>
            <th>{t("del.thIntent")}</th>
            <th>{t("del.thConn")}</th>
            <th>{t("del.thActions")}</th>
            <th>{t("del.thRecipient")}</th>
            <th>{t("del.thValid")}</th>
            <th>{t("del.thLimit")}</th>
            <th>{t("del.thStatus")}</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 && (
            <tr>
              <td colSpan={8} className="muted">
                {t("del.empty")}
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
                {r.revoked ? (
                  <span className="badge revoked">{t("del.revoked")}</span>
                ) : (
                  <span className="badge active">{t("del.active")}</span>
                )}
              </td>
              <td>
                <button
                  type="button"
                  disabled={r.revoked || busy}
                  onClick={() => void revoke(r.delegation_id)}
                >
                  {t("del.revokeBtn")}
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <form className="card form" onSubmit={(e) => void submit(e)}>
        <h3>{t("del.formTitle")}</h3>
        <label>
          {t("del.intentLabel")}
          <textarea
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            required
            minLength={1}
            maxLength={2000}
            rows={2}
            placeholder={t("del.intentPh")}
          />
        </label>
        <label>
          {t("del.connLabel")}
          <select value={connectionId} onChange={(e) => setConnectionId(e.target.value)} required>
            {connections.length === 0 && <option value="">{t("del.noConn")}</option>}
            {connections.map((c) => (
              <option key={c.connection_id} value={c.connection_id}>
                {shortId(c.connection_id)} ({c.auth_subject})
                {c.active ? "" : ` ${t("del.inactive")}`}
              </option>
            ))}
          </select>
        </label>
        <fieldset>
          <legend>{t("del.actionsLegend")}</legend>
          {ACTION_OPTIONS.map((opt) => (
            <label key={opt.value} className="check">
              <input
                type="checkbox"
                checked={actions.includes(opt.value)}
                onChange={() => toggleAction(opt.value)}
              />
              {t(opt.labelKey)}
            </label>
          ))}
        </fieldset>
        <div className="row">
          <label>
            {t("del.recipientLabel")}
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
            {t("del.minutesLabel")}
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
            {t("del.maxLabel")}
            <input
              type="number"
              value={maxActions}
              onChange={(e) => setMaxActions(e.target.value)}
              min={1}
              placeholder={t("del.maxPh")}
            />
          </label>
        </div>
        <button type="submit" disabled={busy || actions.length === 0 || connectionId === ""}>
          {busy ? t("common.processing") : t("del.submitBtn")}
        </button>
      </form>
    </section>
  );
}