// src/pages/org.tsx
//   機能4「社協・地域包括支援センター向けダッシュボード」（新規ページ。既存画面に影響なし）
//   URL: /org  （LIFF外の通常ブラウザで利用。既存 /admin と同じ運用イメージ）
//   - 組織ID + アクセスキー + 担当者名でログイン（キーの権限で staff / org_admin を判定）
//   - 同意済みの対象者のみ表示 / 閲覧も監査ログに記録される旨を明示
//   - 運用手順（自動通報しない）を常時表示
import { CSSProperties, useCallback, useState } from "react";

type Row = {
  seniorUserId: string;
  displayName: string;
  consentRelation: "self" | "proxy";
  lastConfirmedAt: string | null;
  unconfirmedHours: number | null;
  latestWelfare: { status: string; response?: string | null; sent_at: string } | null;
  case: { id: number; status: string; assignee?: string | null; note?: string | null } | null;
};

const STATUS_JA: Record<string, string> = {
  unconfirmed: "未確認",
  confirmed: "確認済み",
  contacting_subject: "本人へ連絡中",
  contacting_family: "家族へ確認中",
  org_responding: "支援機関対応中",
  resolved: "解決",
  false_alarm: "誤通知",
};
const RESP_JA: Record<string, string> = { ok: "だいじょうぶ", not_great: "すこし不調", need_help: "助けがほしい" };

const s: Record<string, CSSProperties> = {
  page: { fontFamily: '-apple-system, BlinkMacSystemFont, "Hiragino Kaku Gothic ProN", "Noto Sans JP", sans-serif', background: "#f5f5f3", minHeight: "100vh", color: "#333", padding: 20 },
  card: { background: "#fff", borderRadius: 16, boxShadow: "0 4px 20px rgba(0,0,0,0.06)", padding: 20, maxWidth: 980, margin: "0 auto 16px" },
  input: { width: "100%", padding: "10px 12px", borderRadius: 10, border: "1px solid #ccc", fontSize: 15, boxSizing: "border-box" as const },
  btn: { padding: "10px 18px", borderRadius: 10, border: "none", background: "#1a3a5c", color: "#fff", fontSize: 14, fontWeight: 700, cursor: "pointer" },
  btnGhost: { padding: "8px 14px", borderRadius: 10, border: "1.5px solid #1a3a5c", background: "#fff", color: "#1a3a5c", fontSize: 13, fontWeight: 700, cursor: "pointer" },
  th: { textAlign: "left" as const, padding: "8px 6px", fontSize: 12.5, color: "#888", borderBottom: "1px solid #eee", fontWeight: 500 },
  td: { padding: "10px 6px", fontSize: 13.5, borderBottom: "1px solid #f0f0f0", verticalAlign: "top" as const },
};

export default function OrgDashboard() {
  const [creds, setCreds] = useState({ orgId: "", accessKey: "", staffName: "" });
  const [loggedIn, setLoggedIn] = useState(false);
  const [rows, setRows] = useState<Row[]>([]);
  const [orgName, setOrgName] = useState("");
  const [role, setRole] = useState("");
  const [notice, setNotice] = useState("");
  const [opNotice, setOpNotice] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [drafts, setDrafts] = useState<Record<number, { status: string; note: string }>>({});
  const [historyFor, setHistoryFor] = useState<{ caseId: number; items: any[] } | null>(null);

  const api = useCallback(
    async (action: string, extra: Record<string, any> = {}) => {
      const r = await fetch("/api/org-cases", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, ...creds, ...extra }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || `エラー(${r.status})`);
      return j;
    },
    [creds]
  );

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const j = await api("list");
      setRows(j.rows);
      setOrgName(j.orgName);
      setRole(j.role);
      setOpNotice(j.operationalNotice);
      setLoggedIn(true);
      const d: Record<number, { status: string; note: string }> = {};
      for (const row of j.rows) if (row.case) d[row.case.id] = { status: row.case.status, note: row.case.note ?? "" };
      setDrafts(d);
    } catch (e: any) {
      setError(e.message);
      if (!loggedIn) setLoggedIn(false);
    } finally {
      setLoading(false);
    }
  }, [api, loggedIn]);

  const act = async (fn: () => Promise<any>, okMsg: string) => {
    setNotice("");
    setError("");
    try {
      await fn();
      setNotice(okMsg);
      await load();
    } catch (e: any) {
      setError(e.message);
    }
  };

  const fmt = (t: string | null) =>
    t ? new Date(t).toLocaleString("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "—";

  if (!loggedIn) {
    return (
      <div style={s.page}>
        <div style={{ ...s.card, maxWidth: 420 }}>
          <h1 style={{ fontSize: 20, margin: "0 0 4px" }}>🏢 見守りくん 支援機関ダッシュボード</h1>
          <p style={{ fontSize: 13, color: "#777", margin: "0 0 16px" }}>社会福祉協議会・地域包括支援センター向け</p>
          <a href="/regulatory" style={{ display: "inline-block", marginBottom: 12, color: "#17656b" }}>制度改定管理</a>
          <div style={{ display: "grid", gap: 10 }}>
            <input style={s.input} placeholder="組織ID（例: shakyo-demo）" value={creds.orgId} onChange={(e) => setCreds({ ...creds, orgId: e.target.value })} />
            <input style={s.input} type="password" placeholder="アクセスキー" value={creds.accessKey} onChange={(e) => setCreds({ ...creds, accessKey: e.target.value })} />
            <input style={s.input} placeholder="担当者名（監査ログに記録されます）" value={creds.staffName} onChange={(e) => setCreds({ ...creds, staffName: e.target.value })} />
            <button style={s.btn} onClick={load} disabled={loading}>
              {loading ? "確認中…" : "ログイン"}
            </button>
            {error && <div style={{ color: "#B00020", fontSize: 13.5 }}>{error}</div>}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div style={s.page}>
      <div style={{ ...s.card, background: "#FBF6EC", border: "1px solid #EAD9B8" }}>
        <b style={{ fontSize: 13.5, color: "#6B5426" }}>運用手順:</b>
        <span style={{ fontSize: 13.5, color: "#6B5426", lineHeight: 1.7 }}> {opNotice}</span>
      </div>

      <div style={s.card}>
        <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          <h1 style={{ fontSize: 18, margin: 0 }}>{orgName}</h1>
          <span style={{ fontSize: 12, background: "#eef2f6", color: "#1a3a5c", padding: "2px 10px", borderRadius: 99 }}>
            {role === "org_admin" ? "管理者" : "担当者"}: {creds.staffName}
          </span>
          <button style={{ ...s.btnGhost, marginLeft: "auto" }} onClick={load} disabled={loading}>
            {loading ? "更新中…" : "🔄 更新"}
          </button>
        </div>
        <p style={{ fontSize: 12.5, color: "#999", margin: "8px 0 0" }}>
          表示されるのは<b>同意済みの対象者のみ</b>です。閲覧・変更はすべて監査ログに記録されます。CSV一括出力は初期状態で無効です。
        </p>
        {notice && <div style={{ color: "#1a5c2e", fontSize: 13.5, marginTop: 8 }}>✅ {notice}</div>}
        {error && <div style={{ color: "#B00020", fontSize: 13.5, marginTop: 8 }}>{error}</div>}

        {rows.length === 0 ? (
          <p style={{ color: "#888", fontSize: 14, marginTop: 16 }}>同意済みの対象者はいません。</p>
        ) : (
          <div style={{ overflowX: "auto", marginTop: 12 }}>
            <table style={{ width: "100%", borderCollapse: "collapse", minWidth: 720 }}>
              <thead>
                <tr>
                  <th style={s.th}>対象者</th>
                  <th style={s.th}>最終安否確認</th>
                  <th style={s.th}>だいじょうぶ？</th>
                  <th style={s.th}>対応</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.seniorUserId}>
                    <td style={s.td}>
                      <b>{r.displayName}</b>
                      <div style={{ fontSize: 11.5, color: "#999" }}>同意: {r.consentRelation === "self" ? "本人" : "代理"}</div>
                    </td>
                    <td style={s.td}>
                      {r.lastConfirmedAt ? (
                        <>
                          {fmt(r.lastConfirmedAt)}
                          <div style={{ fontSize: 11.5, color: (r.unconfirmedHours ?? 0) >= 24 ? "#B00020" : "#999" }}>
                            {r.unconfirmedHours}時間前
                          </div>
                        </>
                      ) : (
                        "記録なし"
                      )}
                    </td>
                    <td style={s.td}>
                      {r.latestWelfare
                        ? r.latestWelfare.status === "answered"
                          ? RESP_JA[r.latestWelfare.response ?? ""] ?? r.latestWelfare.response
                          : "未回答"
                        : "—"}
                    </td>
                    <td style={s.td}>
                      {r.case ? (
                        <div style={{ display: "grid", gap: 6, maxWidth: 280 }}>
                          <select
                            style={{ ...s.input, padding: "6px 8px" }}
                            value={drafts[r.case.id]?.status ?? r.case.status}
                            onChange={(e) => setDrafts({ ...drafts, [r.case!.id]: { ...(drafts[r.case!.id] ?? { note: r.case!.note ?? "" }), status: e.target.value } })}
                          >
                            {Object.entries(STATUS_JA).map(([k, v]) => (
                              <option key={k} value={k}>{v}</option>
                            ))}
                          </select>
                          <input
                            style={{ ...s.input, padding: "6px 8px" }}
                            placeholder="対応メモ"
                            value={drafts[r.case.id]?.note ?? r.case.note ?? ""}
                            onChange={(e) => setDrafts({ ...drafts, [r.case!.id]: { ...(drafts[r.case!.id] ?? { status: r.case!.status }), note: e.target.value } })}
                          />
                          <div style={{ display: "flex", gap: 6 }}>
                            <button
                              style={s.btn}
                              onClick={() =>
                                act(
                                  () => api("update", { caseId: r.case!.id, status: drafts[r.case!.id]?.status, note: drafts[r.case!.id]?.note }),
                                  "保存しました"
                                )
                              }
                            >
                              保存
                            </button>
                            <button
                              style={s.btnGhost}
                              onClick={async () => {
                                try {
                                  const j = await api("history", { caseId: r.case!.id });
                                  setHistoryFor({ caseId: r.case!.id, items: j.history });
                                } catch (e: any) {
                                  setError(e.message);
                                }
                              }}
                            >
                              履歴
                            </button>
                          </div>
                        </div>
                      ) : (
                        <button style={s.btnGhost} onClick={() => act(() => api("open", { seniorUserId: r.seniorUserId }), "ケースを起票しました")}>
                          ケース起票
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {historyFor && (
        <div style={s.card}>
          <div style={{ display: "flex", alignItems: "center" }}>
            <b style={{ fontSize: 14 }}>ケース #{historyFor.caseId} の変更履歴（監査ログ）</b>
            <button style={{ ...s.btnGhost, marginLeft: "auto" }} onClick={() => setHistoryFor(null)}>閉じる</button>
          </div>
          {historyFor.items.length === 0 ? (
            <p style={{ fontSize: 13, color: "#888" }}>履歴はありません。</p>
          ) : (
            historyFor.items.map((h, i) => (
              <div key={i} style={{ fontSize: 12.5, color: "#555", padding: "8px 0", borderBottom: "1px solid #f0f0f0", lineHeight: 1.7 }}>
                <b>{fmt(h.created_at)}</b> {h.actor} — {h.action}
                {h.detail?.after && (
                  <span> / 状態: {STATUS_JA[h.detail.after.status] ?? h.detail.after.status}{h.detail.after.note ? ` / メモ: ${h.detail.after.note}` : ""}</span>
                )}
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
}
