// Run through a scheduler with a dedicated reviewer account. Tokens belong in
// the runner's secret store and are not printed or passed in URLs.
const { REGULATORY_API_URL, REGULATORY_ORG, REGULATORY_AUTH_TOKEN } = process.env;
if (!REGULATORY_API_URL || !REGULATORY_ORG || !REGULATORY_AUTH_TOKEN) {
  console.error("REGULATORY_API_URL, REGULATORY_ORG and REGULATORY_AUTH_TOKEN are required");
  process.exit(2);
}
const url = new URL("/api/regulatory", REGULATORY_API_URL);
if (url.protocol !== "https:" && !(url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname))) {
  console.error("HTTPS is required except in local testing");
  process.exit(2);
}
async function request(body) {
  const response = await fetch(url, {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(55_000),
    headers: { Authorization: "Bearer " + REGULATORY_AUTH_TOKEN, "x-regulatory-org": REGULATORY_ORG, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(String(result?.error ?? response.status));
  return result;
}
try {
  const mode = process.argv[2] ?? "monitor";
  if (mode === "index") {
    const jobs = (await request({ action: "analysis_jobs" })).filter(job => job.due);
    for (const job of jobs) {
      try {
        const attempt = await request({ action: "analysis_job_run", jobId: job.id });
        console.log(JSON.stringify({ id: job.id, status: attempt.status, code: attempt.code, retryAt: attempt.retryAt }));
        if (attempt.status === "FAILED") process.exitCode = 1;
      } catch (error) {
        if (error.message !== "ANALYSIS_JOB_NOT_DUE") {
          console.error(JSON.stringify({ id: job.id, status: "ERROR", error: error.message }));
          process.exitCode = 1;
        }
      }
    }
  } else if (mode !== "monitor") throw new Error("Expected a monitor or index runner");
  const due = mode === "monitor" ? (await request({ action: "monitor_view" })).filter(item => item.due) : [];
  for (const watch of due) {
    try {
      const check = await request({ action: "monitor_poll", watchId: watch.id });
      console.log(JSON.stringify({ id: watch.id, status: check.status, error: check.error, nextCheckAt: check.nextCheckAt }));
      if (check.status === "ERROR") process.exitCode = 1;
    } catch (error) {
      if (error.message !== "WATCH_NOT_DUE") {
        console.error(JSON.stringify({ id: watch.id, status: "ERROR", error: error.message }));
        process.exitCode = 1;
      }
    }
  }
  if (mode === "monitor" && process.env.REGULATORY_MONITOR_AUTO_QUEUE === "true") {
    // Reconcile persisted changes, including a monitor run whose worker ended
    // before queuing. Never create another job for the same immutable pair.
    const watches = await request({ action: "monitor_view" });
    const jobs = await request({ action: "analysis_jobs" });
    const queued = new Set(jobs.map(job => job.input.before + ":" + job.input.after));
    for (const pair of watches.flatMap(watch => watch.pendingAnalysis ?? [])) {
      const key = pair.before + ":" + pair.after;
      if (queued.has(key)) continue;
      try {
        const job = await request({ action: "analysis_queue", input: { ...pair, engine: "recovery" } });
        console.log(JSON.stringify({ jobId: job.jobId, status: "REVIEW_QUEUED" }));
        queued.add(key);
      } catch (error) {
        if (error.message !== "ANALYSIS_ALREADY_QUEUED") {
          console.error(JSON.stringify({ status: "QUEUE_ERROR", code: error.message }));
          process.exitCode = 1;
        }
      }
    }
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
