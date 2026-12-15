import { z } from "zod";
import { id } from "./model";

export const decisions = ["CONFIRMED", "OUT_OF_SCOPE", "ON_HOLD"] as const;
export type CandidateDecision = typeof decisions[number];
export const candidateDecision = z.object({
  action: z.literal("candidate_decide"), runId: id, candidateId: id, decision: z.enum(decisions),
  expectedRevision: z.number().int().nonnegative().max(5000),
}).strict();
export type RecordedDecision = { candidateId: string; decision: CandidateDecision; revision: number; at: string };
