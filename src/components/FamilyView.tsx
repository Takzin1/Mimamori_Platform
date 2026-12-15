import { CSSProperties } from "react";
import { formatTime, formatDate, getElapsedText } from "@/lib/utils";

type Props = {
  lastPressed: string | null;
  history: { time: string }[];
  alertIntervalHours: number;
  seniorName: string;
  onSetAlertInterval: (hours: number) => void;
  onSwitchView: () => void;
  onOpenPairing: () => void;
  hasFamilyLink: boolean;
};

export default function FamilyView({
  lastPressed,
  history,
  alertIntervalHours,
  seniorName,
  onSetAlertInterval,
  onSwitchView,
  onOpenPairing,
  hasFamilyLink,
}: Props) {
  const elapsed = lastPressed
    ? Date.now() - new Date(lastPressed).getTime()
    : null;
  const isAlert = elapsed !== null && elapsed > alertIntervalHours * 3600000;

  return (
    <div
      style={{
        ...styles.container,
        background: isAlert
          ? "linear-gradient(160deg, #8b1a1a 0%, #c0392b 40%, #e74c3c 100%)"
          : "linear-gradient(160deg, #1a3a5c 0%, #2c5f8a 30%, #3a7cbd 60%, #2c5f8a 100%)",
      }}
    >
      <div style={styles.bgCircle} />

      {/* ヘッダー */}
      <div style={styles.header}>
        <div style={{ fontSize: 36, marginBottom: 4 }}>👨‍👩‍👧</div>
        <h1 style={styles.title}>見守りくん</h1>
        <p style={styles.subtitle}>家族見守りダッシュボード</p>
      </div>

      {/* 家族未連携の場合の案内 */}
      {!hasFamilyLink && (
        <button onClick={onOpenPairing} style={styles.pairingBanner}>
          🔗 見守る相手を登録する（タップして設定）
        </button>
      )}

      {/* ステータスカード */}
      <div
        style={{
          ...styles.statusCard,
          boxShadow: isAlert
            ? "0 8px 40px rgba(231,76,60,0.4)"
            : "0 8px 40px rgba(0,0,0,0.15)",
        }}
      >
        {isAlert ? (
          <>
            <div style={{ fontSize: 56, marginBottom: 8, animation: "pulse 1.5s infinite" }}>
              ⚠️
            </div>
            <div style={{ color: "#c0392b", fontSize: 24, fontWeight: 800, marginBottom: 8 }}>
              確認が必要です
            </div>
            <div style={{ color: "#666", fontSize: 16, lineHeight: 1.6 }}>
              <strong>{alertIntervalHours}時間以上</strong>
              {seniorName ? `${seniorName}さんから` : ""}「元気です」が
              <br />
              押されていません。
            </div>
            <div style={styles.callPrompt}>📞 お電話で確認をおすすめします</div>
          </>
        ) : (
          <>
            <div style={{ fontSize: 56, marginBottom: 8 }}>💚</div>
            <div style={{ color: "#1a5c2e", fontSize: 24, fontWeight: 800, marginBottom: 8 }}>
              元気です！
            </div>
            <div style={{ color: "#666", fontSize: 16 }}>
              {seniorName ? `${seniorName}さんの` : ""}安否確認が取れています
            </div>
          </>
        )}

        <div style={styles.lastCheckSection}>
          <div style={{ color: "#999", fontSize: 13 }}>最終確認</div>
          <div style={{ color: "#333", fontSize: 28, fontWeight: 700, marginTop: 4 }}>
            {lastPressed ? formatTime(lastPressed) : "--:--"}
          </div>
          <div style={{ color: "#888", fontSize: 14, marginTop: 2 }}>
            {lastPressed
              ? `${formatDate(lastPressed)} （${getElapsedText(elapsed!)}）`
              : "まだ記録がありません"}
          </div>
        </div>
      </div>

      {/* 通知設定 */}
      <div style={styles.settingsCard}>
        <div style={{ color: "#fff", fontSize: 16, fontWeight: 700, marginBottom: 12 }}>
          ⏰ 通知設定
        </div>
        <div style={{ color: "rgba(255,255,255,0.7)", fontSize: 13, marginBottom: 12 }}>
          「元気です」が押されない場合の警告時間
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          {[6, 12, 24].map((h) => (
            <button
              key={h}
              onClick={() => onSetAlertInterval(h)}
              style={{
                flex: 1,
                padding: "12px 8px",
                borderRadius: 12,
                border:
                  alertIntervalHours === h
                    ? "2px solid #fff"
                    : "2px solid rgba(255,255,255,0.2)",
                background:
                  alertIntervalHours === h
                    ? "rgba(255,255,255,0.25)"
                    : "rgba(255,255,255,0.08)",
                color: "#fff",
                fontSize: 16,
                fontWeight: 700,
                cursor: "pointer",
                transition: "all 0.2s",
              }}
            >
              {h}時間
            </button>
          ))}
        </div>
      </div>

      {/* 履歴 */}
      <div style={styles.settingsCard}>
        <div style={{ color: "#fff", fontSize: 16, fontWeight: 700, marginBottom: 12 }}>
          📋 直近の記録
        </div>
        {history.length > 0 ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            {history
              .slice(-10)
              .reverse()
              .map((entry, i) => (
                <div key={i} style={styles.historyItem}>
                  <span style={{ color: "rgba(255,255,255,0.6)", fontSize: 13 }}>
                    {formatDate(entry.time)}
                  </span>
                  <span style={{ color: "#fff", fontSize: 15, fontWeight: 600 }}>
                    {formatTime(entry.time)} ✅
                  </span>
                </div>
              ))}
          </div>
        ) : (
          <div
            style={{
              color: "rgba(255,255,255,0.5)",
              fontSize: 14,
              textAlign: "center",
              padding: 20,
            }}
          >
            まだ記録がありません
          </div>
        )}
      </div>

      {/* 週間チャート */}
      <div style={{ ...styles.settingsCard, textAlign: "center" }}>
        <div style={{ color: "#fff", fontSize: 16, fontWeight: 700, marginBottom: 8 }}>
          📊 今週の記録
        </div>
        <WeeklyChart history={history} />
      </div>

      {/* 下部ボタン */}
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", justifyContent: "center", marginBottom: 40 }}>
        <button onClick={onOpenPairing} style={styles.switchButton}>
          🔗 家族設定
        </button>
        <button onClick={onSwitchView} style={styles.switchButton}>
          🏠 高齢者画面
        </button>
      </div>
    </div>
  );
}

// ── 週間チャート ──
function WeeklyChart({ history }: { history: { time: string }[] }) {
  const days = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date();
    d.setDate(d.getDate() - i);
    const dayStr = d.toLocaleDateString("ja-JP", { weekday: "short" });
    const dateStr = d.toISOString().split("T")[0];
    const count = history.filter((h) => {
      return new Date(h.time).toISOString().split("T")[0] === dateStr;
    }).length;
    days.push({ day: dayStr, count, isToday: i === 0 });
  }
  const maxCount = Math.max(...days.map((d) => d.count), 1);

  return (
    <div
      style={{
        display: "flex",
        justifyContent: "center",
        gap: 8,
        alignItems: "flex-end",
        height: 100,
      }}
    >
      {days.map((d, i) => (
        <div
          key={i}
          style={{
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            gap: 4,
          }}
        >
          <div style={{ color: "rgba(255,255,255,0.9)", fontSize: 11, fontWeight: 600 }}>
            {d.count > 0 ? d.count : ""}
          </div>
          <div
            style={{
              width: 28,
              height: Math.max((d.count / maxCount) * 60, 4),
              background:
                d.count > 0
                  ? d.isToday
                    ? "#4ade80"
                    : "rgba(255,255,255,0.5)"
                  : "rgba(255,255,255,0.15)",
              borderRadius: 6,
              transition: "height 0.3s ease",
            }}
          />
          <div
            style={{
              color: d.isToday ? "#4ade80" : "rgba(255,255,255,0.5)",
              fontSize: 12,
              fontWeight: d.isToday ? 700 : 400,
            }}
          >
            {d.day}
          </div>
        </div>
      ))}
    </div>
  );
}

// ── スタイル ──
const styles: Record<string, CSSProperties> = {
  container: {
    minHeight: "100vh",
    padding: 24,
    position: "relative",
    overflow: "hidden",
    transition: "background 1s ease",
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
  },
  bgCircle: {
    position: "absolute",
    top: -80,
    right: -80,
    width: 260,
    height: 260,
    borderRadius: "50%",
    background: "rgba(255,255,255,0.05)",
  },
  header: {
    textAlign: "center",
    marginBottom: 24,
  },
  title: {
    color: "#fff",
    fontSize: 28,
    fontWeight: 800,
    margin: 0,
    letterSpacing: 1,
  },
  subtitle: {
    color: "rgba(255,255,255,0.7)",
    fontSize: 14,
    marginTop: 4,
  },
  pairingBanner: {
    width: "100%",
    maxWidth: 400,
    padding: "14px 20px",
    marginBottom: 20,
    background: "rgba(255,255,255,0.2)",
    border: "2px dashed rgba(255,255,255,0.5)",
    borderRadius: 16,
    color: "#fff",
    fontSize: 16,
    fontWeight: 600,
    cursor: "pointer",
    animation: "pulse 3s infinite",
  },
  statusCard: {
    background: "rgba(255,255,255,0.95)",
    borderRadius: 24,
    padding: 28,
    maxWidth: 400,
    width: "100%",
    marginBottom: 20,
    textAlign: "center",
  },
  callPrompt: {
    marginTop: 16,
    background: "#fef2f0",
    borderRadius: 12,
    padding: 12,
    color: "#c0392b",
    fontSize: 14,
  },
  lastCheckSection: {
    marginTop: 20,
    paddingTop: 20,
    borderTop: "1px solid #eee",
  },
  settingsCard: {
    background: "rgba(255,255,255,0.12)",
    borderRadius: 20,
    padding: 20,
    maxWidth: 400,
    width: "100%",
    marginBottom: 20,
    backdropFilter: "blur(10px)",
  },
  historyItem: {
    background: "rgba(255,255,255,0.08)",
    borderRadius: 10,
    padding: "10px 14px",
    display: "flex",
    justifyContent: "space-between",
    alignItems: "center",
  },
  switchButton: {
    background: "rgba(255,255,255,0.15)",
    border: "1px solid rgba(255,255,255,0.25)",
    borderRadius: 12,
    padding: "12px 20px",
    color: "#fff",
    fontSize: 15,
    cursor: "pointer",
    backdropFilter: "blur(10px)",
  },
};
