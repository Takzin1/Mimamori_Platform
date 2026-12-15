import { useEffect, useRef } from "react";
import { activeInterval } from "@/lib/regulatory/review-clock";
import type { ReviewAction } from "@/lib/regulatory/telemetry";

export function useReviewClock(active: boolean, stage: ReviewAction, report: (event: ReviewAction, durationMs: number) => void) {
  const sink = useRef(report);
  useEffect(() => { sink.current = report; }, [report]);
  useEffect(() => {
    if (!active) return;
    let at = performance.now();
    let interacted = at;
    let visible = !document.hidden && document.hasFocus();
    let accrued = 0;
    function sample() {
      const now = performance.now();
      accrued += activeInterval(at, now, interacted, visible);
      at = now;
    }
    function activity() { sample(); interacted = at; }
    function focusChange() {
      sample();
      visible = !document.hidden && document.hasFocus();
      if (visible) interacted = at;
    }
    const events = ["pointerdown", "keydown", "wheel", "touchstart"] as const;
    for (const event of events) window.addEventListener(event, activity, { passive: true });
    for (const event of ["focus", "blur"]) window.addEventListener(event, focusChange);
    document.addEventListener("visibilitychange", focusChange);
    function flush() {
      sample();
      if (accrued >= 1000) {
        sink.current(stage, Math.min(180000, Math.round(accrued)));
        accrued = 0;
      }
    }
    const timer = window.setInterval(flush, 30_000);
    return () => {
      window.clearInterval(timer);
      flush();
      for (const event of events) window.removeEventListener(event, activity);
      for (const event of ["focus", "blur"]) window.removeEventListener(event, focusChange);
      document.removeEventListener("visibilitychange", focusChange);
    };
  }, [active, stage]);
}
