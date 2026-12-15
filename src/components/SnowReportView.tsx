import { useState, CSSProperties } from "react";

type Props = {
  seniorUserId: string;
  accessToken: string;
  onBack: () => void;
};

const ITEMS: { key: string; label: string; emoji: string }[] = [
  { key: "snow_blocked_entrance", label: "玄関が雪でうまっています", emoji: "🚪" },
  { key: "need_snow_removal", label: "雪かきをしてほしいです", emoji: "⛄" },
  { key: "lack_kerosene", label: "灯油が少ないです", emoji: "🛢️" },
  { key: "lack_food", label: "食べものが足りません", emoji: "🍚" },
  { key: "lack_medicine", label: "薬が足りません", emoji: "💊" },
  { key: "power_outage", label: "停電しています", emoji: "💡" },
  { key: "water_outage", label: "水が出ません", emoji: "🚰" },
  { key: "heating_problem", label: "暖房が使えません", emoji: "🔥" },
  { key: "cannot_go_hospital", label: "病院に行けません", emoji: "🏥" },
  { key: "cannot_contact_family", label: "家族と連絡がとれません", emoji: "📞" },
];

export default function SnowReportView({ seniorUserId, accessToken, onBack }: Props) {
  const [selected, setSelected] = useState<Record<string, boolean>>({});
  const [otherText, setOtherText] = useState("");
  const [sending, setSending] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState("");
  const [resultMessage, setResultMessage] = useState("");

  const toggle = (key: string) =>
    setSelected((prev: Record<string, boolean>) => ({ ...prev, [key]: !prev[key] }));

  const count = Object.values(selected).filter(Boolean).length;
  const canSubmit = count > 0 || otherText.trim().length > 0;

  const submit = async () => {
    if (!canSubmit || sending) return;
    if (!accessToken) {
      setError("LINEから開き直して、もう一度お試しください。");
      return;
    }
    setSending(true);
    setError("");
    try {
      const res = await fetch("/api/snow-report", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({
          seniorUserId,
          items: selected,
          otherText: otherText.trim(),
        }),
      });
      if (!res.ok) throw new Error();
      const result = (await res.json()) as {
        needsConfirmation?: boolean;
        deduped?: boolean;
      };
      setResultMessage(
        result.deduped
          ? "同じ内容はすでに届いています。担当者が確認します。"
          : result.needsConfirmation
          ? "内容を確認するため、家族や地域の担当者から連絡することがあります。"
          : "必要に応じて家族や地域の担当者が確認します。"
      );
      setDone(true);
    } catch {
      setError("うまく送れませんでした。もう一度押してください。");
    } finally {
      setSending(false);
    }
  };

  if (done) {
    return (
      <div style={styles.container}>
        <div style={styles.doneCard}>
          <div style={{ fontSize: 48 }}>✅</div>
          <div style={styles.doneTitle}>送信しました</div>
          <p style={styles.doneText}>{resultMessage}</p>
          <button onClick={onBack} style={styles.backButtonBig}>
            もどる
          </button>
        </div>
      </div>
    );
  }

  return (
    <div style={styles.container}>
      <h1 style={styles.title}>❄️ 雪で困っていますか？</h1>
      <p style={styles.sub}>あてはまるものを押してください（いくつでも）</p>

      <div style={styles.list}>
        {ITEMS.map((item) => {
          const on = !!selected[item.key];
          return (
            <button
              key={item.key}
              onClick={() => toggle(item.key)}
              style={{
                ...styles.item,
                background: on ? "#1b5e8a" : "rgba(255,255,255,0.95)",
                color: on ? "#fff" : "#1a3a5c",
                border: on ? "3px solid #12456b" : "3px solid #b0c9dd",
              }}
            >
              <span style={{ fontSize: 26, marginRight: 10 }}>{item.emoji}</span>
              {item.label}
              {on && <span style={{ marginLeft: "auto", fontSize: 22 }}>✔</span>}
            </button>
          );
        })}
      </div>

      <label style={styles.textLabel}>
        方言のままで大丈夫です。状況を一言で教えてください
        <textarea
          value={otherText}
          onChange={(e) => setOtherText(e.target.value.slice(0, 300))}
          placeholder="例：ストーブつかねて、さーめて動けね"
          rows={4}
          maxLength={300}
          style={styles.textarea}
        />
        <span style={styles.counter}>{otherText.length}/300文字</span>
      </label>

      {error && <p style={styles.error}>{error}</p>}

      <button
        onClick={submit}
        disabled={!canSubmit || sending}
        style={{
          ...styles.submit,
          opacity: !canSubmit || sending ? 0.5 : 1,
        }}
      >
        {sending
          ? "送信中…"
          : canSubmit
          ? count > 0
            ? `この内容で送る（選択${count}件）`
            : "この内容で送る"
          : "選ぶか、状況を入力してください"}
      </button>

      <button onClick={onBack} style={styles.backButton}>
        ← もどる
      </button>
    </div>
  );
}

const styles: Record<string, CSSProperties> = {
  container: {
    minHeight: "100vh",
    background:
      "linear-gradient(160deg, #16344f 0%, #1b5e8a 50%, #2b7cab 100%)",
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    padding: 20,
  },
  title: { color: "#fff", fontSize: 26, fontWeight: 800, margin: "12px 0 4px" },
  sub: { color: "rgba(255,255,255,0.85)", fontSize: 15, margin: "0 0 16px" },
  list: {
    display: "flex",
    flexDirection: "column",
    gap: 10,
    width: "100%",
    maxWidth: 360,
  },
  textLabel: {
    width: "100%",
    maxWidth: 360,
    color: "#fff",
    marginTop: 18,
    fontSize: 16,
    fontWeight: 700,
    lineHeight: 1.5,
  },
  textarea: {
    width: "100%",
    marginTop: 8,
    padding: 14,
    borderRadius: 12,
    border: "2px solid #b0c9dd",
    fontSize: 17,
    lineHeight: 1.5,
    boxSizing: "border-box",
    resize: "vertical",
  },
  counter: {
    display: "block",
    marginTop: 3,
    color: "rgba(255,255,255,0.8)",
    fontSize: 12,
    fontWeight: 400,
    textAlign: "right",
  },
  item: {
    display: "flex",
    alignItems: "center",
    padding: "16px 14px",
    borderRadius: 14,
    fontSize: 18,
    fontWeight: 700,
    cursor: "pointer",
    textAlign: "left",
  },
  submit: {
    marginTop: 18,
    width: "100%",
    maxWidth: 360,
    padding: "20px 16px",
    borderRadius: 18,
    border: "none",
    background: "linear-gradient(145deg, #ff8c42, #ff6b35)",
    color: "#fff",
    fontSize: 20,
    fontWeight: 800,
    cursor: "pointer",
  },
  backButton: {
    marginTop: 14,
    background: "rgba(255,255,255,0.15)",
    border: "1px solid rgba(255,255,255,0.3)",
    borderRadius: 12,
    padding: "10px 22px",
    color: "#fff",
    fontSize: 15,
    cursor: "pointer",
  },
  doneCard: {
    marginTop: 80,
    background: "rgba(255,255,255,0.95)",
    borderRadius: 20,
    padding: "28px 24px",
    textAlign: "center",
    maxWidth: 340,
  },
  doneTitle: { fontSize: 24, fontWeight: 800, color: "#16344f", marginTop: 6 },
  doneText: { fontSize: 16, color: "#444", lineHeight: 1.6 },
  backButtonBig: {
    marginTop: 10,
    padding: "14px 40px",
    borderRadius: 14,
    border: "none",
    background: "#1b5e8a",
    color: "#fff",
    fontSize: 18,
    fontWeight: 700,
    cursor: "pointer",
  },
  error: { color: "#ffd7d7", fontSize: 15, marginTop: 10 },
};
