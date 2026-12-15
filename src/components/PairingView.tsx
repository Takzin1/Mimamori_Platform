import { useState, CSSProperties } from "react";

type Props = {
  userId: string;
  accessToken: string;
  role: "senior" | "family";
  onComplete: () => void;
  onBack: () => void;
};

export default function PairingView({ userId, accessToken, role, onComplete, onBack }: Props) {
  const [tab, setTab] = useState<"senior" | "family">(role);
  const [inviteCode, setInviteCode] = useState<string | null>(null);
  const [inputCode, setInputCode] = useState("");
  const [isComposing, setIsComposing] = useState(false);
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState<{ type: "success" | "error"; text: string } | null>(null);

  // 招待コード発行（高齢者側）
  const handleCreateCode = async () => {
    setLoading(true);
    setMessage(null);
    try {
      const res = await fetch("/api/pair", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({ seniorUserId: userId }),
      });
      const data = await res.json();
      if (res.ok && data.code) {
        setInviteCode(data.code);
      } else {
        setMessage({ type: "error", text: data.error || "コードの発行に失敗しました" });
      }
    } catch {
      setMessage({ type: "error", text: "通信エラーが発生しました" });
    } finally {
      setLoading(false);
    }
  };

  // コード入力でペアリング（家族側）
  const handleAcceptCode = async () => {
    if (inputCode.length < 6) {
      setMessage({ type: "error", text: "6桁のコードを入力してください" });
      return;
    }
    setLoading(true);
    setMessage(null);
    try {
      const res = await fetch("/api/pair", {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({ code: inputCode, familyUserId: userId }),
      });
      const data = await res.json();
      if (res.ok) {
        setMessage({ type: "success", text: "ペアリング完了！家族として登録されました" });
        setTimeout(() => onComplete(), 2000);
      } else {
        setMessage({ type: "error", text: data.error || "ペアリングに失敗しました" });
      }
    } catch {
      setMessage({ type: "error", text: "通信エラーが発生しました" });
    } finally {
      setLoading(false);
    }
  };

  return (
    <div style={styles.container}>
      <div style={styles.bgCircle1} />
      <div style={styles.bgCircle2} />

      {/* ヘッダー */}
      <div style={styles.header}>
        <div style={{ fontSize: 40, marginBottom: 4 }}>🔗</div>
        <h1 style={styles.title}>家族をつなぐ</h1>
        <p style={styles.subtitle}>招待コードで高齢者と家族をペアリング</p>
      </div>

      {/* タブ切替 */}
      <div style={styles.tabContainer}>
        <button
          onClick={() => { setTab("senior"); setMessage(null); }}
          style={{
            ...styles.tab,
            background: tab === "senior" ? "rgba(255,255,255,0.25)" : "transparent",
            borderBottom: tab === "senior" ? "3px solid #fff" : "3px solid transparent",
          }}
        >
          🏠 見守られる側
        </button>
        <button
          onClick={() => { setTab("family"); setMessage(null); }}
          style={{
            ...styles.tab,
            background: tab === "family" ? "rgba(255,255,255,0.25)" : "transparent",
            borderBottom: tab === "family" ? "3px solid #fff" : "3px solid transparent",
          }}
        >
          👨‍👩‍👧 見守る側
        </button>
      </div>

      {/* メインカード */}
      <div style={styles.card}>
        {tab === "senior" ? (
          <>
            <div style={{ fontSize: 48, marginBottom: 12 }}>🏠</div>
            <h2 style={styles.cardTitle}>招待コードを発行する</h2>
            <p style={styles.cardDesc}>
              ボタンを押すと6桁のコードが表示されます。
              このコードを家族に伝えてください。
            </p>

            {!inviteCode ? (
              <button
                onClick={handleCreateCode}
                disabled={loading}
                style={{
                  ...styles.actionButton,
                  opacity: loading ? 0.6 : 1,
                }}
              >
                {loading ? "発行中..." : "コードを発行する"}
              </button>
            ) : (
              <div style={styles.codeDisplay}>
                <div style={{ color: "#666", fontSize: 14, marginBottom: 8 }}>
                  あなたの招待コード
                </div>
                <div style={styles.codeText}>{inviteCode}</div>
                <div style={{ color: "#999", fontSize: 13, marginTop: 8 }}>
                  24時間有効です。家族にこのコードを伝えてください。
                </div>
              </div>
            )}
          </>
        ) : (
          <>
            <div style={{ fontSize: 48, marginBottom: 12 }}>👨‍👩‍👧</div>
            <h2 style={styles.cardTitle}>招待コードを入力する</h2>
            <p style={styles.cardDesc}>
              見守りたい方から受け取った
              6桁のコードを入力してください。
            </p>

            <div style={styles.inputContainer}>
            <input
                type="text"
                maxLength={6}
                value={inputCode}
                autoComplete="one-time-code"
                autoCorrect="off"
                autoCapitalize="characters"
                onCompositionStart={() => setIsComposing(true)}
                onCompositionEnd={(e) => {
                  setIsComposing(false);
                  setInputCode(
                    e.currentTarget.value
                      .toUpperCase()
                      .replace(/[^A-Z0-9]/g, "")
                      .slice(0, 6)
                  );
                }}
                onChange={(e) => {
                  if (isComposing) {
                    setInputCode(e.target.value);
                  } else {
                    setInputCode(
                      e.target.value
                        .toUpperCase()
                        .replace(/[^A-Z0-9]/g, "")
                        .slice(0, 6)
                    );
                  }
                }}
                placeholder="6桁のコード"
                style={styles.codeInput}
              />
              <button
                onClick={handleAcceptCode}
                disabled={loading || inputCode.length < 6}
                style={{
                  ...styles.actionButton,
                  opacity: loading || inputCode.length < 6 ? 0.6 : 1,
                  marginTop: 16,
                }}
              >
                {loading ? "登録中..." : "登録する"}
              </button>
            </div>
          </>
        )}

        {/* メッセージ表示 */}
        {message && (
          <div
            style={{
              ...styles.messageBox,
              background: message.type === "success" ? "#e8f5e9" : "#fef2f0",
              color: message.type === "success" ? "#1a5c2e" : "#c0392b",
            }}
          >
            {message.type === "success" ? "✅ " : "⚠️ "}
            {message.text}
          </div>
        )}
      </div>

      {/* 使い方ガイド */}
      <div style={styles.guideCard}>
        <div style={{ color: "#fff", fontSize: 15, fontWeight: 700, marginBottom: 12 }}>
          📖 使い方
        </div>
        <div style={styles.guideStep}>
          <span style={styles.stepNum}>1</span>
          <span style={styles.stepText}>見守られる側（高齢者）が「コードを発行する」を押す</span>
        </div>
        <div style={styles.guideStep}>
          <span style={styles.stepNum}>2</span>
          <span style={styles.stepText}>表示された6桁のコードを電話やLINEで家族に伝える</span>
        </div>
        <div style={styles.guideStep}>
          <span style={styles.stepNum}>3</span>
          <span style={styles.stepText}>見守る側（家族）がコードを入力して登録する</span>
        </div>
      </div>

      {/* 戻るボタン */}
      <button onClick={onBack} style={styles.backButton}>
        ← メイン画面に戻る
      </button>
    </div>
  );
}

const styles: Record<string, CSSProperties> = {
  container: {
    minHeight: "100vh",
    background: "linear-gradient(160deg, #4a1a6b 0%, #6b3fa0 30%, #8b5fbf 60%, #6b3fa0 100%)",
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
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
  header: {
    textAlign: "center",
    marginBottom: 20,
    position: "relative",
    zIndex: 1,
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
    marginTop: 6,
  },
  tabContainer: {
    display: "flex",
    gap: 0,
    width: "100%",
    maxWidth: 400,
    marginBottom: 20,
  },
  tab: {
    flex: 1,
    padding: "12px 8px",
    color: "#fff",
    fontSize: 15,
    fontWeight: 600,
    border: "none",
    cursor: "pointer",
    borderRadius: "12px 12px 0 0",
    transition: "all 0.2s",
  },
  card: {
    background: "rgba(255,255,255,0.95)",
    borderRadius: 24,
    padding: 28,
    maxWidth: 400,
    width: "100%",
    textAlign: "center",
    boxShadow: "0 8px 40px rgba(0,0,0,0.15)",
    marginBottom: 20,
  },
  cardTitle: {
    color: "#333",
    fontSize: 20,
    fontWeight: 700,
    margin: "0 0 8px 0",
  },
  cardDesc: {
    color: "#666",
    fontSize: 14,
    lineHeight: 1.6,
    marginBottom: 20,
  },
  actionButton: {
    width: "100%",
    padding: "16px 24px",
    borderRadius: 16,
    border: "none",
    background: "linear-gradient(145deg, #6b3fa0, #8b5fbf)",
    color: "#fff",
    fontSize: 18,
    fontWeight: 700,
    cursor: "pointer",
    transition: "all 0.2s",
  },
  codeDisplay: {
    background: "#f8f4ff",
    borderRadius: 16,
    padding: 20,
    marginTop: 8,
  },
  codeText: {
    fontSize: 40,
    fontWeight: 800,
    letterSpacing: 8,
    color: "#6b3fa0",
    fontFamily: "monospace",
  },
  inputContainer: {
    width: "100%",
  },
  codeInput: {
    width: "100%",
    padding: "16px",
    fontSize: 28,
    fontWeight: 700,
    letterSpacing: 8,
    textAlign: "center",
    border: "2px solid #ddd",
    borderRadius: 16,
    outline: "none",
    fontFamily: "monospace",
    boxSizing: "border-box",
  },
  messageBox: {
    marginTop: 16,
    padding: "12px 16px",
    borderRadius: 12,
    fontSize: 14,
    fontWeight: 600,
  },
  guideCard: {
    background: "rgba(255,255,255,0.12)",
    borderRadius: 20,
    padding: 20,
    maxWidth: 400,
    width: "100%",
    marginBottom: 20,
    backdropFilter: "blur(10px)",
  },
  guideStep: {
    display: "flex",
    alignItems: "center",
    gap: 12,
    marginBottom: 10,
  },
  stepNum: {
    width: 28,
    height: 28,
    borderRadius: "50%",
    background: "rgba(255,255,255,0.25)",
    color: "#fff",
    fontSize: 14,
    fontWeight: 700,
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  stepText: {
    color: "rgba(255,255,255,0.9)",
    fontSize: 14,
    lineHeight: 1.5,
  },
  backButton: {
    background: "rgba(255,255,255,0.15)",
    border: "1px solid rgba(255,255,255,0.25)",
    borderRadius: 12,
    padding: "12px 24px",
    color: "#fff",
    fontSize: 15,
    cursor: "pointer",
    backdropFilter: "blur(10px)",
    marginBottom: 40,
  },
};
