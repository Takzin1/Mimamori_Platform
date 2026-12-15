import { z } from "zod";

export const reviewActions = ["ANALYSIS_START", "ANALYSIS_RESULT", "PROPOSAL_DISPLAY", "CITATION_OPEN", "EDIT", "APPROVE", "REJECT",
  "REANALYZE", "EXPORT", "AMENDMENT_REVIEW", "IMPACT_SEARCH", "PROPOSAL_REVIEW", "CITATION_REVIEW", "MANUAL_REVIEW", "UNNEEDED"] as const;
export type ReviewAction = typeof reviewActions[number];
export const reviewEvent = z.object({
  action: z.literal("review_event"),
  event: z.enum(reviewActions),
  eventId: z.uuid(),
  sessionId: z.uuid(),
  consent: z.literal(true),
  durationMs: z.number().int().min(0).max(180000).optional(),
  candidateCount: z.number().int().min(0).max(6000).optional(),
}).strict();

export interface ReviewMetrics {
  samples: number;
  edits: number;
  candidates: number;
  measuredOperationMs: number;
  completedSessions: number;
  sessionElapsedMs: number;
}
