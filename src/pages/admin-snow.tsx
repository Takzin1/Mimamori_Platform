import Head from "next/head";
import { useRouter } from "next/router";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  DashboardFilters,
  DashboardStatus,
  DashboardTriage,
  elapsedLabel,
  escapeCsvCell,
  filterDashboardReports,
} from "@/lib/snow-dashboard";
import styles from "@/styles/AdminSnow.module.css";

type CaseEvent = {
  id: number;
  event_type: string;
  actor_type: string;
  actor_id: string | null;
  delivery_status: "pending" | "sent" | "failed" | null;
  detail: Record<string, unknown> | null;
  created_at: string;
};

type Report = {
  id: number;
  name: string;
  area: string | null;
  items: string[];
  other_text: string | null;
  normalized_text: string | null;
  short_summary: string | null;
  ai_signals: string[];
  ai_confidence: "high" | "medium" | "low" | null;
  ai_needs_confirmation: boolean;
  ai_confirmation_question: string | null;
  ai_mode: "bedrock" | "fallback" | "not_used";
  ai_model_id: string | null;
  triage_level: DashboardTriage;
  triage_reasons: string[];
  response_status: DashboardStatus;
  assigned_to: string | null;
  acknowledged_at: string | null;
  responder_note: string | null;
  updated_at: string;
  created_at: string;
  events: CaseEvent[];
};

type Summary = {
  total: number;
  pending: number;
  inProgress: number;
  resolved: number;
  today: number;
  urgentOpen: number;
  priorityOpen: number;
  unassignedOpen: number;
  oldestOpenMinutes: number;
  bedrockCount: number;
  fallbackCount: number;
  bedrockRate: number;
};

type Data = {
  summary: Summary;
  categoryCounts: Record<string, number>;
  areaSummary: {
    area: string;
    total: number;
    pending: number;
    critical: number;
    risk: string;
  }[];
  reports: Report[];
  operationsSummary: string;
  generatedAt: string;
};

type NormalizerHealth = {
  ok: boolean;
  mode: "bedrock" | "fallback";
  modelId: string | null;
  latencyMs: number;
  standardJapanese: string;
  shortSummary: string;
  errorCode?: string;
};

const STATUS_LABEL: Record<DashboardStatus, string> = {
  pending: "未対応",
  in_progress: "対応中",
  resolved: "支援完了",
};

const TRIAGE_LABEL: Record<DashboardTriage, string> = {
  urgent_confirmation: "至急確認",
  priority: "優先",
  normal: "通常",
};

const AI_MODE_LABEL: Record<Report["ai_mode"], string> = {
  bedrock: "Amazon Bedrock",
  fallback: "安全フォールバック",
  not_used: "選択式・AI未使用",
};

const NORMALIZER_ERROR_LABEL: Record<string, string> = {
  not_configured: "VercelのAWS接続設定が未完了",
  http_401: "AWS署名シークレットが一致していません",
  http_403: "AWS側で呼び出しが拒否されました",
  http_500: "Bedrockのモデル呼び出しに失敗しました",
  http_502: "AWS APIが一時的に応答していません",
  http_503: "AWS APIが一時的に利用できません",
  timeout: "AWS応答がタイムアウトしました",
  aws_normalizer_unavailable: "AWS接続を確認してください",
};

const EVENT_LABEL: Record<string, string> = {
  created: "報告を受信",
  status_changed: "対応状態を更新",
  case_claimed: "担当者が案件を引受",
  case_handed_off: "担当を引継ぎ",
  case_completed: "支援完了",
  case_reopened: "案件を再開",
  case_reset: "案件を未対応へ戻す",
  case_updated: "案件情報を更新",
  notification_sent: "通知を送信",
  escalation_sent: "再通知を送信",
  escalation_failed: "再通知に失敗",
};

const DEFAULT_FILTERS: DashboardFilters = {
  status: "open",
  triage: "all",
  area: "all",
  query: "",
};

export default function AdminSnow() {
  const router = useRouter();
  const [password, setPassword] = useState("");
  const [authed, setAuthed] = useState(false);
  const [data, setData] = useState<Data | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [responderName, setResponderName] = useState("");
  const [filters, setFilters] = useState<DashboardFilters>(DEFAULT_FILTERS);
  const [expandedId, setExpandedId] = useState<number | null>(null);
  const [activeCaseId, setActiveCaseId] = useState<number | null>(null);
  const [updatingId, setUpdatingId] = useState<number | null>(null);
  const [noteDrafts, setNoteDrafts] = useState<Record<number, string>>({});
  const [checkingNormalizer, setCheckingNormalizer] = useState(false);
  const [normalizerHealth, setNormalizerHealth] =
    useState<NormalizerHealth | null>(null);

  useEffect(() => {
    const saved = window.localStorage.getItem("mimamori:snow-admin:operator");
    if (saved) setResponderName(saved.slice(0, 100));
  }, []);

  useEffect(() => {
    if (responderName.trim()) {
      window.localStorage.setItem(
        "mimamori:snow-admin:operator",
        responderName.trim(),
      );
    }
  }, [responderName]);

  useEffect(() => {
    if (!router.isReady) return;
    const rawCaseId = router.query["case"];
    const parsedCaseId = Number(
      Array.isArray(rawCaseId) ? rawCaseId[0] : rawCaseId,
    );
    setActiveCaseId(
      Number.isInteger(parsedCaseId) && parsedCaseId > 0 ? parsedCaseId : null,
    );
  }, [router.isReady, router.query]);

  const load = useCallback(async (pw: string, silent = false) => {
    if (!silent) setLoading(true);
    setError("");
    try {
      const response = await fetch("/api/snow-admin", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password: pw, action: "data" }),
      });
      if (response.status === 401) {
        setAuthed(false);
        setError("管理パスワードを確認してください");
        return;
      }
      if (!response.ok) throw new Error("dashboard_load_failed");
      const payload = (await response.json()) as Data;
      setData(payload);
      setAuthed(true);
    } catch {
      setError(
        "データを読み込めませんでした。通信状況を確認して再試行してください。",
      );
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!authed || !password) return;
    const timer = window.setInterval(() => load(password, true), 30000);
    return () => window.clearInterval(timer);
  }, [authed, load, password]);

  const runNormalizerHealthCheck = async () => {
    setCheckingNormalizer(true);
    setNormalizerHealth(null);
    try {
      const response = await fetch("/api/snow-normalizer-health", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password }),
      });
      if (response.status === 401) {
        setAuthed(false);
        setError("管理パスワードを確認してください");
        return;
      }
      const payload = (await response.json()) as NormalizerHealth;
      if (
        typeof payload.ok !== "boolean" ||
        (payload.mode !== "bedrock" && payload.mode !== "fallback")
      ) {
        throw new Error("health_response_invalid");
      }
      setNormalizerHealth(payload);
    } catch {
      setNormalizerHealth({
        ok: false,
        mode: "fallback",
        modelId: null,
        latencyMs: 0,
        standardJapanese: "",
        shortSummary: "",
        errorCode: "aws_normalizer_unavailable",
      });
    } finally {
      setCheckingNormalizer(false);
    }
  };

  const updateStatus = async (
    report: Report,
    status: DashboardStatus,
  ): Promise<boolean> => {
    if (status !== "pending" && !responderName.trim()) {
      setNotice("担当者名を入力してから案件を引き受けてください。");
      return false;
    }
    setUpdatingId(report.id);
    setNotice("");
    try {
      const response = await fetch("/api/snow-admin", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          password,
          action: "update",
          reportId: report.id,
          status,
          responderName: responderName.trim(),
          note: noteDrafts[report.id] ?? report.responder_note ?? "",
          expectedStatus: report.response_status,
          expectedAssignee: report.assigned_to,
          expectedUpdatedAt: report.updated_at,
        }),
      });
      if (response.status === 409) {
        setNotice(
          "他の担当者が先にこの案件を更新しました。最新状態を読み込みました。",
        );
        await load(password, true);
        return false;
      }
      if (!response.ok) throw new Error("dashboard_update_failed");
      const result = (await response.json()) as { eventType?: string };
      const eventLabel =
        result.eventType && EVENT_LABEL[result.eventType]
          ? EVENT_LABEL[result.eventType]
          : STATUS_LABEL[status];
      setNotice(`案件 #${report.id}：${eventLabel}`);
      await load(password, true);
      return true;
    } catch {
      setNotice("更新に失敗しました。状態を再読み込みして確認してください。");
      return false;
    } finally {
      setUpdatingId(null);
    }
  };

  const openCaseMode = (report: Report) => {
    setActiveCaseId(report.id);
    setExpandedId(report.id);
    void router.push(
      { pathname: "/admin-snow", query: { case: String(report.id) } },
      undefined,
      { shallow: true, scroll: false },
    );
  };

  const takeOverCase = async (report: Report) => {
    const updated = await updateStatus(report, "in_progress");
    if (updated) openCaseMode(report);
  };

  const closeCaseMode = () => {
    setActiveCaseId(null);
    const nextQuery = { ...router.query };
    delete nextQuery["case"];
    void router.replace(
      { pathname: "/admin-snow", query: nextQuery },
      undefined,
      { shallow: true, scroll: false },
    );
  };

  const resolveCase = async (report: Report) => {
    const updated = await updateStatus(report, "resolved");
    if (updated) closeCaseMode();
  };

  const areaOptions = useMemo(
    () =>
      [
        ...new Set(
          (data?.reports ?? []).map(
            (report) => report.area || "（地区未設定）",
          ),
        ),
      ].sort(),
    [data],
  );

  const visibleReports = useMemo(
    () => filterDashboardReports(data?.reports ?? [], filters),
    [data, filters],
  );

  const activeReport = useMemo(
    () => data?.reports.find((report) => report.id === activeCaseId) ?? null,
    [activeCaseId, data],
  );

  const downloadCsv = () => {
    if (!data) return;
    const header = [
      "ID",
      "氏名",
      "地区",
      "報告内容",
      "原文",
      "標準語",
      "要約",
      "優先度",
      "AI稼働",
      "担当者",
      "状態",
      "報告日時",
    ];
    const rows = visibleReports.map((report) => [
      report.id,
      report.name,
      report.area ?? "",
      report.items.join("・"),
      report.other_text ?? "",
      report.normalized_text ?? "",
      report.short_summary ?? "",
      TRIAGE_LABEL[report.triage_level],
      AI_MODE_LABEL[report.ai_mode],
      report.assigned_to ?? "",
      STATUS_LABEL[report.response_status],
      report.created_at,
    ]);
    const csv = [header, ...rows]
      .map((row) => row.map(escapeCsvCell).join(","))
      .join("\n");
    const blob = new Blob(["\uFEFF" + csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `snow_cases_${new Date().toISOString().slice(0, 10)}.csv`;
    anchor.click();
    URL.revokeObjectURL(url);
  };

  if (!authed) {
    return (
      <>
        <Head>
          <title>雪国見守り 管理ダッシュボード</title>
        </Head>
        <main className={styles.loginPage}>
          <section className={styles.loginCard}>
            <span aria-hidden="true" className={styles.brandMascot}>🏠</span>
            <p className={styles.eyebrow}>MIMAMORI COLD-REGION OPERATIONS</p>
            <h1>
              雪国見守り
              <br />
              管理ダッシュボード
            </h1>
            <p className={styles.loginLead}>
              方言で届いた困りごとを、行政・地域包括が引き受ける案件情報へ変換します。
            </p>
            <label className={styles.fieldLabel} htmlFor="admin-password">
              管理パスワード
            </label>
            <input
              id="admin-password"
              type="password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              onKeyDown={(event) => event.key === "Enter" && load(password)}
              placeholder="パスワードを入力"
              autoComplete="current-password"
              className={styles.loginInput}
            />
            <button
              onClick={() => load(password)}
              disabled={loading || !password}
              className={styles.primaryButton}
            >
              {loading ? "接続しています…" : "管制画面を開く"}
            </button>
            {error && (
              <p className={styles.errorText} role="alert">
                {error}
              </p>
            )}
            <p className={styles.securityNote}>
              通信内容は公開せず、認証済みのサーバーAPIからのみ取得します。
            </p>
          </section>
        </main>
      </>
    );
  }

  if (!data) return null;
  const openCount = data.summary.pending + data.summary.inProgress;
  const slaAlert =
    data.summary.urgentOpen > 0 || data.summary.oldestOpenMinutes >= 30;

  return (
    <>
      <Head>
        <title>雪国見守り | 行政案件管制</title>
      </Head>
      <div className={styles.shell}>
        <header className={styles.topbar}>
          <div className={styles.topbarBrand}>
            <span aria-hidden="true" className={styles.topbarMascot}>🏠</span>
            <div>
              <p className={styles.eyebrow}>MIMAMORI COLD-REGION OPERATIONS</p>
              <h1>雪国見守り・案件管制</h1>
              <p className={styles.subtitle}>
                平時の見守りから、雪害時の支援引受までを一つの運用に。
              </p>
            </div>
          </div>
          <div className={styles.headerActions}>
            <span className={styles.liveBadge}>
              <span />
              30秒ごとに更新
            </span>
            <button
              onClick={() => load(password)}
              disabled={loading}
              className={styles.secondaryButton}
            >
              {loading ? "更新中…" : "データ更新"}
            </button>
            <button
              onClick={runNormalizerHealthCheck}
              disabled={checkingNormalizer}
              className={styles.secondaryButton}
            >
              {checkingNormalizer ? "診断中…" : "Bedrock接続診断"}
            </button>
            <button onClick={downloadCsv} className={styles.secondaryButton}>
              CSV出力
            </button>
          </div>
        </header>

        <main className={styles.main}>
          <section
            className={`${styles.commandBanner} ${slaAlert ? styles.commandBannerAlert : ""}`}
          >
            <div>
              <span className={styles.commandLabel}>
                {slaAlert ? "優先対応が必要です" : "現在の運用状況"}
              </span>
              <strong>
                要対応 {openCount}件
                {data.summary.urgentOpen > 0
                  ? ` ／ 至急確認 ${data.summary.urgentOpen}件`
                  : ""}
              </strong>
              <p>
                最長待機 {formatMinutes(data.summary.oldestOpenMinutes)}
                。AIが整理し、担当者が引き受けるまで案件を閉じません。
              </p>
            </div>
            <div className={styles.generatedAt}>
              最終集計
              <br />
              {new Date(data.generatedAt).toLocaleString("ja-JP")}
            </div>
          </section>

          <section className={styles.operatorBar} aria-label="操作担当者">
            <div>
              <span className={styles.operatorTitle}>操作担当者</span>
              <span className={styles.operatorHint}>
                引受・完了履歴に保存されます
              </span>
            </div>
            <input
              value={responderName}
              onChange={(event) =>
                setResponderName(event.target.value.slice(0, 100))
              }
              placeholder="例：新潟市地域包括 佐藤"
              aria-label="操作担当者名"
              className={styles.operatorInput}
            />
          </section>

          {notice && (
            <div className={styles.notice} role="status">
              {notice}
            </div>
          )}
          {error && (
            <div className={styles.errorBanner} role="alert">
              {error}
            </div>
          )}
          {normalizerHealth && (
            <div
              className={
                normalizerHealth.ok ? styles.notice : styles.errorBanner
              }
              role={normalizerHealth.ok ? "status" : "alert"}
            >
              <strong>
                {normalizerHealth.ok
                  ? "Amazon Bedrock稼働"
                  : "安全フォールバック"}
              </strong>
              {normalizerHealth.ok ? (
                <span>
                  {" ／ "}
                  {normalizerHealth.modelId || "モデルID未取得"} ／{" "}
                  {normalizerHealth.latencyMs}ms ／{" "}
                  {normalizerHealth.standardJapanese}
                </span>
              ) : (
                <span>
                  {" ／ "}
                  {NORMALIZER_ERROR_LABEL[
                    normalizerHealth.errorCode ?? ""
                  ] ?? NORMALIZER_ERROR_LABEL.aws_normalizer_unavailable}
                  {normalizerHealth.standardJapanese
                    ? ` ／ ローカル標準化：${normalizerHealth.standardJapanese}`
                    : ""}
                </span>
              )}
            </div>
          )}

          <section className={styles.kpiGrid} aria-label="主要指標">
            <KpiCard
              label="要対応"
              value={openCount}
              detail={`未対応 ${data.summary.pending}件`}
              tone="navy"
            />
            <KpiCard
              label="至急確認"
              value={data.summary.urgentOpen}
              detail="人による確認が必要"
              tone="red"
            />
            <KpiCard
              label="未割当"
              value={data.summary.unassignedOpen}
              detail="担当者の引受待ち"
              tone="amber"
            />
            <KpiCard
              label="本日の報告"
              value={data.summary.today}
              detail={`累計 ${data.summary.total}件`}
              tone="blue"
            />
            <KpiCard
              label="Bedrock稼働率"
              value={`${data.summary.bedrockRate}%`}
              detail={`標準化 ${data.summary.bedrockCount}件`}
              tone="green"
            />
          </section>

          <section className={styles.panel}>
            <div className={styles.panelHeading}>
              <div>
                <p className={styles.sectionKicker}>HUMAN-IN-THE-LOOP</p>
                <h2>案件を閉じない対応フロー</h2>
              </div>
              <span className={styles.panelNote}>AIは整理、人が判断・引受</span>
            </div>
            <div className={styles.flowGrid}>
              <FlowStep
                number="1"
                label="未対応"
                value={data.summary.pending}
                description="住民・家族から報告を受信"
                tone="red"
              />
              <FlowStep
                number="2"
                label="対応中"
                value={data.summary.inProgress}
                description="担当者と引受時刻を記録"
                tone="amber"
              />
              <FlowStep
                number="3"
                label="対応済み"
                value={data.summary.resolved}
                description="対応メモと完了時刻を保存"
                tone="green"
              />
            </div>
          </section>

          <div className={styles.insightGrid}>
            <section className={styles.panel}>
              <div className={styles.panelHeading}>
                <div>
                  <p className={styles.sectionKicker}>AREA RISK</p>
                  <h2>地区別の支援負荷</h2>
                </div>
              </div>
              <div className={styles.areaList}>
                {data.areaSummary.map((area) => (
                  <button
                    key={area.area}
                    className={styles.areaRow}
                    onClick={() =>
                      setFilters((current) => ({
                        ...current,
                        area: area.area,
                        status: "open",
                      }))
                    }
                  >
                    <span>
                      <strong>{area.area}</strong>
                      <small>至急 {area.critical}件</small>
                    </span>
                    <span className={styles.areaMeter}>
                      <i
                        style={{
                          width: `${Math.min(100, area.pending * 18 + area.critical * 22)}%`,
                        }}
                      />
                    </span>
                    <span
                      className={`${styles.riskBadge} ${riskClass(area.risk)}`}
                    >
                      {area.risk}
                    </span>
                    <b>{area.pending}</b>
                  </button>
                ))}
                {data.areaSummary.length === 0 && (
                  <p className={styles.emptyText}>地区別データはありません。</p>
                )}
              </div>
            </section>

            <section className={styles.panel}>
              <div className={styles.panelHeading}>
                <div>
                  <p className={styles.sectionKicker}>RESOURCE DEMAND</p>
                  <h2>現在必要な支援・物資</h2>
                </div>
              </div>
              <div className={styles.categoryGrid}>
                {Object.entries(data.categoryCounts).map(([label, count]) => (
                  <div
                    key={label}
                    className={`${styles.categoryItem} ${count > 0 ? styles.categoryActive : ""}`}
                  >
                    <strong>{count}</strong>
                    <span>{label}</span>
                  </div>
                ))}
              </div>
            </section>
          </div>

          <section className={styles.panel}>
            <div className={styles.panelHeading}>
              <div>
                <p className={styles.sectionKicker}>OPERATIONS BRIEF</p>
                <h2>運用サマリー</h2>
              </div>
              <span className={styles.ruleBadge}>決定論ルール＋人の判断</span>
            </div>
            <div className={styles.briefing}>
              {data.operationsSummary.split("\n").map((line) => (
                <p key={line}>{line}</p>
              ))}
            </div>
          </section>

          <section className={styles.panel}>
            <div className={styles.queueHeader}>
              <div>
                <p className={styles.sectionKicker}>CASE QUEUE</p>
                <h2>対応案件キュー</h2>
                <p>{visibleReports.length}件を表示</p>
              </div>
              <button
                className={styles.clearButton}
                onClick={() => setFilters(DEFAULT_FILTERS)}
              >
                絞り込み解除
              </button>
            </div>
            <div className={styles.filters}>
              <input
                value={filters.query}
                onChange={(event) =>
                  setFilters((current) => ({
                    ...current,
                    query: event.target.value,
                  }))
                }
                placeholder="氏名・地区・原文・標準語を検索"
                aria-label="案件検索"
                className={styles.searchInput}
              />
              <select
                value={filters.status}
                onChange={(event) =>
                  setFilters((current) => ({
                    ...current,
                    status: event.target.value as DashboardFilters["status"],
                  }))
                }
              >
                <option value="open">要対応のみ</option>
                <option value="pending">未対応</option>
                <option value="in_progress">対応中</option>
                <option value="resolved">支援完了</option>
                <option value="all">すべて</option>
              </select>
              <select
                value={filters.triage}
                onChange={(event) =>
                  setFilters((current) => ({
                    ...current,
                    triage: event.target.value as DashboardFilters["triage"],
                  }))
                }
              >
                <option value="all">全優先度</option>
                <option value="urgent_confirmation">至急確認</option>
                <option value="priority">優先</option>
                <option value="normal">通常</option>
              </select>
              <select
                value={filters.area}
                onChange={(event) =>
                  setFilters((current) => ({
                    ...current,
                    area: event.target.value,
                  }))
                }
              >
                <option value="all">全地区</option>
                {areaOptions.map((area) => (
                  <option key={area} value={area}>
                    {area}
                  </option>
                ))}
              </select>
            </div>

            <div className={styles.caseList}>
              {visibleReports.map((report) => {
                const expanded = expandedId === report.id;
                const title =
                  report.short_summary ||
                  report.items.join("・") ||
                  "自由記述の確認が必要です";
                return (
                  <article
                    key={report.id}
                    className={`${styles.caseCard} ${styles[`triage_${report.triage_level}`]}`}
                  >
                    <div className={styles.caseTopline}>
                      <div className={styles.caseIdentity}>
                        <span className={styles.caseNumber}>
                          CASE #{report.id}
                        </span>
                        <span
                          className={`${styles.statusBadge} ${styles[`status_${report.response_status}`]}`}
                        >
                          {STATUS_LABEL[report.response_status]}
                        </span>
                        <span
                          className={`${styles.triageBadge} ${styles[`triageBadge_${report.triage_level}`]}`}
                        >
                          {TRIAGE_LABEL[report.triage_level]}
                        </span>
                        <span
                          className={`${styles.aiBadge} ${styles[`ai_${report.ai_mode}`]}`}
                        >
                          {AI_MODE_LABEL[report.ai_mode]}
                        </span>
                      </div>
                      <span className={styles.elapsed}>
                        {report.response_status === "resolved"
                          ? "完了"
                          : elapsedLabel(report.created_at)}
                      </span>
                    </div>
                    <div className={styles.caseHeader}>
                      <div>
                        <h3>{title}</h3>
                        <p>
                          {report.name} ／ {report.area || "地区未設定"} ／{" "}
                          {new Date(report.created_at).toLocaleString("ja-JP")}
                        </p>
                      </div>
                      <div className={styles.assignee}>
                        <span>担当</span>
                        <strong>{report.assigned_to || "未割当"}</strong>
                      </div>
                    </div>

                    {(report.other_text || report.normalized_text) && (
                      <div className={styles.languageGrid}>
                        <div className={styles.originalText}>
                          <span>住民の言葉・原文</span>
                          <p>{report.other_text || "自由記述なし"}</p>
                        </div>
                        <div className={styles.normalizedText}>
                          <span>行政向け・標準語</span>
                          <p>{report.normalized_text || "標準化待ち"}</p>
                        </div>
                      </div>
                    )}

                    {report.ai_confirmation_question && (
                      <div className={styles.confirmationCallout}>
                        <strong>人が確認する質問</strong>
                        <span>{report.ai_confirmation_question}</span>
                      </div>
                    )}

                    <div className={styles.caseFooter}>
                      <button
                        className={styles.detailButton}
                        onClick={() =>
                          setExpandedId(expanded ? null : report.id)
                        }
                        aria-expanded={expanded}
                      >
                        {expanded ? "詳細を閉じる" : "判断根拠・履歴を見る"}
                      </button>
                      <div className={styles.caseActions}>
                        {report.response_status === "pending" && (
                          <button
                            disabled={updatingId === report.id}
                            onClick={() => takeOverCase(report)}
                            className={styles.acceptButton}
                          >
                            この案件を引き受ける
                          </button>
                        )}
                        {report.response_status === "in_progress" &&
                          Boolean(responderName.trim()) &&
                          report.assigned_to !== responderName.trim() && (
                            <button
                              disabled={updatingId === report.id}
                              onClick={() => takeOverCase(report)}
                              className={styles.acceptButton}
                            >
                              この案件を引き継ぐ
                            </button>
                          )}
                        {report.response_status === "in_progress" && (
                          <button
                            disabled={updatingId === report.id}
                            onClick={() => openCaseMode(report)}
                            className={styles.resolveButton}
                          >
                            対応モードを開く
                          </button>
                        )}
                        {report.response_status === "resolved" && (
                          <button
                            disabled={updatingId === report.id}
                            onClick={() => updateStatus(report, "pending")}
                            className={styles.reopenButton}
                          >
                            案件を再開
                          </button>
                        )}
                      </div>
                    </div>

                    {expanded && (
                      <div className={styles.caseDetails}>
                        <div className={styles.detailColumns}>
                          <div>
                            <h4>判断根拠</h4>
                            <p>{formatReasons(report.triage_reasons)}</p>
                            <p className={styles.detailMeta}>
                              AI信頼度：{confidenceLabel(report.ai_confidence)}{" "}
                              ／ モデル：{report.ai_model_id || "未使用"}
                            </p>
                          </div>
                          <div>
                            <h4>対応メモ</h4>
                            <textarea
                              value={
                                noteDrafts[report.id] ??
                                report.responder_note ??
                                ""
                              }
                              onChange={(event) =>
                                setNoteDrafts((current) => ({
                                  ...current,
                                  [report.id]: event.target.value.slice(0, 500),
                                }))
                              }
                              placeholder="確認結果、連絡先、次の対応を記録"
                              maxLength={500}
                            />
                          </div>
                        </div>
                        <div className={styles.timeline}>
                          <h4>案件履歴</h4>
                          {report.events.length > 0 ? (
                            report.events.map((event) => (
                              <div
                                key={event.id}
                                className={styles.timelineItem}
                              >
                                <i />
                                <span>
                                  <strong>
                                    {EVENT_LABEL[event.event_type] ||
                                      event.event_type}
                                  </strong>
                                  <small>
                                    {new Date(event.created_at).toLocaleString(
                                      "ja-JP",
                                    )}{" "}
                                    ／ {event.actor_id || event.actor_type}
                                  </small>
                                </span>
                              </div>
                            ))
                          ) : (
                            <p className={styles.emptyText}>
                              この案件のイベント履歴はまだありません。
                            </p>
                          )}
                        </div>
                      </div>
                    )}
                  </article>
                );
              })}
              {visibleReports.length === 0 && (
                <div className={styles.emptyState}>
                  <strong>該当する案件はありません</strong>
                  <p>条件を変更するか、絞り込みを解除してください。</p>
                </div>
              )}
            </div>
          </section>

          <footer className={styles.footerNote}>
            AIは方言の標準化・要約・確認候補の抽出を担当します。緊急度は明示ルールで算出し、安否・医療・支援の最終判断は必ず担当者が行います。
          </footer>

          {activeReport && (
            <div className={styles.caseModeOverlay} role="presentation">
              <section
                className={styles.caseMode}
                role="dialog"
                aria-modal="true"
                aria-labelledby="case-mode-title"
              >
                <header className={styles.caseModeHeader}>
                  <button
                    type="button"
                    onClick={closeCaseMode}
                    className={styles.caseModeBack}
                  >
                    ← 案件一覧へ
                  </button>
                  <div className={styles.caseModeBadges}>
                    <span className={styles.caseNumber}>CASE #{activeReport.id}</span>
                    <span
                      className={`${styles.statusBadge} ${styles[`status_${activeReport.response_status}`]}`}
                    >
                      {STATUS_LABEL[activeReport.response_status]}
                    </span>
                    <span
                      className={`${styles.triageBadge} ${styles[`triageBadge_${activeReport.triage_level}`]}`}
                    >
                      {TRIAGE_LABEL[activeReport.triage_level]}
                    </span>
                  </div>
                </header>

                <div className={styles.caseModeTitle}>
                  <div>
                    <p className={styles.sectionKicker}>ACTIVE RESPONSE MODE</p>
                    <h2 id="case-mode-title">
                      {activeReport.short_summary ||
                        activeReport.items.join("・") ||
                        "住民状況の確認"}
                    </h2>
                    <p>
                      {activeReport.name} ／ {activeReport.area || "地区未設定"} ／
                      担当 {activeReport.assigned_to || responderName || "未割当"}
                    </p>
                  </div>
                  <strong>
                    {activeReport.response_status === "resolved"
                      ? "完了"
                      : elapsedLabel(activeReport.created_at)}
                  </strong>
                </div>

                <div className={styles.caseModeLanguage}>
                  <section>
                    <span>住民の言葉・原文</span>
                    <p>{activeReport.other_text || "自由記述なし"}</p>
                  </section>
                  <section>
                    <span>行政向け・標準語</span>
                    <p>{activeReport.normalized_text || "標準化待ち"}</p>
                  </section>
                </div>

                {activeReport.ai_confirmation_question && (
                  <div className={styles.caseModeQuestion}>
                    <strong>住民へ確認する質問</strong>
                    <p>{activeReport.ai_confirmation_question}</p>
                  </div>
                )}

                <div className={styles.caseModeWork}>
                  <section>
                    <h3>確認・対応メモ</h3>
                    <textarea
                      value={
                        noteDrafts[activeReport.id] ??
                        activeReport.responder_note ??
                        ""
                      }
                      onChange={(event) =>
                        setNoteDrafts((current) => ({
                          ...current,
                          [activeReport.id]: event.target.value.slice(0, 500),
                        }))
                      }
                      placeholder="電話確認、訪問手配、連絡先、次の対応を記録"
                      maxLength={500}
                      autoFocus
                    />
                  </section>
                  <section>
                    <h3>判断根拠・AI状態</h3>
                    <p>{formatReasons(activeReport.triage_reasons)}</p>
                    <small>
                      {AI_MODE_LABEL[activeReport.ai_mode]} ／ 信頼度{" "}
                      {confidenceLabel(activeReport.ai_confidence)} ／ モデル{" "}
                      {activeReport.ai_model_id || "未使用"}
                    </small>
                  </section>
                </div>

                <footer className={styles.caseModeActions}>
                  <button
                    type="button"
                    onClick={closeCaseMode}
                    className={styles.detailButton}
                  >
                    一覧へ戻る
                  </button>
                  {activeReport.response_status === "in_progress" && (
                    <button
                      type="button"
                      disabled={updatingId === activeReport.id}
                      onClick={() => resolveCase(activeReport)}
                      className={styles.resolveButton}
                    >
                      {updatingId === activeReport.id
                        ? "保存中…"
                        : "支援メモを保存して完了"}
                    </button>
                  )}
                </footer>
              </section>
            </div>
          )}
        </main>
      </div>
    </>
  );
}

function KpiCard({
  label,
  value,
  detail,
  tone,
}: {
  label: string;
  value: number | string;
  detail: string;
  tone: string;
}) {
  return (
    <div className={`${styles.kpiCard} ${styles[`tone_${tone}`]}`}>
      <span>{label}</span>
      <strong>{value}</strong>
      <small>{detail}</small>
    </div>
  );
}

function FlowStep({
  number,
  label,
  value,
  description,
  tone,
}: {
  number: string;
  label: string;
  value: number;
  description: string;
  tone: string;
}) {
  return (
    <div className={`${styles.flowStep} ${styles[`tone_${tone}`]}`}>
      <span className={styles.flowNumber}>{number}</span>
      <div>
        <strong>
          {label}
          <b>{value}</b>
        </strong>
        <p>{description}</p>
      </div>
    </div>
  );
}

function formatMinutes(minutes: number): string {
  if (minutes < 60) return `${minutes}分`;
  const hours = Math.floor(minutes / 60);
  return hours < 24
    ? `${hours}時間${minutes % 60}分`
    : `${Math.floor(hours / 24)}日${hours % 24}時間`;
}

function confidenceLabel(confidence: Report["ai_confidence"]): string {
  return confidence === "high"
    ? "高"
    : confidence === "medium"
      ? "中"
      : confidence === "low"
        ? "低"
        : "対象外";
}

function riskClass(risk: string): string {
  if (risk === "緊急") return styles.riskCritical;
  if (risk === "高") return styles.riskHigh;
  if (risk === "中") return styles.riskMedium;
  return styles.riskLow;
}

function formatReasons(reasons: string[]): string {
  if (!Array.isArray(reasons) || reasons.length === 0)
    return "優先ルールの記録なし";
  const labels: Record<string, string> = {
    "selected:lack_medicine": "薬不足を本人が選択",
    "selected:power_outage": "停電を本人が選択",
    "selected:heating_problem": "暖房不可を本人が選択",
    "selected:snow_blocked_entrance": "玄関埋没を本人が選択",
    "selected:cannot_go_hospital": "通院不可を本人が選択",
    "ai_signal_requires_human_confirmation:fall_or_injury":
      "転倒・けが候補を人が確認",
    "ai_signal_requires_human_confirmation:unable_to_move":
      "移動困難候補を人が確認",
    "ai_signal_requires_human_confirmation:breathing_difficulty":
      "呼吸困難候補を人が確認",
    no_priority_rule_matched: "優先ルール該当なし",
  };
  return reasons.map((reason) => labels[reason] ?? reason).join("、");
}
