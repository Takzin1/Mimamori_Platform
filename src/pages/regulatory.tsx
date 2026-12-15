import { useReviewClock } from "@/components/regulatory/useReviewClock";
import { ReviewWorkspace, type CandidateDetail } from "@/components/regulatory/ReviewWorkspace";
import type { RecordedDecision } from "@/lib/regulatory/queue";
import { ObligationPanel, TwinFindings } from "@/components/regulatory/ObligationPanel";
import type { regulatoryTwin } from "@/lib/regulatory/twin";
import type { ReviewAction, ReviewMetrics } from "@/lib/regulatory/telemetry";
import Head from "next/head";
import { createClient } from "@supabase/supabase-js";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { MonitoringPanel } from "@/components/regulatory/MonitoringPanel";
import { SimulationResult, TemporalPanel } from "@/components/regulatory/TemporalPanel";
import type { simulate } from "@/lib/regulatory/simulation";
import type { Verification } from "@/lib/regulatory/verification";
import type { WorkspaceView } from "@/lib/regulatory/views";
import type { ImpactKind } from "@/lib/regulatory/model";
import styles from "@/styles/Regulatory.module.css";

const labels: Record<ImpactKind, { icon: string; text: string; tone: string }> = {
  DIRECT_IMPACT: { icon: "●", text: "直接影響", tone: "red" },
  INDIRECT_IMPACT: { icon: "◆", text: "間接影響", tone: "orange" },
  POSSIBLE_IMPACT: { icon: "▲", text: "影響の可能性", tone: "yellow" },
  HUMAN_REVIEW_REQUIRED: { icon: "▲", text: "要確認", tone: "yellow" },
  NO_IMPACT: { icon: "○", text: "影響なし候補", tone: "gray" },
};
const states: Record<string, string> = {
  PROPOSED: "確認待ち", REVIEW_REQUIRED: "保留・再確認", APPROVED: "承認済み", REJECTED: "却下",
  VERIFIED: "反映・検証済み", CONFLICT: "版の競合", ROLLED_BACK: "反映取消済み",
};
const errors: Record<string, string> = {
  INDEPENDENT_VERIFICATION_BLOCKED: "独立検証により反映を停止しました。根拠と修正内容を確認してください。",
  DOCUMENT_PERMISSION_REQUIRED: "この文書の操作権限がありません。",
  SEPARATE_APPROVER_REQUIRED: "作成・編集したアカウントとは異なる承認担当者が必要です。",
  EDITOR_REQUIRED: "編集担当者の権限が必要です。",
  VERSION_NOT_OBSERVED_AS_OF: "その時点のシステム記録から指定版を確認できません。",
  RATE_LIMITED: "操作が集中しています。1分ほど待ってから再試行してください。",
  AUTH_REQUIRED: "ログインし直してください。", ORG_REQUIRED: "組織IDを確認してください。",
  ORG_MEMBERSHIP_REQUIRED: "この組織へのアクセス権がありません。", STORAGE_UNAVAILABLE: "保存先に接続できません。",
  DEMO_DISABLED: "この環境ではデモが無効です。", DEMO_EXPIRED: "デモを開始し直してください。",
  SOURCE_UNAVAILABLE: "取得元に接続できません。URLまたは履歴IDを確認してください。",
  SOURCE_NOT_ALLOWED: "取得元のURLが対応範囲外です。", INVALID_INPUT: "入力形式を確認してください。",
  DOCUMENT_VERSION_CONFLICT: "文書の版が更新されています。再分析してください。",
  CANDIDATE_DECISION_BLOCKS_REWRITE: "対象外・保留を解除してから修正してください。",
  OVERLAPPING_SPAN: "同じ位置に別の修正案があります。先に内容を照合してください。",
  SPAN_RANGE_MISMATCH: "指定した修正範囲を超えています。",
  CONCURRENT_UPDATE_RETRY: "別の操作が先に保存されました。内容を更新して再試行してください。",
  PROPOSAL_VERSION_CONFLICT: "修正案が更新されています。内容を確認してください。",
  COMPLEX_DOCX_PATCH: "書式を保持して反映できません。原本を確認して手動で修正してください。",
  PDF_TEXT_LAYER_REQUIRED: "PDFにテキスト層がありません。テキスト化してから登録してください。",
  EVIDENCE_OR_SCOPE_REQUIRED: "適用条件と根拠を担当者が確認してください。",
  PROPOSAL_EXISTS: "この箇所の修正案は既にあります。", INVALID_DOCX: "対応するDOCXファイルを指定してください。",
  EXTERNAL_DOCX_RELATIONSHIP: "外部参照を含まないDOCXを指定してください。",
  PDF_ANNOTATION_ONLY: "PDFは確認用の提案データを出力できます。",
  BEDROCK_UNAVAILABLE: "公開条文のモデル確認に接続できません。",
  BEDROCK_EVIDENCE_REVIEW_REQUIRED: "モデルが根拠を確認できませんでした。担当者が条文を確認してください。",
  LOCAL_REWRITE_UNAVAILABLE: "旧条文と一意に対応する局所修正案を作成できません。",
};
const relation: Record<string, string> = {
  AMENDS: "改定元", REFERENCES: "参照", APPLIES_TO: "適用候補", POTENTIALLY_AFFECTS: "影響候補",
  DEPENDS_ON: "含む", REQUIRES_REVIEW: "確認対象", REQUIRES_REWRITE: "修正候補",
  DERIVED_FROM: "根拠", SUPERSEDES: "後継版",
};
const diffNames: Record<string, string> = {
  ADDITION: "追加", DELETION: "削除", REPLACEMENT: "置換", RELOCATION: "移動", RENUMBERING: "番号変更",
  DEFINITION_CHANGE: "定義変更", NUMERIC_CHANGE: "数値変更", DEADLINE_CHANGE: "期限変更",
  OBLIGATION_CHANGE: "義務変更", EXCEPTION_CHANGE: "例外変更", REFERENCE_CHANGE: "参照変更",
  FORMAT_ONLY: "体裁のみ", UNKNOWN: "要精査",
};

type Credentials = { token: string; org?: string; demo: boolean };
type DashboardView = WorkspaceView & { bedrockEnabled: boolean; metricsEnabled?: boolean; reviewDecisions: RecordedDecision[]; sourceMonitor: {checkedAt: string | null; status: string | null}[] };
type Tab = "overview" | "timeline" | "register" | "history";
const tabs: { id: Tab; icon: string; label: string }[] = [
  { id: "overview", icon: "▦", label: "影響分析" }, { id: "register", icon: "▤", label: "文書・版の登録" },
  { id: "timeline", icon: "▥", label: "制度の時間軸" },
  { id: "history", icon: "◷", label: "監査証跡" },
];

async function call(credentials: Credentials | null, body: Record<string, unknown>) {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (credentials) {
    headers.Authorization = "Bearer " + credentials.token;
    if (credentials.demo) headers["x-regulatory-demo"] = "1";
    else headers["x-regulatory-org"] = credentials.org!;
  }
  const response = await fetch("/api/regulatory", { method: "POST", headers, body: JSON.stringify(body) });
  if (!response.ok) {
    const result = await response.json().catch(() => ({}));
    throw new Error(errors[result.error] ?? (response.status === 409 ? "競合を記録しました。表示を更新します。" :
      "処理できませんでした。" + (result.error ? " (" + result.error + ")" : "")));
  }
  return response;
}

async function browserFile(file: File) {
  if (!file.size || file.size > 1_500_000) throw new Error("1.5 MB以下のファイルを指定してください。");
  const match = /\.(txt|md|docx|pdf)$/i.exec(file.name);
  if (!match) throw new Error("DOCX、PDF、TXT、Markdownに対応しています。");
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 8192) binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
  return { format: match[1].toLowerCase(), content: btoa(binary) };
}

function Panel({ title, children, extra }: { title: string; children: ReactNode; extra?: ReactNode }) {
  return <section className={styles.panel}><div className={styles.panelHeader}><h2>{title}</h2>{extra}</div>{children}</section>;
}

function Changes({ before, after }: { before: string; after: string }) {
  let start = 0, end = 0;
  while (start < before.length && before[start] === after[start]) start++;
  while (end < before.length - start && end < after.length - start &&
    before[before.length - 1 - end] === after[after.length - 1 - end]) end++;
  return <div className={styles.split}>
    <div><span className={styles.caption}>変更前</span><p>{before.slice(0, start)}<del>{before.slice(start, before.length - end)}</del>{before.slice(before.length - end)}</p></div>
    <div><span className={styles.caption}>変更後</span><p>{after.slice(0, start)}<ins>{after.slice(start, after.length - end)}</ins>{after.slice(after.length - end)}</p></div>
  </div>;
}

export default function RegulatoryPage() {
  const [citationOpen, setCitationOpen] = useState(false);
  const [reviewDetail, setReviewDetail] = useState<CandidateDetail | null>(null);
  const [measurement, setMeasurement] = useState<string | null>(null);
  const [metrics, setMetrics] = useState<ReviewMetrics | null>(null);
  const [twinData, setTwinData] = useState<ReturnType<typeof regulatoryTwin> | null>(null);
  const [auth, setAuth] = useState<Credentials | null>(null);
  const [view, setView] = useState<DashboardView | null>(null);
  const [tab, setTab] = useState<Tab>("overview");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [fault, setFault] = useState("");
  const [before, setBefore] = useState("");
  const [after, setAfter] = useState("");
  const [selectedProposal, setSelectedProposal] = useState("");
  const [checked, setChecked] = useState<Verification | null>(null);
  const [validOn, setValidOn] = useState("");
  const [knownAt, setKnownAt] = useState("");
  const [simulation, setSimulation] = useState<ReturnType<typeof simulate> | null>(null);
  const [extraPairs, setExtraPairs] = useState<{ before: string; after: string }[]>([]);
  const [selection, setSelection] = useState("");
  const [changeSelection, setChangeSelection] = useState("");
  const [nodeId, setNodeId] = useState("");
  const [why, setWhy] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [edit, setEdit] = useState<string | null>(null);
  const [adapter, setAdapter] = useState("upload");
  const [docId, setDocId] = useState("");
  const [lawId, setLawId] = useState("");
  const [revision, setRevision] = useState("");
  const [revisions, setRevisions] = useState<{ law_revision_id: string; law_title: string;
    amendment_enforcement_date: string | null; amendment_promulgate_date: string | null }[]>([]);
  const [auditInfo, setAuditInfo] = useState<{ verified: boolean; events: { action: string; actor: string; timestamp: string; run_id: string }[] } | null>(null);
  const run = view?.run;
  const selectedCandidate = run?.recovery?.candidates.find(item => item.id === reviewDetail?.id);
  const canDecide = !!selectedCandidate && (auth?.demo || view?.access?.[selectedCandidate.documentId] === (view?.role === "reviewer" ? "approve" : "edit"));
  const active = run?.impacts.find(row => row.changeId + row.segmentId === selection);
  const change = run?.changes.find(item => item.id === (active?.changeId || changeSelection)) ?? run?.changes[0];
  const proposal = view?.proposals.find(item => item.patch.proposal_id === selectedProposal) || (active && view?.proposals.findLast(item => item.patch.segment_id === active.segmentId &&
    item.changeId === active.changeId && item.runId === run?.id) ||
    (active ? undefined : view?.proposals.find(item => item.runId === run?.id)));
  const editing = view?.role === "staff" || view?.role === "editor";
  const reviewing = view?.role === "reviewer";
  const canEditActive = auth?.demo || (editing && active && view?.access?.[active.documentId] === "edit");
  const canEditProposal = editing && proposal && view?.access?.[proposal.patch.document_id] === "edit";
  const canReviewProposal = auth?.demo || (reviewing && proposal && view?.access?.[proposal.patch.document_id] === "approve");
  const verification = checked ?? proposal?.verification;
  const proposalFormat = view?.documents.find(doc => doc.document_id === proposal?.patch.document_id)?.format;
  const roleName = reviewing ? "承認担当者" : editing ? "編集担当者" : "閲覧者";
  const targetReg = view?.regulations.find(item => item.version_id === run?.afterVersion);
  const oldReg = view?.regulations.find(item => item.version_id === run?.beforeVersion);
  const candidates = run?.impacts.filter(item => item.kind !== "NO_IMPACT") ?? [];
  const node = view?.graph?.nodes.find(item => item.id === nodeId);

  useEffect(() => {
    setCitationOpen(false);
    setWhy("");
    setConfirmed(false);
    setEdit(null);
    setChecked(null);
  }, [proposal?.decisionHash, proposal?.status, selection]);

  function track(event: ReviewAction, details: { durationMs?: number; candidateCount?: number } = {}) {
    if (!auth || !view?.metricsEnabled || !measurement) return;
    void call(auth, { action: "review_event", event, consent: true, sessionId: measurement,
      eventId: crypto.randomUUID(), ...details }).catch(() => {});
  }
  const activeStage: ReviewAction = citationOpen ? "CITATION_REVIEW" : edit !== null ? "MANUAL_REVIEW" : proposal ? "PROPOSAL_REVIEW" :
    (reviewDetail || selection) ? "IMPACT_SEARCH" : "AMENDMENT_REVIEW";
  useReviewClock(!!auth && !!measurement && !!view?.metricsEnabled && !busy && tab === "overview", activeStage,
    (event, durationMs) => track(event, { durationMs }));
  useEffect(() => {
    if (proposal?.patch.proposal_id) track("PROPOSAL_DISPLAY");
  }, [proposal?.patch.proposal_id]);

  const refresh = async (credentials: Credentials, runId?: string) => {
    const result: DashboardView = await (await call(credentials, { action: "view", ...(runId ? { runId } : {}) })).json();
    setView(result);
    if (selectedCandidate && result.run?.id === run?.id) {
      try { setReviewDetail(await (await call(credentials, { action: "candidate_detail", runId: result.run!.id, candidateId: selectedCandidate.id })).json()); }
      catch { setReviewDetail(null); }
    } else setReviewDetail(null);
    return result;
  };

  async function during(work: () => Promise<void>) {
    setBusy(true);
    setFault("");
    setMessage("");
    try { await work(); } catch (error) { setFault(error instanceof Error ? error.message : "処理に失敗しました。"); }
    finally { setBusy(false); }
  }
  const send = (body: Record<string, unknown>, success: string) => during(async () => {
    if (!auth) return;
    const started = performance.now();
    if (body.action === "analyze") track(run ? "REANALYZE" : "ANALYSIS_START");
    try {
      await call(auth, body);
    } catch (error) {
      await refresh(auth, run?.id).catch(() => {});
      throw error;
    }
    const reloaded = await refresh(auth, body.action === "analyze" ? undefined : run?.id);
    const durationMs = Math.min(180000, Math.round(performance.now() - started));
    if (body.action === "analyze" && measurement && view?.metricsEnabled) {
      // The start is recorded separately. Attach counts and elapsed API time as a single result sample.
      void call(auth, { action: "review_event", event: "ANALYSIS_RESULT", consent: true, sessionId: measurement,
        eventId: crypto.randomUUID(), durationMs, candidateCount: reloaded.run?.impacts.length ?? 0 }).catch(() => {});
    }
    if (body.action === "candidate_decide" && body.decision === "OUT_OF_SCOPE") track("UNNEEDED");
    if (body.action === "review") {
      const action = body.decision === "edit" ? "EDIT" : body.decision === "approve" ? "APPROVE" :
        body.decision === "reject" ? "REJECT" : null;
      if (action) track(action, { durationMs });
    }
    setMessage(success);
  });

  const startDemo = (scenario?: "workspace") => during(async () => {
    const { token } = await (await call(null, { action: "demo_start", ...(scenario ? { scenario } : {}) })).json();
    const credentials = { token, demo: true };
    if (scenario) await call(credentials, { action: "analyze", before: "demo-old", after: "demo-new", engine: "recovery" });
    await refresh(credentials);
    setAuth(credentials);
    setBefore("demo-old");
    setAfter("demo-new");
    setMessage(scenario ? "架空資料から確認キューを作成しました。" : "架空の改定2版と業務文書3件を登録しました。");
  });

  function login(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const org = String(form.get("org"));
    const email = String(form.get("email"));
    const password = String(form.get("password"));
    event.currentTarget.reset();
    return during(async () => {
      const client = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
        { auth: { persistSession: false, autoRefreshToken: false } });
      const { data, error } = await client.auth.signInWithPassword({ email, password });
      if (error || !data.session) throw new Error("メールアドレスとパスワードを確認してください。");
      const credentials = { org, token: data.session.access_token, demo: false };
      await refresh(credentials);
      setAuth(credentials);
    });
  }

  function register(event: FormEvent<HTMLFormElement>, document: boolean) {
    event.preventDefault();
    if (!auth) return;
    const fields = new FormData(event.currentTarget);
    const monitor = (event.nativeEvent as SubmitEvent).submitter?.getAttribute("data-submit") === "watch";
    const get = (name: string) => String(fields.get(name) ?? "").trim();
    return during(async () => {
      if (document) {
        const file = await browserFile(fields.get("file") as File);
        await call(auth, { action: "upload", input: {
          document_id: get("id"), title: get("title"), jurisdiction: get("jurisdiction"), service: get("service"),
          expectedVersion: view?.documents.find(item => item.document_id === get("id"))?.document_version ?? null, ...file,
        } });
      } else {
        const scope = { jurisdiction: get("jurisdiction"), services: get("services").split("、").map(value => value.trim()).filter(Boolean),
          conditions: get("conditions") };
        const meta = { document_id: get("id"), version_id: get("version"), title: get("title"),
          law_number: get("law_number") || null, document_type: get("type"), effective_date: get("effective") || null,
          promulgation_date: get("promulgation") || null, publication_date: get("publication") || null,
          source_url: get("url") || null, scope };
        if (monitor) {
          const input = adapter === "egov" ? { source: "egov", lawId: lawId || get("revision").split("_")[0], scope } :
            { source: adapter, meta: { ...meta, version_id: meta.version_id || "watch" } };
          await call(auth, { action: "monitor_register", input });
          setMessage("公式資料を監視対象に追加しました。");
          return;
        }
        const input = adapter === "egov" ? { adapter, revision: get("revision"), scope } :
          adapter === "upload" ? { adapter, source: get("source"), meta, ...await browserFile(fields.get("file") as File) } :
            { adapter, meta };
        await call(auth, { action: "ingest", input });
      }
      await refresh(auth, run?.id);
      setMessage("文書の版を登録しました。");
    });
  }

  const downloadFile = (body: Record<string, unknown>) => during(async () => {
    const started = performance.now();
    const response = await call(auth, body);
    const uri = URL.createObjectURL(await response.blob());
    const link = document.createElement("a");
    link.href = uri;
    link.download = /filename="([^"]+)"/.exec(response.headers.get("Content-Disposition") ?? "")?.[1] ?? "regulatory-export";
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(uri), 1000);
    if (body.action === "output") track("EXPORT", { durationMs: Math.min(180000, Math.round(performance.now() - started)) });
    setMessage("ファイルを出力しました。");
  });

  const review = (decision: string) => {
    if (!proposal) return;
    const demoReasons: Record<string, string> = { approve: "デモ確認", hold: "デモ保留", reject: "デモ却下" };
    return send({ action: "review", proposalId: proposal.patch.proposal_id, decision,
      decisionHash: proposal.decisionHash, reason: auth?.demo ? demoReasons[decision] : why,
      confirmed, ...(decision === "edit" ? { text: edit } : {}) }, "判断を記録しました。");
  };

  return <div className={styles.app}>
    <Head><title>制度改定管理 | 見守りくん</title><meta name="description" content="制度改定に伴う業務文書の影響分析と改訂管理" /></Head>
    <a className={styles.skip} href="#main">本文へ移動</a>
    <aside className={styles.sidebar}>
      <a className={styles.brand} href="/"><span aria-hidden className={styles.mark}>見</span><span>見守りくん<small>制度改定管理</small></span></a>
      <nav aria-label="制度改定管理">
        {tabs.map(item => <button key={item.id} className={item.id === tab ? styles.navActive : ""} aria-current={item.id === tab ? "page" : undefined}
          onClick={() => { setTab(item.id); setFault(""); setMessage(""); }}><span aria-hidden>{item.icon}</span>{item.label}</button>)}
      </nav>
      <div className={styles.sideBottom}>
        <span aria-hidden>◉</span><div>{auth?.demo ? "デモ環境" : auth?.org ?? "組織ワークスペース"}<small>{auth ? roleName : "ログイン前"}</small></div>
        {auth && <button onClick={() => { setAuth(null); setView(null); setAuditInfo(null); setMessage(""); setFault(""); setBefore(""); setAfter(""); setSelectedProposal(""); setSimulation(null); setTwinData(null); setMeasurement(null); setMetrics(null); setExtraPairs([]); setTab("overview"); }}>終了</button>}
      </div>
    </aside>
    <main id="main" className={styles.main}>
      <div className={styles.header}>
        <div><div className={styles.breadcrumb}>業務管理 <span>›</span> 制度改定</div>
          <h1>{tab === "overview" ? "改定影響ダッシュボード" : tab === "register" ? "文書・版の登録" : tab === "timeline" ? "制度の時間軸" : "監査証跡"}</h1>
          <p>{tab === "overview" ? "制度改定の差分と、確認・修正が必要な業務文書を確認できます。" :
            tab === "register" ? "制度文書の改定前後の版と、比較対象の業務文書を登録します。" :
            tab === "timeline" ? "制度上の基準日と、システムが記録した時点から版を確認します。" : "分析、判断、文書反映の記録を確認します。"}</p></div>
        {auth?.demo && <span className={styles.demoBadge}>架空データで実行中</span>}
      </div>
      {message && <p className={styles.message} role="status">{message}</p>}
      {fault && <p className={styles.error} role="alert">{fault}</p>}
      {!auth && <>
        <div className={styles.welcome}>
          <div><p className={styles.kicker}>制度改定から文書改訂まで</p><h2>変更が必要な箇所を、<br />根拠から確認する。</h2>
            <p>改定前後の制度文書を比較し、業務文書の該当箇所を探します。管理者は修正案を確認してから反映できます。</p>
            <button className={styles.primary} disabled={busy} onClick={() => startDemo()}>デモを開始 <span aria-hidden>→</span></button>
            <button className={styles.secondary} disabled={busy} onClick={() => startDemo("workspace")}>確認キューのデモ</button>
            <small>架空の制度とサンプル文書を使用します。</small>
          </div>
          <div className={styles.steps} aria-label="処理の流れ">
            <div><span aria-hidden>≋</span><div><strong>改定差分を比較</strong><small>版ごとの条文と施行日を確認</small></div></div>
            <div><span aria-hidden>◎</span><div><strong>影響箇所を特定</strong><small>文書内の段落と参照関係を表示</small></div></div>
            <div><span aria-hidden>✓</span><div><strong>確認・承認して反映</strong><small>対象箇所のみ修正し、証跡を保存</small></div></div>
          </div>
        </div>
        <Panel title="組織アカウントでログイン">
          <form className={styles.formGrid} onSubmit={login}>
            <label>組織ID<input name="org" required /></label><label>メールアドレス<input name="email" type="email" autoComplete="username" required /></label>
            <label>パスワード<input name="password" type="password" autoComplete="current-password" required /></label>
            <button className={styles.secondary} disabled={busy}>ログイン</button>
          </form>
        </Panel>
      </>}
      {auth && view && tab === "overview" && <>
        <div className={styles.metrics}>
          {[
            ["登録済みの改定版", Math.max(0, view.regulations.length - new Set(view.regulations.map(item => item.document_id)).size)], ["影響候補のある文書", new Set(candidates.map(item => item.documentId)).size],
            ["影響候補の箇所", new Set(candidates.map(item => item.segmentId)).size],
            ["確認待ち", view.proposals.filter(item => ["PROPOSED", "REVIEW_REQUIRED"].includes(item.status)).length],
            ["承認済み", view.proposals.filter(item => Boolean(item.approvedHash)).length],
          ].map(([label, value]) => <div key={label}><span>{label}</span><strong>{value}</strong></div>)}
        </div>
        {run?.recovery && <Panel title="対応状況">
          <p>修正候補 {run.recovery.candidates.filter(item => item.tier === 1).length}件 · 未解決 {run.recovery.candidates.filter(item => item.tier < 3 && !view.reviewDecisions.some(row => row.candidateId === item.id && row.decision !== "ON_HOLD")).length}件 · 反映済み {view.proposals.filter(item => item.status === "VERIFIED").length}件</p>
          <p className={styles.caption}>対応の目安 {targetReg?.effective_date ?? "未確認"} · 取得元の最終確認 {view.sourceMonitor.flatMap(item => item.checkedAt ? [item.checkedAt] : []).sort().at(-1) ?? "確認記録なし"}
            {view.sourceMonitor.some(item => item.status === "ERROR") && " · 取得に失敗した資料があります"}</p>
        </Panel>}
        <Panel title="比較する版" extra={targetReg && <span className={styles.caption}>施行日 {targetReg.effective_date ?? "未確認"}</span>}>
          <div className={styles.formGrid}>
            <label>改定前<select aria-label="改定前" value={before} onChange={event => setBefore(event.target.value)}><option value="">選択してください</option>
              {view.regulations.map(reg => <option key={reg.version_id} value={reg.version_id}>{reg.title} · {reg.version_id}</option>)}</select></label>
            <label>改定後<select aria-label="改定後" value={after} onChange={event => setAfter(event.target.value)}><option value="">選択してください</option>
              {view.regulations.map(reg => <option key={reg.version_id} value={reg.version_id}>{reg.title} · {reg.version_id}</option>)}</select></label>
            <label>制度上の基準日<input type="date" value={validOn} onChange={event => setValidOn(event.target.value)} /></label>
            <label>記録の参照日時（日本時間・任意）<input type="datetime-local" value={knownAt} onChange={event => setKnownAt(event.target.value)} /></label>
            {view.role !== "viewer" && <button className={styles.primary} disabled={busy || !before || !after || before === after} onClick={() => {
              setSelection(""); setChangeSelection(""); setNodeId(""); setSelectedProposal("");
              return send({ action: "analyze", before, after, ...(validOn ? { validOn } : {}),
                ...(knownAt ? { knownAt: knownAt + ":00+09:00" } : {}) }, "影響範囲を分析しました。");
            }}>{run ? "再分析" : "影響を分析"} <span aria-hidden>→</span></button>}
            <button className={styles.secondary} disabled={busy || !before || !after || before === after || extraPairs.some(pair => !pair.before || !pair.after || pair.before === pair.after)}
              onClick={() => during(async () => {
                setSimulation(await (await call(auth, { action: "simulate", pairs: [{ before, after }, ...extraPairs],
                  ...(validOn ? { validOn } : {}), ...(knownAt ? { knownAt: knownAt + ":00+09:00" } : {}) })).json());
              })}>適用前に試算</button>
            <button className={styles.secondary} disabled={busy || !before || !after || before === after ||
              extraPairs.some(pair => !pair.before || !pair.after || pair.before === pair.after)}
              onClick={() => during(async () => {
                setTwinData(await (await call(auth, { action: "twin", pairs: [{ before, after }, ...extraPairs],
                  ...(validOn ? { validOn } : {}), ...(knownAt ? { knownAt: knownAt + ":00+09:00" } : {}) })).json());
              })}>義務と文書の整合性を試算</button>
          </div>
          {view.role !== "viewer" && <div className={styles.actions}>
            <button className={styles.secondary} disabled={busy || !before || !after || before === after} onClick={() => {
              setSelection(""); setChangeSelection(""); setNodeId(""); setSelectedProposal(""); setReviewDetail(null);
              return send({ action: "analyze", engine: "recovery", before, after, ...(validOn ? { validOn } : {}),
                ...(knownAt ? { knownAt: knownAt + ":00+09:00" } : {}) }, "根拠を照合し、確認候補をまとめました。");
            }}>{run?.recovery ? "確認キューを再分析（試験）" : "確認キューを作成（試験）"}</button>
            <button className={styles.secondary} disabled={busy || !before || !after || before === after} onClick={() => {
              setSelection(""); setChangeSelection(""); setNodeId(""); setSelectedProposal("");
              return send({ action: "analyze", engine: "evidence", before, after, ...(validOn ? { validOn } : {}),
                ...(knownAt ? { knownAt: knownAt + ":00+09:00" } : {}) }, "試験方式で抽出理由をまとめました。");
            }}>義務・根拠で比較（試験）</button>
            <a href="/regulatory-errors">公開資料での評価と失敗例</a>
          </div>}
          <details className={styles.pastRun}><summary>複数の改定を重ねて試算</summary>
            {extraPairs.map((pair, index) => <div className={styles.formGrid} key={index}>
              {(["before", "after"] as const).map(side => <label key={side}>{side === "before" ? "追加の改定前" : "追加の改定後"}
                <select value={pair[side]} onChange={event => setExtraPairs(items => items.map((item, position) =>
                  position === index ? { ...item, [side]: event.target.value } : item))}>
                  <option value="">選択してください</option>{view.regulations.map(reg => <option value={reg.version_id} key={reg.version_id}>{reg.title} · {reg.version_id}</option>)}
                </select></label>)}
              <button className={styles.secondary} onClick={() => setExtraPairs(items => items.filter((_, position) => position !== index))}>比較を削除</button>
            </div>)}
            {extraPairs.length < 4 && <button className={styles.secondary}
              onClick={() => setExtraPairs(items => [...items, { before: "", after: "" }])}>比較を追加</button>}
          </details>
          {view.runs.length > 1 && <label className={styles.pastRun}>過去の分析<select value={run?.id} onChange={event => {
            const value = event.target.value;
            setSelection(""); setChangeSelection(""); setNodeId(""); setSelectedProposal(""); return during(async () => { await refresh(auth, value); });
          }}>{view.runs.map(result => <option key={result.id} value={result.id}>{result.asOf} · {result.beforeVersion} → {result.afterVersion} · {result.id.slice(0, 8)}</option>)}</select></label>}
        </Panel>
        {simulation && <SimulationResult result={simulation} />}
        {twinData && <TwinFindings twin={twinData} />}
        {view.metricsEnabled && <Panel title="確認操作の計測">
          <label className={styles.check}><input type="checkbox" checked={!!measurement} onChange={event => {
            setMeasurement(event.target.checked ? crypto.randomUUID() : null);
            setMetrics(null);
          }} />実証用の操作計測に同意する</label>
          <p className={styles.caption}>90日以内の操作種類・所要時間・確認数を集計します。文書や入力欄の本文は送信しません。</p>
          {measurement && <button className={styles.secondary} onClick={() => during(async () => {
            setMetrics(await (await call(auth, { action: "review_metrics" })).json());
          })}>自分の操作集計を表示</button>}
          {metrics && <p>操作 {metrics.samples}件 · 確認箇所 {metrics.candidates}件 · 手動修正 {metrics.edits}件 ·
            操作計測 {Math.round(metrics.measuredOperationMs / 1000)}秒 ·
            出力までの経過 {metrics.completedSessions}回、合計 {Math.round(metrics.sessionElapsedMs / 1000)}秒</p>}
        </Panel>}
        {run?.obligationEvidence && <ObligationPanel evidence={run.obligationEvidence} changeId={change?.id} />}
        {run && <>
          {run.indexStats && <p className={styles.caption} aria-label="索引処理結果">
            再計算 {run.indexStats.embedded} 箇所 · 再利用 {run.indexStats.reused} 箇所 · 削除 {run.indexStats.deleted} 箇所
            {run.indexStats.invalidatedDocuments.length > 0 && " · 再評価対象 " + run.indexStats.invalidatedDocuments.join("、")}
          </p>}
          <div className={styles.analysisGrid}>
            <Panel title="文書別の影響箇所" extra={<span className={styles.caption}>{run.impacts.length} 件の検索結果</span>}>
              {run.impacts.length === 0 && <p className={styles.empty}>表示する影響候補がありません。</p>}
              <div className={styles.heatmap}>
                {Array.from(new Set(run.impacts.map(item => item.documentId))).map(key => <div key={key} className={styles.heatDoc}>
                  <h3>{run.impacts.find(item => item.documentId === key)?.title}</h3>
                  {run.impacts.filter(item => item.documentId === key).map(item => {
                    const key = item.changeId + item.segmentId;
                    const label = labels[item.kind];
                    return <button type="button" key={key} aria-pressed={selection === key}
                      onClick={() => { setSelection(key); setSelectedProposal(""); setNodeId("segment:" + item.segmentId); }}>
                      <span className={styles[label.tone]}>{label.icon} {label.text}</span>
                      <span>段落 {item.segment.paragraph_index + 1}{item.segment.page_number ? " · " + item.segment.page_number + "頁" : ""}</span>
                    </button>;
                  })}
                </div>)}
              </div>
            </Panel>
            <Panel title="改定前後の比較" extra={change && <span className={styles.caption}>{(change.after ?? change.before)?.label}</span>}>
              {!change && <p className={styles.empty}>差分は検出されませんでした。</p>}
              {change && <>
                <label className={styles.changePicker}>改定箇所<select value={change.id} onChange={event => { setSelection(""); setSelectedProposal(""); setChangeSelection(event.target.value); }}>
                  {run.changes.map(item => <option key={item.id} value={item.id}>{(item.after ?? item.before)?.label} · {item.kinds.map(kind => diffNames[kind]).join("、")}</option>)}
                </select></label>
                <Changes before={change.before?.text ?? ""} after={change.after?.text ?? ""} />
                <div className={styles.evidence}>{oldReg?.source_url && <a href={oldReg.source_url} target="_blank" rel="noreferrer">改定前の原文 ↗</a>}
                  {targetReg?.source_url && <a href={targetReg.source_url} target="_blank" rel="noreferrer">改定後の原文 ↗</a>}
                  {targetReg?.source === "synthetic" && <span>出典は架空の制度文書</span>}
                  <span>対象地域 {targetReg?.jurisdiction ?? "不明"}</span>
                  <span>対象サービス {targetReg?.scope.services.join("、") || "要確認"}</span>
                  {targetReg?.scope.conditions && <span>適用条件 {targetReg.scope.conditions}</span>}
                </div>
              </>}
            </Panel>
          </div>
          {active && <Panel title={active.title + " · 段落 " + (active.segment.paragraph_index + 1)}
            extra={<span className={styles[labels[active.kind].tone]}>{labels[active.kind].icon} {labels[active.kind].text}</span>}>
            {active.segment.heading_path.length > 0 && <p className={styles.caption}>{active.segment.heading_path.join(" › ")}</p>}
            {proposal && proposal.patch.segment_id === active.segmentId ? <Changes before={proposal.patch.original_text} after={proposal.patch.proposed_text} /> : <p className={styles.quote}>{active.segment.text}</p>}
            <div className={styles.evidence}>
              <span>{active.evidence.join("、") || "明示的な根拠は未確認"}</span>
              <span>適用条件 {({ MATCH: "登録条件と一致", FUTURE: "施行日前", UNKNOWN: "要確認", OUT_OF_SCOPE: "対象外" })[active.applicability]}</span>
              <span>文字列の類似度 {active.scores.vector.toFixed(3)}</span>
            </div>
            {canEditActive && active.kind === "DIRECT_IMPACT" && (!proposal || ["REJECTED", "CONFLICT"].includes(proposal.status)) &&
              <div className={styles.actions}>
                <button className={styles.primary} disabled={busy} onClick={() => send({ action: "propose", runId: run.id,
                  changeId: active.changeId, segmentId: active.segmentId }, "根拠付きの修正案を作成しました。")}>修正案を作成</button>
                {view.bedrockEnabled && oldReg?.source === "egov" && targetReg?.source === "egov" &&
                  <button className={styles.secondary} disabled={busy} onClick={() => send({ action: "propose", runId: run.id,
                    changeId: active.changeId, segmentId: active.segmentId, assist: "bedrock" }, "公開条文を照合し、修正案を作成しました。")}>公開条文をモデルでも確認</button>}
              </div>}
          </Panel>}
          </>}
          {run?.recovery && <ReviewWorkspace key={run.id} candidates={run.recovery.candidates} documents={view.documents}
            decisions={view.reviewDecisions} detail={reviewDetail} busy={busy} complete={run.recovery.complete}
            canDecide={canDecide}
            onChoose={item => during(async () => {
              const loaded = await (await call(auth, { action: "candidate_detail", runId: run.id, candidateId: item.id })).json();
              setReviewDetail(loaded);
            })}
            onDecide={(candidateId, decision, expectedRevision) => send({ action: "candidate_decide", runId: run.id,
              candidateId, decision, expectedRevision }, "確認状況を更新しました。")}
            onProposal={item => {
              setSelectedProposal(""); setSelection(item.changeId + item.segmentId);
              document.getElementById("patch-review")?.scrollIntoView({ block: "center" });
            }} />}
          {measurement && view.metricsEnabled && <div className={styles.actions}>
            <button className={styles.secondary} onClick={() => downloadFile({ action: "review_export", format: "json" })}>操作計測をJSONで出力</button>
            <button className={styles.secondary} onClick={() => downloadFile({ action: "review_export", format: "csv" })}>操作計測をCSVで出力</button>
          </div>}
          <div id="patch-review" />
          <Panel title="確認・承認">
            {view.proposals.length > 0 && <label>修正案キュー<select value={proposal?.patch.proposal_id ?? ""}
              onChange={event => { setSelectedProposal(event.target.value); setSelection(""); }}>
              <option value="">修正案を選択</option>
              {view.proposals.map(item => <option key={item.patch.proposal_id} value={item.patch.proposal_id}>
                {view.documents.find(doc => doc.document_id === item.patch.document_id)?.title ?? item.patch.document_id} · {states[item.status]} · {item.patch.proposal_id.slice(0, 8)}
              </option>)}
            </select></label>}
            {!proposal && <p className={styles.empty}>文書別の影響箇所から修正案を確認できます。</p>}
            {proposal && <div className={styles.review}>
              <div className={styles.reviewHead}><strong>状態　{states[proposal.status]}</strong><span className={styles.caption}>{proposal.patch.change_reason}</span></div>
              <details onToggle={event => { setCitationOpen(event.currentTarget.open); if (event.currentTarget.open) track("CITATION_OPEN"); }}><summary>根拠条項を確認</summary>{proposal.patch.source_citations.map(item => <p key={item.version_id}>
                <strong>{item.version_id}</strong> · {item.path}<br />{item.quote}</p>)}{proposal.patch.risk_flags.some(flag => flag.startsWith("BEDROCK_")) &&
                <p>モデルが追加確認を推奨しました。条文と業務上の適用条件を確認してください。</p>}</details>
              {!active && <Changes before={proposal.patch.original_text} after={proposal.patch.proposed_text} />}
              <div className={styles.evidence}><strong>独立検証　{verification ? ({
                VERIFIED: "根拠・変更範囲を照合済み", WARNING: "注意事項あり", CONTRADICTION: "矛盾を検出",
                MISSING_EVIDENCE: "証拠不足", UNSUPPORTED_STRUCTURE: "自動反映対象外", HUMAN_REVIEW_REQUIRED: "人による確認が必要",
              })[verification.status] : "未確認"}</strong>
                {verification?.retainedSegments !== undefined && <span>未変更 {verification.retainedSegments} 箇所</span>}
                {proposal.status !== "VERIFIED" && <button className={styles.secondary} disabled={busy}
                  onClick={() => during(async () => {
                    setChecked(await (await call(auth, { action: "verify", proposalId: proposal.patch.proposal_id })).json());
                  })}>根拠と構造を再検証</button>}</div>
              {canEditProposal && ["PROPOSED", "REVIEW_REQUIRED"].includes(proposal.status) && <>
                <label>編集理由<textarea value={why} onChange={event => setWhy(event.target.value)} /></label>
                <label>修正文<textarea value={edit ?? proposal.patch.proposed_text} onChange={event => setEdit(event.target.value)} /></label>
                <button className={styles.secondary} disabled={busy || edit === null || !why.trim()} onClick={() => review("edit")}>修正を保存して再確認</button>
              </>}
              {canReviewProposal && <>
                {["PROPOSED", "REVIEW_REQUIRED"].includes(proposal.status) && <>
                  {!auth.demo && <label>判断理由<textarea value={why} onChange={event => setWhy(event.target.value)} maxLength={1500} /></label>}
                  <label className={styles.check}><input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} />
                    根拠、適用条件、修正内容を確認しました</label>
                  <div className={styles.actions}>
                    <button className={styles.primary} disabled={busy || !confirmed || (!auth.demo && !why.trim())} onClick={() => review("approve")}>承認する</button>
                    <button className={styles.secondary} disabled={busy || (!auth.demo && !why.trim())} onClick={() => review("hold")}>保留</button>
                    <button className={styles.secondary} disabled={busy || (!auth.demo && !why.trim())} onClick={() => review("reject")}>却下</button>
                  </div>
                </>}
                {proposal.status === "APPROVED" && proposalFormat !== "pdf" &&
                  <button className={styles.primary} disabled={busy || (!!verification && verification.status !== "VERIFIED" && verification.status !== "WARNING")}
                  onClick={() => send({ action: "apply", proposalId: proposal.patch.proposal_id }, "改訂版を作成し、未変更箇所を照合しました。")}>承認内容を文書に反映</button>}
                {(proposal.status === "VERIFIED" || proposalFormat === "pdf") && <button className={styles.primary} disabled={busy}
                  onClick={() => downloadFile({ action: "output", proposalId: proposal.patch.proposal_id })}>{proposalFormat === "pdf" ? "PDF確認用データを出力" : "改訂済み文書を出力"}</button>}
                {proposal.status === "VERIFIED" && <div className={styles.actions}>
                  {!auth.demo && <label>取消理由<input value={why} onChange={event => setWhy(event.target.value)} /></label>}
                  <button className={styles.secondary} disabled={busy || (!auth.demo && !why.trim())}
                    onClick={() => send({ action: "rollback", proposalId: proposal.patch.proposal_id, reason: auth.demo ? "デモ取消" : why }, "反映前の内容を新しい版として保存しました。")}>反映を取り消す</button>
                </div>}
              </>}
            </div>}
          </Panel>
          {run && <Panel title="影響のつながり">
            <div className={styles.graph}>
              {([["regulation", "revision", "clause", "change"], ["document", "segment"], ["proposal", "approval"]]).map((kinds, index) =>
                <div key={index}><h3>{["制度文書・条項", "業務文書・段落", "修正案・承認"][index]}</h3>
                  {view.graph?.nodes.filter(item => kinds.includes(item.kind)).map(item =>
                    <button key={item.id} aria-pressed={nodeId === item.id} onClick={() => setNodeId(item.id)}>{item.label}</button>)}</div>)}
            </div>
            {node && <div className={styles.graphDetail}><strong>{node.label}</strong><p>{node.detail}</p>
              {node.sourceUrl && <a href={node.sourceUrl} target="_blank" rel="noreferrer">原文 ↗</a>}
              <ul>{view.graph?.edges.filter(edge => edge.from === node.id || edge.to === node.id).map(edge => {
                const related = view.graph?.nodes.find(item => item.id === (edge.from === node.id ? edge.to : edge.from));
                return <li key={edge.from + edge.to + edge.type + edge.origin}>{edge.from === node.id ? "→ " : "← "}{relation[edge.type]}{" "}
                  {edge.origin && <span>{({ EXPLICIT: "明示参照", INFERRED: "推定", CONFIRMED: "担当者確認済み" })[edge.origin]} · {edge.evidence} </span>}
                  {related && <button onClick={() => setNodeId(related.id)}>{related.label}</button>}</li>;
              })}</ul>
            </div>}
            {!!view.graph?.cycles.length && <p className={styles.caption}>循環参照　{view.graph.cycles.join(" / ")}</p>}
          </Panel>}
      </>}
      {auth && view && tab === "timeline" && <>
        <TemporalPanel request={body => call(auth, body)} regulations={view.regulations} canRecord={reviewing && !auth.demo} />
        {reviewing && !auth.demo && <MonitoringPanel request={body => call(auth, body)} />}
      </>}
      {auth && view && tab === "register" && <>
        {auth.demo && <p className={styles.message}>デモ用の制度文書と業務文書は登録済みです。</p>}
        {!auth.demo && reviewing &&
          <Panel title="制度文書">
            <form className={styles.formGrid} onSubmit={event => register(event, false)}>
              <label>取得方法<select value={adapter} onChange={event => setAdapter(event.target.value)}>
                <option value="upload">ファイルを登録</option><option value="egov">e-Gov 法令履歴ID</option>
                <option value="mhlw">厚生労働省の公式PDF</option><option value="fee">介護報酬の公式PDF</option>
              </select></label>
              {adapter === "egov" ? <>
                <label>法令ID（履歴を探す場合）<input value={lawId} onChange={event => { setLawId(event.target.value); setRevisions([]); }} /></label>
                <button type="button" className={styles.secondary} disabled={busy || !/^[0-9]{3}[A-Z0-9]{12}$/.test(lawId)}
                  onClick={() => during(async () => {
                    const result = await (await call(auth, { action: "egov_revisions", lawId })).json();
                    setRevisions(result.revisions);
                    setMessage(result.revisions.length + " 件の法令履歴を取得しました。");
                  })}>法令履歴を検索</button>
                {revisions.length > 0 && <label>履歴から選択<select value={revision} onChange={event => setRevision(event.target.value)}>
                  <option value="">選択してください</option>
                  {revisions.map(item => <option value={item.law_revision_id} key={item.law_revision_id}>
                    {item.law_title} · {item.amendment_enforcement_date ?? "施行日未確定"} · {item.law_revision_id}
                  </option>)}</select></label>}
                <label>法令履歴ID<input name="revision" value={revision} onChange={event => setRevision(event.target.value)} required /></label>
              </> : <>
                <label>制度文書ID<input name="id" required pattern="[A-Za-z0-9][A-Za-z0-9_-]{0,79}" /></label>
                <label>版ID<input name="version" required pattern="[A-Za-z0-9][A-Za-z0-9_-]{0,79}" /></label>
                <label>制度文書名<input name="title" required maxLength={160} /></label>
                <label>文書種別<input name="type" required placeholder="例：条例" /></label>
                <label>法令番号<input name="law_number" /></label><label>原文URL<input name="url" type="url" required={adapter !== "upload"} /></label>
                <label>施行日<input name="effective" type="date" /></label>
                <label>公布日<input name="promulgation" type="date" /></label><label>公表日<input name="publication" type="date" /></label>
                {adapter === "upload" && <><label>取得元<select name="source"><option value="upload">組織による登録</option>
                  <option value="municipal">自治体</option><option value="mhlw">厚生労働省</option><option value="fee">介護報酬</option></select></label>
                  <label>ファイル<input name="file" type="file" required accept=".docx,.pdf,.txt,.md" /></label></>}
              </>}
              <label>適用地域<input key={adapter} name="jurisdiction" defaultValue={adapter === "egov" ? "全国" : ""}
                readOnly={adapter === "egov"} required placeholder="全国または地域名" /></label>
              <label>対象サービス<input name="services" placeholder="通所介護、訪問介護" /></label>
              <label>適用条件・例外<input name="conditions" maxLength={1500} /></label>
              <button className={styles.primary} disabled={busy}>制度文書を登録</button>
              {adapter !== "upload" && <button className={styles.secondary} disabled={busy} data-submit="watch" formNoValidate>監視対象に追加</button>}
            </form>
          </Panel>}
          {!auth.demo && editing && <Panel title="業務文書">
            <form className={styles.formGrid} onSubmit={event => register(event, true)}>
              <label>文書ID<input name="id" value={docId} onChange={event => setDocId(event.target.value)}
                pattern="[A-Za-z0-9][A-Za-z0-9_-]{0,79}" required /></label>
              <label>文書名<input name="title" maxLength={160} required /></label><label>地域<input name="jurisdiction" required /></label>
              <label>サービス種別<input name="service" required /></label><label>ファイル<input name="file" type="file" required accept=".docx,.pdf,.txt,.md" /></label>
              <button className={styles.primary} disabled={busy}>{view.documents.some(item => item.document_id === docId) ? "新しい版を登録" : "業務文書を登録"}</button>
            </form>
          </Panel>}
        <Panel title="登録済みの文書">
          <ul className={styles.inventory}>
            {view.regulations.map(item => <li key={item.version_id}><strong>{item.title}</strong><span>{item.version_id} · 施行 {item.effective_date ?? "未確認"}</span>
              {view.role === "reviewer" && <button className={styles.secondary} disabled={busy}
                onClick={() => downloadFile({ action: "source", versionId: item.version_id })}>原文を保存</button>}</li>)}
            {view.documents.map(item => <li key={item.document_id}><strong>{item.title}</strong><span>{item.format.toUpperCase()} · {item.segmentCount} 箇所</span></li>)}
          </ul>
        </Panel>
      </>}
      {auth && view && tab === "history" && <Panel title="証跡の確認">
        {view.role !== "reviewer" ? <p>監査証跡を閲覧できるのは管理者です。</p> : <>
          <div className={styles.actions}>
            <button className={styles.primary} disabled={busy} onClick={() => during(async () => {
              setAuditInfo(await (await call(auth, { action: "audit", format: "json" })).json());
            })}>証跡を確認</button>
            <button className={styles.secondary} disabled={busy} onClick={() => downloadFile({ action: "audit", format: "json" })}>JSONを出力</button>
            <button className={styles.secondary} disabled={busy} onClick={() => downloadFile({ action: "audit", format: "csv" })}>CSVを出力</button>
          </div>
          {auditInfo && <><p className={styles.message}>{auditInfo.events.length} 件の証跡をハッシュ照合しました。</p>
            <ul className={styles.inventory}>{[...auditInfo.events].reverse().map(item => <li key={item.run_id}>
              <strong>{({ "demo.start": "デモ開始", ingest: "制度文書を登録", upload: "業務文書を登録", analyze: "影響分析",
                propose: "修正案作成", review: "管理者の判断", apply: "改訂版を作成", rollback: "反映取消",
                "command.error": "操作エラー" } as Record<string, string>)[item.action] ?? item.action}</strong>
              <span>{new Date(item.timestamp).toLocaleString("ja-JP")} · {item.actor}</span></li>)}</ul></>}
        </>}
      </Panel>}
    </main>
  </div>;
}
