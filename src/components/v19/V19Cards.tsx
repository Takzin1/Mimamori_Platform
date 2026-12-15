// src/components/v19/V19Cards.tsx
//   v1.9で追加するバナー/カード群。既存の SeniorView / FamilyView は一切変更せず、
//   HeatBanner と同じく index.tsx から「上に重ねて」描画する方式（既存パターン踏襲）。
//   - ConnectionBanner   : 機能1。データ取得失敗と「記録なし」を明確に区別し、再試行を提供
//   - FamilyWelfareCard  : 機能2。家族→「だいじょうぶ？」送信＋回答状況＋緊急時免責
//   - SeniorWelfareCard  : 機能2。本人が3つの大ボタンで回答
import { CSSProperties, useCallback, useEffect, useState } from "react";

const card: CSSProperties = {
  padding: "16px 18px",
  borderRadius: 14,
  margin: "0 0 16px",
  boxShadow: "0 2px 8px rgba(0,0,0,0.12)",
  background: "#fff",
};

// ============================================================
// 機能1: 接続バナー（失敗 ≠ 記録なし の明確化）
// ============================================================
export function ConnectionBanner({
  visible,
  seniorName,
  onRetry,
  retrying,
}: {
  visible: boolean;
  seniorName?: string;
  onRetry: () => void;
  retrying: boolean;
}) {
  if (!visible) return null;
  return (
    <div role="alert" style={{ ...card, background: "#FFF6EE", border: "1px solid #F0C9A8" }}>
      <div style={{ fontSize: 17, fontWeight: 800, color: "#8A4B12", marginBottom: 6 }}>
        📶 現在確認できません
      </div>
      <div style={{ fontSize: 14, color: "#7A5A3A", lineHeight: 1.7 }}>
        通信の問題で最新の状態を取得できませんでした。
        <b>{seniorName ? `${seniorName}さん` : "本人"}に異常があるという意味ではありません。</b>
        下は前回取得した内容です。
      </div>
      <button
        onClick={onRetry}
        disabled={retrying}
        style={{
          marginTop: 10,
          padding: "10px 20px",
          borderRadius: 10,
          border: "2px solid #C77D2E",
          background: "#fff",
          color: "#8A4B12",
          fontSize: 15,
          fontWeight: 700,
        }}
      >
        {retrying ? "確認中…" : "もう一度確認する"}
      </button>
    </div>
  );
}

// ============================================================
// 機能2: 家族側 送信カード
// ============================================================
type WelfareLatest = {
  id: number;
  status: "pending" | "answered";
  response?: "ok" | "not_great" | "need_help" | null;
  sent_at: string;
  responded_at?: string | null;
} | null;

const RESP_JA: Record<string, string> = {
  ok: "だいじょうぶ",
  not_great: "すこし不調",
  need_help: "助けがほしい",
};

export function FamilyWelfareCard({
  familyUserId,
  accessToken,
}: {
  familyUserId: string;
  accessToken: string;
}) {
  // 見守り相手はサーバー側で family_links から自動解決（/api/me は相手IDを返さないため）
  const [seniorUserId, setSeniorUserId] = useState<string | null>(null);
  const [seniorName, setSeniorName] = useState<string | null>(null);
  const [latest, setLatest] = useState<WelfareLatest>(null);
  const [sending, setSending] = useState(false);
  const [notice, setNotice] = useState("");

  const load = useCallback(async () => {
    if (!familyUserId) return;
    try {
      const r = await fetch(
        `/api/welfare?as=family&familyUserId=${encodeURIComponent(familyUserId)}`,
        { headers: { Authorization: `Bearer ${accessToken}` } }
      );
      if (r.ok) {
        const j = await r.json();
        setSeniorUserId(j.seniorUserId ?? null);
        setSeniorName(j.seniorName ?? null);
        setLatest(j.latest ?? null);
      }
    } catch {
      /* 表示は前回値を維持 */
    }
  }, [familyUserId, accessToken]);

  useEffect(() => {
    load();
    const t = setInterval(load, 30000);
    return () => clearInterval(t);
  }, [load]);

  if (!seniorUserId) return null;

  const send = async () => {
    setSending(true);
    setNotice("");
    try {
      const r = await fetch("/api/welfare", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({ seniorUserId, familyUserId }),
      });
      const j = await r.json().catch(() => ({}));
      if (r.status === 429) {
        setNotice(j.error || "少し時間をおいてからもう一度送れます");
      } else if (!r.ok) {
        setNotice(j.error || "送信できませんでした。もう一度お試しください");
      } else {
        setNotice("送りました。お返事をお待ちください");
        load();
      }
    } catch {
      setNotice("通信エラーです。電波の良い場所でもう一度お試しください");
    } finally {
      setSending(false);
    }
  };

  return (
    <div style={card}>
      <div style={{ fontSize: 16, fontWeight: 800, color: "#1a3a5c", marginBottom: 6 }}>
        💬 「だいじょうぶ？」を送る
      </div>
      <div style={{ fontSize: 13, color: "#666", marginBottom: 10, lineHeight: 1.6 }}>
        {seniorName ? `${seniorName}さんの` : ""}画面に、やさしい確認メッセージが届きます。
      </div>
      <button
        onClick={send}
        disabled={sending}
        style={{
          width: "100%",
          padding: "14px 0",
          borderRadius: 12,
          border: "none",
          background: "#2c5f8a",
          color: "#fff",
          fontSize: 17,
          fontWeight: 800,
          opacity: sending ? 0.6 : 1,
        }}
      >
        {sending ? "送信中…" : "だいじょうぶ？ を送る"}
      </button>
      {notice && (
        <div style={{ marginTop: 8, fontSize: 13.5, color: "#444", textAlign: "center" }}>{notice}</div>
      )}
      {latest && (
        <div style={{ marginTop: 10, fontSize: 13.5, color: "#555", lineHeight: 1.7 }}>
          直近の送信: {new Date(latest.sent_at).toLocaleString("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })} →{" "}
          {latest.status === "answered" ? (
            <b style={{ color: latest.response === "ok" ? "#1a5c2e" : "#B00020" }}>
              {RESP_JA[latest.response ?? ""] ?? latest.response}
            </b>
          ) : (
            <>
              <b>未回答</b>
              <div style={{ color: "#888", fontSize: 12.5 }}>
                ※ 未回答は緊急を意味しません。少し時間をおいて、お電話などでご確認ください。
              </div>
            </>
          )}
        </div>
      )}
      <div
        style={{
          marginTop: 10,
          padding: "8px 12px",
          borderRadius: 10,
          background: "#FBF6EC",
          fontSize: 12.5,
          color: "#6B5426",
          lineHeight: 1.6,
        }}
      >
        緊急時はこのアプリではなく、<b>お電話（119・110など）や公的窓口</b>をご利用ください。このアプリは緊急通報を行いません。
      </div>
    </div>
  );
}

// ============================================================
// 機能2: 本人側 回答カード（届いているときだけ表示）
// ============================================================
export function SeniorWelfareCard({
  seniorUserId,
  accessToken,
}: {
  seniorUserId: string;
  accessToken: string;
}) {
  const [pending, setPending] = useState<{ id: number; sent_at: string }[]>([]);
  const [senderName, setSenderName] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [done, setDone] = useState("");

  const load = useCallback(async () => {
    if (!seniorUserId) return;
    try {
      const r = await fetch(
        `/api/welfare?seniorUserId=${encodeURIComponent(seniorUserId)}&as=senior`,
        { headers: { Authorization: `Bearer ${accessToken}` } }
      );
      if (r.ok) {
        const j = await r.json();
        setPending(j.pending ?? []);
        setSenderName(j.senderName ?? null);
      }
    } catch {
      /* 失敗時は非表示のまま（本人を不安にさせない） */
    }
  }, [seniorUserId, accessToken]);

  useEffect(() => {
    load();
    const t = setInterval(load, 30000);
    return () => clearInterval(t);
  }, [load]);

  if (pending.length === 0 && !done) return null;

  const answer = async (response: "ok" | "not_great" | "need_help") => {
    if (sending || pending.length === 0) return;
    setSending(true);
    try {
      const r = await fetch("/api/welfare", {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({ id: pending[0].id, seniorUserId, response }),
      });
      if (r.ok || r.status === 409) {
        setDone("おへんじを おくりました。ありがとうございます。");
        setPending([]);
        setTimeout(() => setDone(""), 5000);
      }
    } catch {
      /* ボタンは押せるまま残す */
    } finally {
      setSending(false);
    }
  };

  const big: CSSProperties = {
    width: "100%",
    padding: "18px 0",
    borderRadius: 16,
    fontSize: 22,
    fontWeight: 800,
    border: "3px solid",
    background: "#fff",
    marginTop: 10,
  };

  return (
    <div role="alert" style={{ ...card, border: "2px solid #2c5f8a" }}>
      {done ? (
        <div style={{ fontSize: 18, fontWeight: 700, color: "#1a5c2e", textAlign: "center" }}>✅ {done}</div>
      ) : (
        <>
          <div style={{ fontSize: 18, fontWeight: 800, color: "#1a3a5c", lineHeight: 1.6 }}>
            💬 {senderName ? `${senderName}さん` : "ごかぞく"}から
            <br />
            「だいじょうぶ？」が とどいています
          </div>
          <button onClick={() => answer("ok")} disabled={sending} style={{ ...big, borderColor: "#1B7F3B", color: "#1B7F3B" }}>
            ○ だいじょうぶ
          </button>
          <button onClick={() => answer("not_great")} disabled={sending} style={{ ...big, borderColor: "#C77D2E", color: "#8A4B12" }}>
            △ すこし ふちょう
          </button>
          <button onClick={() => answer("need_help")} disabled={sending} style={{ ...big, borderColor: "#B00020", color: "#B00020" }}>
            ！ たすけて ほしい
          </button>
        </>
      )}
    </div>
  );
}
