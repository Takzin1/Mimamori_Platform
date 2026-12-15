// src/lib/useMimamori.ts
//   クライアント側のまとめ役。SeniorView に差し込んで使う。
//   - 危機モードを監視（active なら「無事です」UIを出す）
//   - 3種のボタンを1つの press() で処理
//       'genki'  … 元気です  -> 既存 /api/checkin  body {userId, displayName}
//       'unwell' … 体調不良  -> /api/unwell         body {seniorUserId}
//       'safety' … 無事です  -> /api/safety         body {seniorUserId}
//   - 連打阻止：種別ごとのクールダウンで二度押しを無視
import { useCallback, useEffect, useRef, useState } from "react";

type Kind = "genki" | "unwell" | "safety";

const ENDPOINT: Record<Kind, string> = {
  genki: "/api/checkin",
  unwell: "/api/unwell",
  safety: "/api/safety",
};

// クライアント側クールダウン（ミリ秒）。サーバー側にも別途防衛線あり。
const COOLDOWN_MS: Record<Kind, number> = {
  genki: 5000,
  unwell: 30000,
  safety: 10000,
};

const DONE_MSG: Record<Kind, string> = {
  genki: "「元気です」を家族に伝えました。",
  unwell: "家族に知らせました。少し待っていてください。",
  safety: "「無事です」を家族に伝えました。",
};

// 既存APIの body 形に合わせる（checkin だけ {userId, displayName}）
function bodyFor(kind: Kind, seniorUserId: string, displayName?: string) {
  if (kind === "genki") return { userId: seniorUserId, displayName };
  return { seniorUserId };
}

export type CrisisState = {
  active: boolean;
  label?: string;
  region?: string;
  activated_at?: string;
};

export function useMimamori(seniorUserId: string, displayName?: string, accessToken?: string) {
  const [crisis, setCrisis] = useState<CrisisState>({ active: false });
  const [sending, setSending] = useState<Kind | null>(null);
  const [message, setMessage] = useState("");
  const lastPress = useRef<Record<Kind, number>>({ genki: 0, unwell: 0, safety: 0 });

  // 危機モードの監視（30秒ごと）
  useEffect(() => {
    let alive = true;
    const poll = async () => {
      try {
        const r = await fetch("/api/crisis");
        const j = await r.json();
        if (alive) setCrisis(j.state ?? { active: false });
      } catch {
        /* 通信失敗時は前回値を維持 */
      }
    };
    poll();
    const t = setInterval(poll, 30000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, []);

  const press = useCallback(
    async (kind: Kind) => {
      if (sending) return;
      const now = Date.now();
      if (now - lastPress.current[kind] < COOLDOWN_MS[kind]) {
        setMessage("さっき送りました。少し待ってね。");
        return;
      }
      lastPress.current[kind] = now;
      setSending(kind);
      setMessage("");
      try {
        if (!accessToken) {
          throw new Error("missing_line_access_token");
        }
        const r = await fetch(ENDPOINT[kind], {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${accessToken}`,
          },
          body: JSON.stringify(bodyFor(kind, seniorUserId, displayName)),
        });
        if (!r.ok) throw new Error();
        setMessage(DONE_MSG[kind]);
      } catch {
        setMessage("うまく送れませんでした。もう一度押してください。");
        lastPress.current[kind] = 0; // 失敗時はクールダウン解除して再送可
      } finally {
        setSending(null);
      }
    },
    [seniorUserId, displayName, accessToken, sending]
  );

  return { crisis, sending, message, press };
}

/* ============================================================
   差し込み用ボタン例（SeniorView 内で使うイメージ）。見た目は既存に合わせて調整。
   高齢者向け：大きい・高コントラスト・能動態の短い文言・状態が一目で分かる。

   import { useMimamori } from "@/lib/useMimamori";

   function SeniorButtons({ seniorUserId, displayName }: { seniorUserId: string; displayName?: string }) {
     const { crisis, sending, message, press } = useMimamori(seniorUserId, displayName);

     return (
       <div style={{ display: "grid", gap: 16, padding: 16 }}>
         {crisis.active && (
           <div style={{ background: "#B00020", color: "#fff", padding: 16,
                         borderRadius: 12, fontSize: 20, fontWeight: 700 }}>
             🚨 {crisis.label ?? "災害発生"}{crisis.region ? `（${crisis.region}）` : ""}
             — 下のボタンで無事を知らせてください
           </div>
         )}

         {crisis.active ? (
           <button onClick={() => press("safety")} disabled={sending === "safety"}
             style={{ fontSize: 40, fontWeight: 800, padding: "40px 0",
                      borderRadius: 24, background: "#1B7F3B", color: "#fff", border: "none" }}>
             {sending === "safety" ? "送信中…" : "無事です"}
           </button>
         ) : (
           <>
             <button onClick={() => press("genki")} disabled={sending === "genki"}
               style={{ fontSize: 40, fontWeight: 800, padding: "40px 0",
                        borderRadius: 24, background: "#1B7F3B", color: "#fff", border: "none" }}>
               {sending === "genki" ? "送信中…" : "元気です"}
             </button>
             <button onClick={() => press("unwell")} disabled={sending === "unwell"}
               style={{ fontSize: 26, fontWeight: 700, padding: "24px 0",
                        borderRadius: 20, background: "#fff", color: "#B00020",
                        border: "3px solid #B00020" }}>
               {sending === "unwell" ? "送信中…" : "体調がよくない"}
             </button>
           </>
         )}

         {message && <p style={{ fontSize: 20, textAlign: "center", margin: 0 }}>{message}</p>}
       </div>
     );
   }
============================================================ */
