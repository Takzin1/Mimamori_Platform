// src/components/v19/QrInvitePanel.tsx
//   機能3「QRコードによる家族招待」。
//   既存 PairingView（6桁コード方式）は一切変更せず、ペアリング画面の下に追加表示する。
//   - QrInvitePanel  : 発行者向け。QR生成→表示（有効期限つき）→取り消し
//   - InviteAcceptCard : 受領者向け。URLの ?mkinvite= を検出したら承諾前の確認画面を出す
import { CSSProperties, useCallback, useEffect, useState } from "react";

const card: CSSProperties = {
  padding: "16px 18px",
  borderRadius: 14,
  margin: "16px 16px 0",
  boxShadow: "0 2px 8px rgba(0,0,0,0.12)",
  background: "#fff",
};

// LIFFはミニアプリURLのクエリを liff.state に載せて復元するため、両方から探す
export function readInviteTokenFromUrl(): string | null {
  if (typeof window === "undefined") return null;
  const sp = new URLSearchParams(window.location.search);
  const direct = sp.get("mkinvite");
  if (direct) return direct;
  const state = sp.get("liff.state");
  if (state) {
    try {
      const inner = new URLSearchParams(decodeURIComponent(state).replace(/^\?/, ""));
      return inner.get("mkinvite");
    } catch {
      return null;
    }
  }
  return null;
}

// ============================================================
// 発行者向けパネル（ペアリング画面の下に表示）
// ============================================================
export function QrInvitePanel({ userId, accessToken }: { userId: string; accessToken: string }) {
  const [qr, setQr] = useState<{ inviteId: number; qrDataUrl: string; expiresAt: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");

  const create = async () => {
    setBusy(true);
    setNotice("");
    try {
      const r = await fetch("/api/invite-qr", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({ inviterUserId: userId }),
      });
      const j = await r.json();
      if (r.ok) setQr({ inviteId: j.inviteId, qrDataUrl: j.qrDataUrl, expiresAt: j.expiresAt });
      else setNotice(j.error || "QRの作成に失敗しました");
    } catch {
      setNotice("通信エラーが発生しました");
    } finally {
      setBusy(false);
    }
  };

  const revoke = async () => {
    if (!qr) return;
    setBusy(true);
    try {
      const r = await fetch("/api/invite-qr", {
        method: "DELETE",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({ inviteId: qr.inviteId, userId }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) {
        setNotice(j.error || "取り消しに失敗しました");
        return;
      }
      setQr(null);
      setNotice("招待を取り消しました");
    } catch {
      setNotice("取り消しに失敗しました");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={card}>
      <div style={{ fontSize: 16, fontWeight: 800, color: "#1a3a5c", marginBottom: 6 }}>
        📱 QRコードで招待する
      </div>
      <div style={{ fontSize: 13, color: "#666", lineHeight: 1.7, marginBottom: 10 }}>
        コード入力の代わりに、家族のスマホでQRを読み取るだけで登録できます。
        QRは<b>1回だけ使えるワンタイム招待</b>（有効期限24時間）で、いつでも取り消せます。
      </div>
      {qr ? (
        <div style={{ textAlign: "center" }}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={qr.qrDataUrl} alt="招待QRコード" width={220} height={220} style={{ borderRadius: 12, border: "1px solid #eee" }} />
          <div style={{ fontSize: 12.5, color: "#888", marginTop: 6 }}>
            有効期限:{" "}
            {new Date(qr.expiresAt).toLocaleString("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}
          </div>
          <button
            onClick={revoke}
            disabled={busy}
            style={{ marginTop: 10, padding: "10px 20px", borderRadius: 10, border: "2px solid #B00020", background: "#fff", color: "#B00020", fontSize: 14, fontWeight: 700 }}
          >
            この招待を取り消す
          </button>
        </div>
      ) : (
        <button
          onClick={create}
          disabled={busy}
          style={{ width: "100%", padding: "13px 0", borderRadius: 12, border: "none", background: "#2c5f8a", color: "#fff", fontSize: 16, fontWeight: 800, opacity: busy ? 0.6 : 1 }}
        >
          {busy ? "作成中…" : "招待QRを作成"}
        </button>
      )}
      {notice && <div style={{ marginTop: 8, fontSize: 13.5, color: "#444", textAlign: "center" }}>{notice}</div>}
    </div>
  );
}

// ============================================================
// 受領者向け 確認→承諾カード（QRから開いたときのみ表示）
// ============================================================
export function InviteAcceptCard({
  token,
  userId,
  accessToken,
  onDone,
}: {
  token: string;
  userId: string;
  accessToken: string;
  onDone: () => void; // 承諾/辞退後に呼ぶ（データ再読込用）
}) {
  const [info, setInfo] = useState<{ inviterName: string; seniorName: string; expiresAt: string } | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [finished, setFinished] = useState<null | "accepted" | "declined">(null);

  const load = useCallback(async () => {
    try {
      const r = await fetch(`/api/invite-qr?token=${encodeURIComponent(token)}`);
      const j = await r.json();
      if (r.ok) setInfo(j);
      else setError(j.error || "招待を確認できませんでした");
    } catch {
      setError("通信エラーが発生しました。電波の良い場所でもう一度お試しください");
    }
  }, [token]);

  useEffect(() => {
    load();
  }, [load]);

  if (finished === "accepted")
    return (
      <div style={{ ...card, border: "2px solid #1B7F3B", textAlign: "center" }}>
        <div style={{ fontSize: 17, fontWeight: 800, color: "#1a5c2e" }}>✅ 見守りに参加しました</div>
      </div>
    );
  if (finished === "declined") return null;

  const accept = async () => {
    setBusy(true);
    setError("");
    try {
      const r = await fetch("/api/invite-qr", {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({ token, userId }),
      });
      const j = await r.json().catch(() => ({}));
      if (r.ok) {
        setFinished("accepted");
        onDone();
      } else {
        setError(j.error || "参加できませんでした");
      }
    } catch {
      setError("通信エラーが発生しました");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ ...card, border: "2px solid #2c5f8a" }}>
      <div style={{ fontSize: 17, fontWeight: 800, color: "#1a3a5c", marginBottom: 8 }}>🔗 見守りへの招待</div>
      {error ? (
        <div style={{ fontSize: 14, color: "#B00020", lineHeight: 1.7 }}>{error}</div>
      ) : !info ? (
        <div style={{ fontSize: 14, color: "#888" }}>確認中…</div>
      ) : (
        <>
          {/* 承諾前の確認画面: 誰から・誰の見守りか・何ができるかを明示 */}
          <div style={{ fontSize: 14.5, color: "#333", lineHeight: 1.8 }}>
            <b>{info.inviterName}</b>さんから、<b>{info.seniorName}</b>さんの見守りに招待されています。
            <br />
            <span style={{ fontSize: 13, color: "#666" }}>
              参加すると、{info.seniorName}さんの安否確認と「だいじょうぶ？」の送信ができるようになります。
              （有効期限:{" "}
              {new Date(info.expiresAt).toLocaleString("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}）
            </span>
          </div>
          <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
            <button
              onClick={accept}
              disabled={busy}
              style={{ flex: 1, padding: "13px 0", borderRadius: 12, border: "none", background: "#2c5f8a", color: "#fff", fontSize: 15, fontWeight: 800 }}
            >
              {busy ? "処理中…" : "参加する"}
            </button>
            <button
              onClick={() => {
                setFinished("declined");
                onDone();
              }}
              style={{ flex: 1, padding: "13px 0", borderRadius: 12, border: "2px solid #999", background: "#fff", color: "#555", fontSize: 15, fontWeight: 700 }}
            >
              参加しない
            </button>
          </div>
        </>
      )}
    </div>
  );
}
