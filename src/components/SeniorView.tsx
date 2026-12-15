import { useState, useEffect, CSSProperties } from "react";
import { formatTime, formatDate, getElapsedText } from "@/lib/utils";
import { useMimamori } from "@/lib/useMimamori";

type Props = {
  lastPressed: string | null;
  history: { time: string }[];
  displayName: string;
  seniorUserId: string;
  accessToken: string;
  onPress: () => Promise<boolean>;
  onSwitchView: () => void;
  onOpenPairing: () => void;
  onOpenSnow: () => void; // ← 追加：雪害報告画面を開く
  hasFamilyLink: boolean;
};

export default function SeniorView({
  lastPressed,
  history,
  displayName,
  seniorUserId,
  accessToken,
  onPress,
  onSwitchView,
  onOpenPairing,
  onOpenSnow,
  hasFamilyLink,
}: Props) {
  const [pressing, setPressing] = useState(false);
  const [ripple, setRipple] = useState(false);
  const [showSuccess, setShowSuccess] = useState(false);
  const [now, setNow] = useState(new Date());

  // 危機モード監視＋体調不良/無事ボタンのロジック（連打阻止込み）
  const { crisis, sending, message, press } = useMimamori(seniorUserId, displayName, accessToken);

  // 現在時刻を毎分更新
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 60000);
    return () => clearInterval(timer);
  }, []);

  const elapsed = lastPressed
    ? Date.now() - new Date(lastPressed).getTime()
    : null;

  const handlePress = async () => {
    if (pressing) return;
    setPressing(true);
    setRipple(true);

    await new Promise((resolve) => setTimeout(resolve, 200));
    const ok = await onPress();
    setPressing(false);
    setTimeout(() => setRipple(false), 600);
    if (ok) {
      setShowSuccess(true);
      setTimeout(() => setShowSuccess(false), 3000);
    }
  };

  return (
    <div
      style={{
        ...styles.container,
        background: crisis.active
          ? "linear-gradient(160deg, #8a1c1c 0%, #b00020 40%, #c62828 70%, #8a1c1c 100%)"
          : styles.container.background,
      }}
    >
      {/* 背景装飾 */}
      <div style={styles.bgCircle1} />
      <div style={styles.bgCircle2} />

      {/* 危機モードバナー */}
      {crisis.active && (
        <div style={styles.crisisBanner}>
          <div style={{ fontSize: 28, marginBottom: 4 }}>🚨</div>
          <div style={styles.crisisTitle}>
            {crisis.label ?? "災害発生"}
            {crisis.region ? `（${crisis.region}）` : ""}
          </div>
          <div style={styles.crisisSub}>
            下の大きいボタンで「無事」を知らせてください
          </div>
        </div>
      )}

      {/* ヘッダー */}
      <div style={styles.header}>
        <div style={{ fontSize: 48 }}>🏠</div>
        <h1 style={styles.title}>見守りくん</h1>
        <p style={styles.greeting}>{displayName}さん、こんにちは</p>
      </div>

      {/* 日時表示 */}
      <div style={styles.dateBox}>
        <div style={{ color: "#fff", fontSize: 14, opacity: 0.8 }}>
          {formatDate(now)}
        </div>
        <div style={styles.clock}>
          {now.toLocaleTimeString("ja-JP", {
            hour: "2-digit",
            minute: "2-digit",
          })}
        </div>
      </div>

      {/* 家族未連携の場合の案内 */}
      {!hasFamilyLink && !crisis.active && (
        <button onClick={onOpenPairing} style={styles.pairingBanner}>
          🔗 家族とつながる（タップして設定）
        </button>
      )}

      {crisis.active ? (
        /* ===== 危機モード：無事ですボタンを最優先で大きく ===== */
        <div style={{ position: "relative", marginBottom: 28 }}>
          <button
            onClick={() => press("safety")}
            disabled={sending === "safety"}
            style={{
              ...styles.mainButton,
              background: "linear-gradient(145deg, #2da84e, #1b7f3b)",
              boxShadow:
                "0 8px 40px rgba(27,127,59,0.5), 0 4px 12px rgba(0,0,0,0.15)",
              opacity: sending === "safety" ? 0.7 : 1,
            }}
          >
            <span style={{ fontSize: 44, marginBottom: 4 }}>🙆</span>
            <span style={styles.buttonText}>
              {sending === "safety" ? "送信中…" : "無事です"}
            </span>
          </button>
        </div>
      ) : (
        /* ===== 平常時：元気です（大）＋ 体調がよくない ＋ 雪で困っています ===== */
        <>
          <div style={{ position: "relative", marginBottom: 18 }}>
            {ripple && <div style={styles.ripple} />}
            <button
              onClick={handlePress}
              style={{
                ...styles.mainButton,
                background: pressing
                  ? "linear-gradient(145deg, #ff6b35, #e55a2b)"
                  : "linear-gradient(145deg, #ff8c42, #ff6b35)",
                boxShadow: pressing
                  ? "0 4px 20px rgba(255,107,53,0.4), inset 0 2px 4px rgba(0,0,0,0.1)"
                  : "0 8px 40px rgba(255,107,53,0.5), 0 4px 12px rgba(0,0,0,0.15)",
                transform: pressing ? "scale(0.95)" : "scale(1)",
              }}
            >
              <span style={{ fontSize: 44, marginBottom: 4 }}>😊</span>
              <span style={styles.buttonText}>元気です</span>
            </button>
          </div>

          {/* 体調がよくないボタン */}
          <button
            onClick={() => press("unwell")}
            disabled={sending === "unwell"}
            style={{
              ...styles.unwellButton,
              opacity: sending === "unwell" ? 0.7 : 1,
            }}
          >
            <span style={{ fontSize: 24, marginRight: 8 }}>🤒</span>
            {sending === "unwell" ? "送信中…" : "体調がよくない"}
          </button>

          {/* 雪で困っていますボタン（寒冷地仕様） */}
          <button onClick={onOpenSnow} style={styles.snowButton}>
            <span style={{ fontSize: 24, marginRight: 8 }}>❄️</span>
            雪で困っています
          </button>
        </>
      )}

      {/* useMimamori の状態メッセージ（体調不良/無事/連打ガード） */}
      {message && <div style={styles.mimamoriMsg}>{message}</div>}

      {/* 成功メッセージ（元気です用） */}
      {showSuccess && !crisis.active && (
        <div style={styles.successCard}>
          <div style={{ fontSize: 32, marginBottom: 4 }}>✅</div>
          <div style={styles.successTitle}>送信しました！</div>
          <div style={styles.successSub}>
            {hasFamilyLink
              ? "ご家族に「元気です」が届きました"
              : "記録しました（家族を登録すると通知が届きます）"}
          </div>
        </div>
      )}

      {/* 最終押下情報（平常時のみ） */}
      {!crisis.active && (
        <div style={styles.lastPressedBox}>
          <div
            style={{
              color: "rgba(255,255,255,0.7)",
              fontSize: 13,
              marginBottom: 4,
            }}
          >
            前回の「元気です」
          </div>
          <div style={{ color: "#fff", fontSize: 22, fontWeight: 700 }}>
            {lastPressed
              ? `${formatTime(lastPressed)}（${getElapsedText(elapsed!)}）`
              : "まだ押されていません"}
          </div>
        </div>
      )}

      {/* 直近の記録（平常時のみ） */}
      {!crisis.active && history.length > 0 && (
        <div style={{ marginTop: 20, width: "100%", maxWidth: 320 }}>
          <div
            style={{
              color: "rgba(255,255,255,0.7)",
              fontSize: 13,
              marginBottom: 8,
              textAlign: "center",
            }}
          >
            直近の記録
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            {history
              .slice(-5)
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
        </div>
      )}

      {/* 下部ボタン */}
      <div
        style={{
          display: "flex",
          gap: 8,
          marginTop: 28,
          flexWrap: "wrap",
          justifyContent: "center",
        }}
      >
        <button onClick={onOpenPairing} style={styles.switchButton}>
          🔗 家族設定
        </button>
        <button onClick={onSwitchView} style={styles.switchButton}>
          👨‍👩‍👧 家族画面
        </button>
      </div>
    </div>
  );
}

// ── スタイル ──
const styles: Record<string, CSSProperties> = {
  container: {
    minHeight: "100vh",
    background:
      "linear-gradient(160deg, #1a5c2e 0%, #2d8a4e 30%, #3da863 60%, #2d8a4e 100%)",
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "center",
    padding: 24,
    position: "relative",
    overflow: "hidden",
  },
  bgCircle1: {
    position: "absolute",
    top: -80,
    right: -80,
    width: 260,
    height: 260,
    borderRadius: "50%",
    background: "rgba(255,255,255,0.06)",
  },
  bgCircle2: {
    position: "absolute",
    bottom: -60,
    left: -60,
    width: 200,
    height: 200,
    borderRadius: "50%",
    background: "rgba(255,255,255,0.04)",
  },
  crisisBanner: {
    width: "100%",
    maxWidth: 340,
    background: "rgba(255,255,255,0.95)",
    borderRadius: 16,
    padding: "14px 20px",
    marginBottom: 18,
    textAlign: "center",
    boxShadow: "0 8px 30px rgba(0,0,0,0.25)",
    position: "relative",
    zIndex: 1,
  },
  crisisTitle: {
    color: "#b00020",
    fontSize: 22,
    fontWeight: 800,
  },
  crisisSub: {
    color: "#444",
    fontSize: 14,
    marginTop: 4,
  },
  header: {
    textAlign: "center",
    marginBottom: 12,
    position: "relative",
    zIndex: 1,
  },
  title: {
    color: "#fff",
    fontSize: 36,
    fontWeight: 800,
    margin: 0,
    letterSpacing: 2,
    textShadow: "0 2px 12px rgba(0,0,0,0.2)",
  },
  greeting: {
    color: "rgba(255,255,255,0.8)",
    fontSize: 16,
    marginTop: 6,
  },
  dateBox: {
    background: "rgba(255,255,255,0.12)",
    borderRadius: 16,
    padding: "12px 28px",
    marginBottom: 20,
    backdropFilter: "blur(10px)",
    textAlign: "center",
  },
  clock: {
    color: "#fff",
    fontSize: 36,
    fontWeight: 800,
    letterSpacing: 2,
  },
  pairingBanner: {
    width: "100%",
    maxWidth: 320,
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
  ripple: {
    position: "absolute",
    top: "50%",
    left: "50%",
    transform: "translate(-50%, -50%)",
    width: 300,
    height: 300,
    borderRadius: "50%",
    border: "3px solid rgba(255,255,255,0.4)",
    animation: "rippleOut 1s ease-out forwards",
  },
  mainButton: {
    width: 220,
    height: 220,
    borderRadius: "50%",
    border: "none",
    cursor: "pointer",
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "center",
    transition: "all 0.2s ease",
    position: "relative",
    zIndex: 2,
  },
  buttonText: {
    color: "#fff",
    fontSize: 32,
    fontWeight: 800,
    letterSpacing: 3,
    textShadow: "0 2px 8px rgba(0,0,0,0.2)",
  },
  unwellButton: {
    width: "100%",
    maxWidth: 320,
    padding: "16px 20px",
    marginBottom: 8,
    background: "rgba(255,255,255,0.95)",
    border: "3px solid #d84315",
    borderRadius: 18,
    color: "#c0392b",
    fontSize: 22,
    fontWeight: 800,
    cursor: "pointer",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    boxShadow: "0 4px 16px rgba(0,0,0,0.12)",
    position: "relative",
    zIndex: 2,
  },
  snowButton: {
    width: "100%",
    maxWidth: 320,
    padding: "16px 20px",
    marginBottom: 8,
    background: "rgba(255,255,255,0.95)",
    border: "3px solid #1b5e8a",
    borderRadius: 18,
    color: "#16344f",
    fontSize: 22,
    fontWeight: 800,
    cursor: "pointer",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    boxShadow: "0 4px 16px rgba(0,0,0,0.12)",
    position: "relative",
    zIndex: 2,
  },
  mimamoriMsg: {
    background: "rgba(255,255,255,0.95)",
    color: "#1a5c2e",
    borderRadius: 14,
    padding: "12px 20px",
    marginBottom: 14,
    fontSize: 17,
    fontWeight: 700,
    textAlign: "center",
    maxWidth: 320,
    boxShadow: "0 4px 16px rgba(0,0,0,0.12)",
  },
  successCard: {
    background: "rgba(255,255,255,0.95)",
    borderRadius: 20,
    padding: "18px 32px",
    marginBottom: 16,
    boxShadow: "0 8px 30px rgba(0,0,0,0.15)",
    animation: "slideUp 0.4s ease-out",
    textAlign: "center",
  },
  successTitle: {
    color: "#1a5c2e",
    fontSize: 20,
    fontWeight: 700,
  },
  successSub: {
    color: "#666",
    fontSize: 14,
    marginTop: 4,
  },
  lastPressedBox: {
    background: "rgba(255,255,255,0.1)",
    borderRadius: 16,
    padding: "16px 24px",
    width: "100%",
    maxWidth: 320,
    backdropFilter: "blur(10px)",
    textAlign: "center",
  },
  historyItem: {
    background: "rgba(255,255,255,0.08)",
    borderRadius: 10,
    padding: "10px 16px",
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
