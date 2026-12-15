import type { RetrievalEvidence } from "@/lib/regulatory/retrieval";
import type { regulatoryTwin } from "@/lib/regulatory/twin";
import styles from "@/styles/Regulatory.module.css";

const labels: Record<string, string> = {
  ENTITY: "義務を負う者", ACTION: "行為", OBJECT: "対象", SCOPE_EXPANDED: "範囲の拡大", SCOPE_REDUCED: "範囲の縮小",
  SCOPE_CHANGED: "適用条件", DEADLINE: "期限", QUANTITY: "数値・単位", DUTY_TO_EFFORT: "義務から努力義務へ",
  EFFORT_TO_DUTY: "努力義務から義務へ", MODALITY: "義務の種類", PROHIBITION_ADDED: "禁止の追加",
  PROHIBITION_REMOVED: "禁止の削除", EXCEPTION: "例外", REFERENCE: "参照先", DELEGATION: "委任",
  TRANSITION: "経過措置", ADDED: "追加", REMOVED: "削除", UNRESOLVED: "根拠の解釈を要確認",
};
const modalities: Record<string, string> = {
  DUTY: "義務", PROHIBITION: "禁止", EFFORT: "努力義務", PERMISSION: "許容",
  RECOMMENDATION: "推奨", EXCEPTION: "例外", UNKNOWN: "未確認",
};
const routes: Record<string, string> = {
  BM25: "語句", CHARACTER: "表記の類似", EXACT_REFERENCE: "条項参照", SCOPED_ALIAS: "出典のある略称",
  TERMINOLOGY: "関連用語", OBLIGATION: "義務の内容", DEPENDENCY: "文書の参照関係", SEMANTIC: "文意の類似",
};

export function ObligationPanel({ evidence, changeId }: { evidence: RetrievalEvidence; changeId?: string }) {
  const selected = evidence.semantic.find(item => item.changeId === changeId);
  const rows = evidence.candidates.filter(item => item.changeId === changeId);
  const exploratory = rows.filter(item => item.outcome === "RETRIEVAL_ONLY");
  return <section className={styles.panel}>
    <div className={styles.panelHeader}><h2>義務の変更と根拠</h2></div>
    {selected && <>
      <p>{selected.kinds.map(key => labels[key] ?? key).join("、") ||
        (selected.status === "NON_SUBSTANTIVE" ? "体裁・番号の変更" : "変更内容を要確認")}</p>
      <div className={styles.split}>
        {[selected.before, selected.after].map((item, index) => <div key={index}>
          <strong>{index ? "改定後" : "改定前"}　{item && modalities[item.obligation_type]}</strong>
          {item ? <>
            <p>{item.exact_source_text}</p>
            <small>{item.article_reference} · {item.extraction_status === "EXTRACTED" ? "原文表現を抽出" : "要確認"}</small>
            {item.regulated_object && <p>対象　{item.regulated_object.quote}</p>}
            {item.deadline && <p>期限　{item.deadline.quote}</p>}
            {item.exceptions.length > 0 && <p>例外　{item.exceptions.map(x => x.quote).join("、")}</p>}
          </> : <p>該当条項なし</p>}
        </div>)}
      </div>
    </>}
    <details>
      <summary>抽出理由と見落としの確認候補（{exploratory.length}箇所）</summary>
      <p>文書と条項の対応を確認してください。見落としの確認候補は修正案を自動作成しません。</p>
      {!evidence.complete && <p>表示の上限があります。対象文書を絞って再分析してください。</p>}
      <ul className={styles.inventory}>{rows.slice(0, 80).map(item => <li key={item.segmentId}>
        <strong>{item.documentId}</strong><span>{item.outcome === "SELECTED" ? "確認対象" : item.outcome === "SCOPE_EXCLUDED" ? "登録上の対象外" : "見落とし候補"}</span>
        <small>{item.routes.map(key => routes[key]).join("、")}{item.anchors.length > 0 && " · " + item.anchors.join("、")}</small>
      </li>)}</ul>
    </details>
  </section>;
}

export function TwinFindings({ twin }: { twin: ReturnType<typeof regulatoryTwin> }) {
  return <section className={styles.panel}>
    <div className={styles.panelHeader}><h2>改定前後の義務と文書の整合性</h2></div>
    <p>対応記録 {twin.progress.length}件。抽出結果と不整合候補は担当者が確認します。</p>
    {twin.comparisons.map(entry => <details key={entry.before + entry.after}>
      <summary>{entry.after} · {entry.obligations.length}件の差分</summary>
      <ul className={styles.inventory}>{entry.obligations.map(change => <li key={change.changeId}>
        <strong>{change.after?.article_reference ?? change.before?.article_reference}</strong>
        <span>{change.kinds.map(key => labels[key]).join("、") || "体裁・番号"}</span>
        <small>{change.status === "HUMAN_REVIEW_REQUIRED" ? "要確認" : change.status === "NON_SUBSTANTIVE" ? "内容変更なし" : "原文表現を抽出"}</small>
      </li>)}</ul>
    </details>)}
    <h3>文書間の不整合候補</h3>
    {twin.consistency.length ? <ul className={styles.inventory}>{twin.consistency.map(item => <li key={item.id}>
      <strong>{item.subject}</strong><span>{item.reason}</span>
      <ul>{item.positions.map(position => <li key={position.segmentId}>
        {position.documentId} · 段落{position.line} · {position.quote}
      </li>)}</ul>
    </li>)}</ul> : <p>比較できた文書に候補はありません。</p>}
  </section>;
}
