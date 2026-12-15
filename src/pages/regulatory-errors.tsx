import Head from "next/head";
import Link from "next/link";
import { useState } from "react";
import evidence from "../../evaluation/phase-iii/error-comparison.json";
import results from "../../evaluation/phase-iii/results.json";
import styles from "@/styles/Regulatory.module.css";

export default function ErrorAnalysisPage() {
  const [dataset, setDataset] = useState("public-final");
  const [onlyRemaining, setOnlyRemaining] = useState(false);
  const rows = evidence.filter(row => row.dataset === dataset && (!onlyRemaining || row.expected !== row.predictedV3));
  const final = results.finalPublic.H.search;
  const legacy = results.finalPublicLegacy;
  return <div className={styles.app}>
    <Head><title>検索評価と失敗例 | 見守りくん</title></Head>
    <aside className={styles.sidebar}><Link href="/regulatory" className={styles.brand}>
      <span aria-hidden className={styles.mark}><img src="/brand/mimamori-kun.png" alt="" /></span><span>見守りくん<small>制度改定管理</small></span>
    </Link></aside>
    <main className={styles.main}>
      <header className={styles.header}><div><h1>検索評価と失敗例</h1>
        <p>比較に使った公開資料と合成データの評価です。実組織の文書や操作記録を含みません。</p></div>
      </header>
      <section className={styles.panel}>
        <div className={styles.panelHeader}><h2>最終公開評価</h2></div>
        <p>8つの改定箇所と8つの資料を比較。見落としは既存方式 {legacy.fn}組、試験方式 {final.fn}組です。</p>
        <p>試験方式の候補検索再現率 {(final.candidateRecall ?? 0).toFixed(2)} · 確認判定のF1 {(final.f1 ?? 0).toFixed(3)}</p>
      </section>
      <section className={styles.panel}>
        <div className={styles.panelHeader}><h2>誤検出・見落としの比較</h2></div>
        <div className={styles.formGrid}>
          <label>評価データ<select value={dataset} onChange={event => setDataset(event.target.value)}>
            <option value="public-final">最終公開資料</option><option value="public">旧公開資料</option><option value="synthetic">合成データ</option>
          </select></label>
          <label className={styles.check}><input type="checkbox" checked={onlyRemaining} onChange={event => setOnlyRemaining(event.target.checked)} />残る誤りを表示</label>
        </div>
        <p>{rows.length}件。</p>
        {rows.map(row => <details key={row.queryId + row.documentId} className={styles.graphDetail}>
          <summary>{row.title} · {row.classification}</summary>
          <p>期待 {row.expected ? "確認候補" : "対象外"} · Phase II {row.predicted ? "確認候補" : "未選択"} · Phase III {row.predictedV3 ? "確認候補" : "未選択"}</p>
          <p>{row.presumedCause}</p><p>{row.nextStep}</p>
          <p>原文 {row.article} · {row.documentPosition}</p>
          <div className={styles.split}><div><strong>改定前</strong><p>{row.before ?? "該当なし"}</p></div>
            <div><strong>改定後</strong><p>{row.after ?? "該当なし"}</p></div></div>
          <p>対応文書の記載　{row.strongest?.text ?? row.documentText}</p>
          {row.sourceUrl && <a href={row.sourceUrl} target="_blank" rel="noreferrer">法令の出典 ↗</a>}{" "}
          {row.documentUrl && <a href={row.documentUrl} target="_blank" rel="noreferrer">文書の出典 ↗</a>}
        </details>)}
      </section>
    </main>
  </div>;
}
