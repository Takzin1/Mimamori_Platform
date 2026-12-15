import { useState, useEffect, useRef, CSSProperties } from "react";
type Member = {
  name: string;
  lastCheckin: string | null;
  elapsedHours: number | null;
  intervalHours: number;
  status: "ok" | "caution" | "alert" | "none";
  recentCheckins: string[];
};

type AdminData = {
  summary: {
    totalUsers: number;
    watchedCount: number;
    todayCheckins: number;
    alertCount: number;
  };
  members: Member[];
  recentAlerts: { senior_user_id: string; sent_at: string; interval_hours: number }[];
};

const STATUS_LABEL: Record<Member["status"], { icon: string; text: string; color: string; bg: string }> = {
  ok: { icon: "🟢", text: "元気", color: "#1a5c2e", bg: "#e8f5e9" },
  caution: { icon: "🟡", text: "注意", color: "#8a6d00", bg: "#fff8e1" },
  alert: { icon: "🔴", text: "要確認", color: "#c0392b", bg: "#fdecea" },
  none: { icon: "⚪", text: "記録なし", color: "#777", bg: "#f0f0f0" },
};

export default function Admin() {
  const [password, setPassword] = useState("");
  const [data, setData] = useState<AdminData | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<number | null>(null);
const dataRef = useRef<AdminData | null>(null);
  dataRef.current = data;

  // ログイン後、30秒ごとに自動更新
  useEffect(() => {
    if (!data) return;
    const timer = setInterval(() => {
      if (dataRef.current) {
        fetch("/api/admin-data", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ password }),
        })
          .then((res) => (res.ok ? res.json() : null))
          .then((fresh) => {
            if (fresh) setData(fresh);
          })
          .catch(() => {});
      }
    }, 30000);
    return () => clearInterval(timer);
  }, [data, password]);
  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/admin-data", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password }),
      });
      if (res.status === 401) {
        setError("パスワードが違います");
        return;
      }
      if (!res.ok) {
        setError("データの取得に失敗しました");
        return;
      }
      setData(await res.json());
    } catch {
      setError("通信エラーが発生しました");
    } finally {
      setLoading(false);
    }
  };

  const fmtTime = (iso: string | null) => {
    if (!iso) return "—";
    return new Date(iso).toLocaleString("ja-JP", {
      month: "numeric",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      timeZone: "Asia/Tokyo",
    });
  };

  // --- ログイン画面 ---
  if (!data) {
    return (
      <div style={styles.loginContainer}>
        <div style={styles.loginCard}>
          <span role="img" aria-label="見守りくん" style={{ fontSize: 48 }}>🏠</span>
          <h1 style={styles.loginTitle}>見守りくん 管理</h1>
          <p style={{ color: "#888", fontSize: 14, marginBottom: 24 }}>
            管理者パスワードを入力してください
          </p>
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && password && load()}
            placeholder="パスワード"
            style={styles.passwordInput}
          />
          <button
            onClick={load}
            disabled={loading || !password}
            style={{ ...styles.loginButton, opacity: loading || !password ? 0.6 : 1 }}
          >
            {loading ? "確認中..." : "ログイン"}
          </button>
          {error && <div style={styles.errorBox}>⚠️ {error}</div>}
        </div>
      </div>
    );
  }

  // --- ダッシュボード本体 ---
  const { summary, members, recentAlerts } = data;
  return (
    <div style={styles.container}>
      <div style={styles.header}>
        <h1 style={{ ...styles.title, display: "flex", alignItems: "center", gap: 8 }}>
          <span aria-hidden="true">🏠</span>
          見守りくん ダッシュボード
        </h1>
        <button onClick={load} style={styles.reloadButton} disabled={loading}>
          {loading ? "更新中..." : "🔄 更新"}
        </button>
      </div>

      {/* サマリーカード */}
      <div style={styles.summaryGrid}>
        <SummaryCard label="登録ユーザー" value={summary.totalUsers} unit="人" />
        <SummaryCard label="見守り中" value={summary.watchedCount} unit="人" />
        <SummaryCard label="今日のチェックイン" value={summary.todayCheckins} unit="件" />
        <SummaryCard
          label="要確認"
          value={summary.alertCount}
          unit="人"
          highlight={summary.alertCount > 0}
        />
      </div>

      {/* 安否一覧 */}
      <div style={styles.section}>
        <h2 style={styles.sectionTitle}>安否状況（タップで履歴表示）</h2>
        <div style={styles.tableCard}>
          {members.length === 0 ? (
            <div style={styles.empty}>見守り対象者がまだいません</div>
          ) : (
            members.map((m, i) => {
              const s = STATUS_LABEL[m.status];
              const isOpen = expanded === i;
              return (
                <div key={i} style={{ borderBottom: i === members.length - 1 ? "none" : "1px solid #eee" }}>
                  <div
                    style={{ ...styles.memberRow, cursor: "pointer", background: isOpen ? "#fafafa" : "transparent" }}
                    onClick={() => setExpanded(isOpen ? null : i)}
                  >
                    <div style={{ ...styles.statusBadge, background: s.bg, color: s.color }}>
                      {s.icon} {s.text}
                    </div>
                    <div style={styles.memberName}>{m.name}</div>
                    <div style={styles.memberDetail}>
                      最終: {fmtTime(m.lastCheckin)}
                      {m.elapsedHours !== null && (
                        <span style={{ color: "#999" }}>（{m.elapsedHours}時間前 / 設定{m.intervalHours}h）</span>
                      )}
                    </div>
                    <div style={{ marginLeft: "auto", color: "#bbb", fontSize: 13 }}>
                      {isOpen ? "▲" : "▼"}
                    </div>
                  </div>
                  {isOpen && (
                    <div style={styles.historyBox}>
                      <div style={{ fontSize: 13, fontWeight: 700, color: "#666", marginBottom: 8 }}>
                        チェックイン履歴（直近{m.recentCheckins.length}件）
                      </div>
                      {m.recentCheckins.length === 0 ? (
                        <div style={{ color: "#999", fontSize: 13 }}>記録がありません</div>
                      ) : (
                        m.recentCheckins.map((t, j) => (
                          <div key={j} style={styles.historyItem}>
                            <span style={{ color: "#1a5c2e" }}>✓</span> {fmtTime(t)}
                          </div>
                        ))
                      )}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      </div>

      {/* アラート履歴 */}
      <div style={styles.section}>
        <h2 style={styles.sectionTitle}>アラート送信履歴（直近10件）</h2>
        <div style={styles.tableCard}>
          {recentAlerts.length === 0 ? (
            <div style={styles.empty}>アラート送信履歴はありません</div>
          ) : (
            recentAlerts.map((a, i) => (
              <div key={i} style={{ ...styles.alertRow, borderBottom: i === recentAlerts.length - 1 ? "none" : "1px solid #eee" }}>
                <span>⚠️ {fmtTime(a.sent_at)}</span>
                <span style={{ color: "#999", fontSize: 13 }}>閾値 {a.interval_hours}h 超過</span>
              </div>
            ))
          )}
        </div>
      </div>

      <div style={styles.footer}>見守りくん 管理ダッシュボード</div>
    </div>
  );
}

function SummaryCard({ label, value, unit, highlight }: { label: string; value: number; unit: string; highlight?: boolean }) {
  return (
    <div style={{ ...styles.summaryCard, ...(highlight ? { background: "#fdecea", border: "2px solid #c0392b" } : {}) }}>
      <div style={{ color: highlight ? "#c0392b" : "#888", fontSize: 13, fontWeight: 600 }}>{label}</div>
      <div style={{ fontSize: 36, fontWeight: 800, color: highlight ? "#c0392b" : "#333" }}>
        {value}
        <span style={{ fontSize: 16, fontWeight: 600, marginLeft: 2 }}>{unit}</span>
      </div>
    </div>
  );
}

const styles: Record<string, CSSProperties> = {
  loginContainer: {
    minHeight: "100vh",
    background: "linear-gradient(160deg, #1a5c2e 0%, #2e7d46 100%)",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    padding: 24,
  },
  loginCard: {
    background: "#fff",
    borderRadius: 24,
    padding: 36,
    maxWidth: 380,
    width: "100%",
    textAlign: "center",
    boxShadow: "0 8px 40px rgba(0,0,0,0.2)",
  },
  loginTitle: { fontSize: 22, fontWeight: 800, color: "#333", margin: "0 0 4px 0" },
  passwordInput: {
    width: "100%",
    padding: 14,
    fontSize: 16,
    border: "2px solid #ddd",
    borderRadius: 12,
    outline: "none",
    boxSizing: "border-box",
    marginBottom: 14,
  },
  loginButton: {
    width: "100%",
    padding: 14,
    borderRadius: 12,
    border: "none",
    background: "#1a5c2e",
    color: "#fff",
    fontSize: 16,
    fontWeight: 700,
    cursor: "pointer",
  },
  errorBox: {
    marginTop: 14,
    padding: "10px 14px",
    borderRadius: 10,
    background: "#fdecea",
    color: "#c0392b",
    fontSize: 14,
    fontWeight: 600,
  },
  container: {
    minHeight: "100vh",
    background: "#f5f5f3",
    padding: "24px 16px 40px",
    maxWidth: 720,
    margin: "0 auto",
    fontFamily: "-apple-system, BlinkMacSystemFont, 'Hiragino Kaku Gothic ProN', sans-serif",
  },
  header: { display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 20 },
  title: { fontSize: 20, fontWeight: 800, color: "#333", margin: 0 },
  reloadButton: {
    padding: "8px 16px",
    borderRadius: 10,
    border: "1px solid #ddd",
    background: "#fff",
    fontSize: 14,
    cursor: "pointer",
  },
  summaryGrid: { display: "grid", gridTemplateColumns: "repeat(2, 1fr)", gap: 12, marginBottom: 24 },
  summaryCard: {
    background: "#fff",
    borderRadius: 16,
    padding: "16px 18px",
    boxShadow: "0 2px 12px rgba(0,0,0,0.06)",
  },
  section: { marginBottom: 24 },
  sectionTitle: { fontSize: 16, fontWeight: 700, color: "#555", margin: "0 0 10px 4px" },
  tableCard: { background: "#fff", borderRadius: 16, boxShadow: "0 2px 12px rgba(0,0,0,0.06)", overflow: "hidden" },
  memberRow: { display: "flex", alignItems: "center", gap: 12, padding: "14px 16px", flexWrap: "wrap" },
  statusBadge: { padding: "4px 10px", borderRadius: 999, fontSize: 13, fontWeight: 700, flexShrink: 0 },
  memberName: { fontSize: 15, fontWeight: 700, color: "#333", flexShrink: 0 },
  memberDetail: { fontSize: 13, color: "#666" },
  historyBox: { padding: "12px 16px 16px 16px", background: "#fafafa" },
  historyItem: { fontSize: 13, color: "#444", padding: "4px 0" },
  alertRow: { display: "flex", justifyContent: "space-between", alignItems: "center", padding: "12px 16px", fontSize: 14, color: "#333" },
  empty: { padding: 24, textAlign: "center", color: "#999", fontSize: 14 },
  footer: { textAlign: "center", color: "#bbb", fontSize: 12, marginTop: 8 },
};
