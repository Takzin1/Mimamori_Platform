import { useState, type FormEvent } from "react";
import type { timeline } from "@/lib/regulatory/temporal";
import type { simulate } from "@/lib/regulatory/simulation";
import styles from "@/styles/Regulatory.module.css";

export const temporalLabels = {
  ACTIVE: "施行・適用期間内", PLANNED: "施行・適用予定", ENDED: "適用終了", TRANSITION: "経過措置期間",
  SUPERSEDED: "後継版あり", OVERLAP: "適用期間の重複・要確認", UNKNOWN: "日付未確認",
};

export function TemporalPanel({ request, canRecord, regulations }: {
  request: (body: Record<string, unknown>) => Promise<Response>;
  canRecord: boolean;
  regulations: { version_id: string; title: string }[];
}) {
  const [data, setData] = useState<ReturnType<typeof timeline> | null>(null);
  const [day, setDay] = useState("");
  const [cutoff, setCutoff] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const load = async () => {
    const response = await request({ action: "timeline", ...(day ? { validOn: day } : {}),
      ...(cutoff ? { knownAt: cutoff + ":00+09:00" } : {}) });
    setData(await response.json());
  };

  async function handle(work: () => Promise<void>) {
    setBusy(true);
    setError("");
    try { await work(); } catch (err) { setError(err instanceof Error ? err.message : "取得できませんでした。"); }
    finally { setBusy(false); }
  }
  function record(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const field = (name: string) => String(fields.get(name) ?? "") || null;
    return handle(async () => {
      await request({ action: "temporal_record", versionId: field("version"), window: {
        ...(field("effectiveOn") ? { effectiveOn: field("effectiveOn") } : {}),
        ...(field("publicationOn") ? { publicationOn: field("publicationOn") } : {}),
        ...(field("promulgationOn") ? { promulgationOn: field("promulgationOn") } : {}),
        applicationFrom: field("applicationFrom"), applicationUntil: field("applicationUntil"),
        transitionFrom: field("transitionFrom"), transitionUntil: field("transitionUntil"), evidence: field("evidence"),
      } });
      await load();
    });
  }

  const entries = data?.entries.slice().sort((a, b) => (a.effective_date ?? "9999").localeCompare(b.effective_date ?? "9999")) ?? [];
  const planned = entries.filter(item => item.status === "PLANNED");
  const months = [...new Set(planned.map(item => (item.effectiveFrom ?? item.effective_date)?.slice(0, 7)))];
  return <>
    <section className={styles.panel}>
      <div className={styles.panelHeader}><h2>制度改定タイムライン</h2></div>
      <div className={styles.formGrid}>
        <label>制度上の基準日<input type="date" value={day} onChange={event => setDay(event.target.value)} /></label>
        <label>記録の参照日時（日本時間・任意）<input type="datetime-local" value={cutoff} onChange={event => setCutoff(event.target.value)} /></label>
        <button type="button" className={styles.primary} disabled={busy} onClick={() => handle(load)}>タイムラインを表示</button>
      </div>
      {error && <p className={styles.error} role="alert">{error}</p>}
      {data && <>
        <p className={styles.caption}>基準日 {data.validOn} · {data.unknownRegistrationCount} 版の登録日時は未記録</p>
        <ul className={styles.inventory}>{entries.map(reg => <li key={reg.version_id}>
          <strong>{reg.title}</strong><span>{temporalLabels[reg.status]}</span>
          <details><summary>{reg.version_id}</summary>
            <p>公布 {reg.promulgation_date ?? "未確認"} · 公表 {reg.publication_date ?? "未確認"} · 施行 {reg.effective_date ?? "未確認"}</p>
            <p>適用開始 {reg.temporal?.applicationFrom ?? "個別指定なし"} · 適用終了 {reg.temporal?.applicationUntil ?? "未確認"}</p>
            <p>経過措置 {reg.temporal?.transitionFrom ?? "未確認"} ～ {reg.temporal?.transitionUntil ?? "未確認"}</p>
            <p>取得 {reg.retrieved_at} · 登録 {reg.registered_at ?? "未記録"}</p>
            {reg.temporal && <p>担当者が記録した根拠　{reg.temporal.evidence}</p>}
          </details>
        </li>)}</ul>
      </>}
    </section>
    {data && <section className={styles.panel}>
      <div className={styles.panelHeader}><h2>施行・適用予定カレンダー</h2></div>
      {!months.length && <p>登録済みの予定はありません。</p>}
      {months.map(month => <div key={month} className={styles.calendarMonth}><h3>{month}</h3><ul className={styles.inventory}>
        {planned.filter(item => (item.effectiveFrom ?? item.effective_date)?.startsWith(month ?? "")).map(item =>
          <li key={item.version_id}><strong>{item.effectiveFrom ?? item.effective_date}</strong><span>{item.title}</span></li>)}</ul></div>)}
    </section>}
    {canRecord && regulations.length > 0 && <section className={styles.panel}>
      <div className={styles.panelHeader}><h2>出典に基づく適用期間の記録</h2></div>
      <form className={styles.formGrid} onSubmit={record}>
        <label>対象版<select name="version" required>{regulations.map(reg =>
          <option key={reg.version_id} value={reg.version_id}>{reg.title} · {reg.version_id}</option>)}</select></label>
        <label>施行日（訂正または補記）<input type="date" name="effectiveOn" /></label>
        <label>公布日（訂正または補記）<input type="date" name="promulgationOn" /></label>
        <label>公表日（訂正または補記）<input type="date" name="publicationOn" /></label>
        <label>適用開始日<input type="date" name="applicationFrom" /></label>
        <label>適用終了日（当日は対象外）<input type="date" name="applicationUntil" /></label>
        <label>経過措置の開始<input type="date" name="transitionFrom" /></label>
        <label>経過措置の終了（当日は対象外）<input type="date" name="transitionUntil" /></label>
        <label>根拠条項・公表資料<textarea name="evidence" required maxLength={800} /></label>
        <button className={styles.primary} disabled={busy}>根拠と期間を保存</button>
      </form>
    </section>}
  </>;
}

export function SimulationResult({ result }: { result: ReturnType<typeof simulate> }) {
  return <section className={styles.panel}>
    <div className={styles.panelHeader}><h2>適用前シミュレーション</h2><span className={styles.caption}>基準日 {result.validOn}</span></div>
    <div className={styles.metrics}>{Object.entries({
      "影響文書": result.summary.documents, "影響箇所": result.summary.segments, "直接影響": result.summary.direct,
      "間接影響": result.summary.indirect, "修正案候補": result.summary.proposed,
    }).map(([label, count]) => <div key={label}><span>{label}</span><strong>{count}</strong></div>)}</div>
    <ul className={styles.inventory}>{result.schedules.map(schedule => <li key={schedule.before + schedule.after}>
      <strong>{schedule.after}</strong><span>{temporalLabels[schedule.timing]}</span>
      <span>{schedule.daysToEffective === null ? "施行までの日数は未確認" :
        schedule.daysToEffective >= 0 ? "施行まで " + schedule.daysToEffective + "日" : "施行から " + -schedule.daysToEffective + "日"}</span>
    </li>)}</ul>
    <p className={styles.caption}>試算 {result.estimate.minutes}分（直接4分、間接2分、要確認5分と仮定）</p>
    <h3>未解決事項</h3>
    <ul className={styles.inventory}>
      {result.unresolved.map((item, index) => <li key={item.segmentId + index}>
        <strong>{item.documentId}</strong><span>{item.reason === "FUTURE" ? "施行日前" : "適用条件・根拠を要確認"}</span></li>)}
      {result.inconsistencies.map((item, index) => <li key={item.segmentId + index}>
        <strong>{"documentId" in item ? item.documentId : item.segmentId}</strong><span>推定 · {item.detail}</span></li>)}
    </ul>
    {result.transitionCandidates.length > 0 && <p>経過措置の確認候補　{result.transitionCandidates.join("、")}</p>}
    {!result.unresolved.length && !result.inconsistencies.length && <p>検出された確認候補はありません。</p>}
  </section>;
}
