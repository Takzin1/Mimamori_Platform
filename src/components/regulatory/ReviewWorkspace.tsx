import { useState } from "react";
import type { CandidateDecision, RecordedDecision } from "@/lib/regulatory/queue";
import type { ReviewCandidate, Tier } from "@/lib/regulatory/recovery";
import type { candidateDetail } from "@/lib/regulatory/workspace-v4";
import styles from "@/styles/Regulatory.module.css";

export type CandidateDetail = ReturnType<typeof candidateDetail>;
const labels: Record<Tier, string> = { 1: "修正候補", 2: "確認が必要", 3: "参考候補" };
const decisionLabels: Record<CandidateDecision, string> = {
  CONFIRMED: "確認済み", OUT_OF_SCOPE: "対象外", ON_HOLD: "保留",
};
const comparisons = ["改定前の制度原文", "改定後の制度原文", "現行の業務文書", "ピンポイント修正案"];
const consistencyLabels = { CONTRADICTION: "改定後の値と明示的に相違", POSSIBLE: "違いを確認", DIFFERENT_SCOPE: "適用条件が異なる",
  REFERENCE_CHANGED: "参照先の変更を確認", CONFIRMED_CONSISTENT: "対象・行為・値が一致", UNDETERMINED: "判定不能" };
const verificationLabels = { VERIFIED: "照合済み", WARNING: "関連資料を要確認", CONTRADICTION: "原文と不一致",
  UNSUPPORTED_STRUCTURE: "構造を保持できないため停止", MISSING_EVIDENCE: "根拠不足", HUMAN_REVIEW_REQUIRED: "人による確認が必要" };

export function ReviewWorkspace({ candidates, documents, decisions, detail, complete, busy, canDecide, onChoose, onDecide, onProposal }: {
  candidates: ReviewCandidate[]; documents: { document_id: string; title: string }[];
  decisions: RecordedDecision[]; detail: CandidateDetail | null; complete: boolean; busy: boolean; canDecide: boolean;
  onChoose: (item: ReviewCandidate) => void; onDecide: (id: string, decision: CandidateDecision, revision: number) => void;
  onProposal: (item: ReviewCandidate) => void;
}) {
  const [tier, setTier] = useState<Tier>(1);
  const [pane, setPane] = useState(0);
  const titles = new Map(documents.map(doc => [doc.document_id, doc.title]));
  const records = new Map(decisions.map(row => [row.candidateId, row]));
  const active = candidates.find(row => row.id === detail?.id);
  const decision = active ? records.get(active.id) : undefined;
  const span = detail?.proposal?.span;
  const current = detail && span
    ? <>{detail.current.slice(0, span.start_offset)}<del>{span.original_span}</del>{detail.current.slice(span.end_offset)}</> : detail?.current;
  const next = detail && span
    ? <>{detail.current.slice(0, span.start_offset)}<ins>{span.replacement_span}</ins>{detail.current.slice(span.end_offset)}</> : detail?.proposal?.proposed;
  const panes = [detail?.old, detail?.next, current, next];
  const shown = candidates.filter(item => item.tier === tier);

  return <section className={styles.panel} aria-label="制度改定対応ワークスペース">
    <div className={styles.panelHeader}><h2>確認キュー</h2>{!complete && <span className={styles.caption}>一部の候補は表示上限に達しました</span>}</div>
    <div className={styles.actions} aria-label="確認の優先度">
      {([1, 2, 3] as const).map(value => <button className={value === tier ? styles.primary : styles.secondary} key={value}
        aria-pressed={value === tier} onClick={() => setTier(value)}>{labels[value]} {candidates.filter(row => row.tier === value).length}件</button>)}
    </div>
    <div className={styles.workspaceSplit}>
      <div className={styles.heatmap} aria-label="文書別の候補">
        {!shown.length && <p className={styles.empty}>この区分の候補はありません。</p>}
        {[...new Set(shown.map(item => item.documentId))].map(id => <article className={styles.heatDoc} key={id}>
          <h3>{titles.get(id) ?? id}</h3>
          {shown.filter(row => row.documentId === id).map(row => {
            const location = row.evidence[0]?.document;
            const status = records.get(row.id);
            return <button key={row.id} aria-pressed={detail?.id === row.id} disabled={busy} onClick={() => onChoose(row)}>
              <span className={styles.caption}>{location?.page ? location.page + "頁 · " : ""}段落 {(location?.paragraph ?? 0) + 1}</span>
              {row.evidence[0]?.reason}{status && <strong>{decisionLabels[status.decision]}</strong>}
            </button>;
          })}
        </article>)}
      </div>
      <div className={styles.workspaceDetail}>
        {detail && active ? <>
          <h3>{detail.title} · {detail.page ? detail.page + "頁 · " : ""}段落 {detail.paragraph}</h3>
          {!detail.contextual && <p className={styles.error}>現在の文書版で再分析してください。</p>}
          <div className={styles.mobilePanes} aria-label="比較する内容">
            {comparisons.map((item, index) => <button className={styles.secondary} key={item} aria-pressed={pane === index}
              onClick={() => setPane(index)}>{item}</button>)}
          </div>
          <div className={styles.fourPanes}>
            {comparisons.map((item, index) => <div key={item} data-mobile-selected={pane === index}>
              <h3>{item}</h3><p>{panes[index] ?? (index === 3 ? "修正案はありません。" : "該当する制度原文はありません。")}</p></div>)}
          </div>
          <p className={styles.caption}>施行日 {detail.date ?? "未確認"} · 比較基準日 {detail.effectiveOn} · {detail.scope.jurisdiction} · {detail.scope.services.join("、") || "対象サービス未確認"}</p>
          {detail.scope.conditions && <p>{detail.scope.conditions}</p>}
          {detail.proposal && <p>変更理由 {detail.proposal.reason} · 独立検証 {detail.proposal.verified ? verificationLabels[detail.proposal.verified.status] : "未確認"}</p>}
          <details><summary>この箇所を抽出した根拠</summary>
            <ul>{detail.evidence.map(item => <li key={item.id}>{item.reason} · {item.source.label} · {item.source.version}
              {item.source.url?.startsWith("https://") && <a href={item.source.url} target="_blank" rel="noreferrer">原文を開く</a>}</li>)}</ul>
          </details>
          {detail.consistency.length > 0 && <details><summary>関連文書の整合性</summary>
            <ul>{detail.consistency.map(item => <li key={item.id}><strong>{consistencyLabels[item.status]}</strong> · {item.title} ·
              {item.page ? item.page + "頁 · " : ""}段落 {item.paragraph}<p>{item.quote}</p></li>)}</ul>
          </details>}
          {(canDecide || active.tier === 1) && detail.contextual && <div className={styles.actions}>
            {canDecide && (Object.entries(decisionLabels) as [CandidateDecision, string][]).map(([value, label]) =>
              <button key={value} className={styles.secondary} disabled={busy || decision?.decision === value}
                onClick={() => onDecide(active.id, value, decision?.revision ?? 0)}>{label}にする</button>)}
            {active.tier === 1 && <button className={styles.primary} disabled={busy}
              onClick={() => onProposal(active)}>修正・承認の操作へ</button>}
          </div>}
        </> : <p className={styles.empty}>文書と段落を選ぶと、制度原文と根拠を確認できます。</p>}
      </div>
    </div>
  </section>;
}
