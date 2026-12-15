import type { Scope } from "./model";

export interface OverlayRule {
  authority: "national" | "prefecture" | "municipality" | "organization";
  sourceRevision: string;
  scope: Scope;
  delegatedBy?: { sourceRevision: string; provision: string };
  conditionsEvidence?: string;
  transition?: { from: string; until: string };
}

export type OverlayDecision = { status: "OUT_OF_SCOPE" | "REVIEW_REQUIRED" | "IN_SCOPE"; evidence: string[] };
export interface OverlayAdapter {
  candidates(location: string, service: string, on: string, knownAt: string): Promise<OverlayRule[]>;
}
export function assessOverlay(rule: OverlayRule, location: string, service: string, on: string): OverlayDecision {
  if ((rule.scope.jurisdiction !== "全国" && rule.scope.jurisdiction !== location) ||
      (rule.scope.services.length && !rule.scope.services.includes(service)))
    return { status: "OUT_OF_SCOPE", evidence: [rule.sourceRevision] };
  const evidence = [rule.sourceRevision, rule.delegatedBy?.provision, rule.conditionsEvidence].filter((value): value is string => !!value);
  if (rule.authority !== "national" || !rule.scope.services.length || rule.scope.conditions ||
      (rule.transition && on >= rule.transition.from && on < rule.transition.until))
    return { status: "REVIEW_REQUIRED", evidence };
  return { status: "IN_SCOPE", evidence };
}

/** Fixtures are explicitly provided by tests and are independent of any production registry. */
export class FixtureOverlayAdapter implements OverlayAdapter {
  constructor(private readonly rules: readonly OverlayRule[]) {}
  async candidates() { return this.rules.map(rule => structuredClone(rule)); }
}
