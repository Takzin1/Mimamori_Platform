import { useState } from "react";
import type { watchView } from "@/lib/regulatory/monitor";
import styles from "@/styles/Regulatory.module.css";

export function MonitoringPanel({ request }: { request: (body: Record<string, unknown>) => Promise<Response> }) {
  const [watches, setWatches] = useState<ReturnType<typeof watchView> | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function fetchWatches(watchId?: string) {
    setBusy(true);
    setError("");
    try {
      if (watchId) await request({ action: "monitor_poll", watchId });
      setWatches(await (await request({ action: "monitor_view" })).json());
    } catch (fault) {
      setError(fault instanceof Error ? fault.message : "取得状況を確認できませんでした。");
    } finally {
      setBusy(false);
    }
  }
  return <section className={styles.panel}>
    <div className={styles.panelHeader}><h2>公式資料の取得状況</h2>
      <button className={styles.secondary} onClick={() => fetchWatches()} disabled={busy}>取得状況を表示</button>
    </div>
    {error && <p role="alert" className={styles.error}>{error}</p>}
    {watches?.length === 0 && <p>「文書・版の登録」から監視対象を追加できます。</p>}
    {watches && <ul className={styles.inventory}>{watches.map(item => <li key={item.id}>
      <strong>{item.source === "egov" ? "e-Gov " + item.lawId : item.meta.title}</strong>
      <span>{item.last?.status === "CHANGED" ? "新しい版を取得" : item.last?.status === "UNCHANGED" ? "変更なし" :
        item.last?.status === "ERROR" ? "取得・解析エラー" : "初回確認待ち"}{item.delayed ? " · 遅延" : ""}</span>
      {item.pendingAnalysis.length > 0 && <span>検出済みの版比較 {item.pendingAnalysis.length}組</span>}
      {item.last?.error && <span>エラー {item.last.error}</span>}
      {item.last?.nextCheckAt && <span>次回確認 {new Date(item.last.nextCheckAt).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo" })}</span>}
      {item.due && <button className={styles.secondary} onClick={() => fetchWatches(item.id)} disabled={busy}>今すぐ確認</button>}
    </li>)}</ul>}
  </section>;
}
