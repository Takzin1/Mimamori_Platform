export const SNOW_CATEGORY_KEYS = [
  "snow_blocked_entrance",
  "need_snow_removal",
  "lack_kerosene",
  "lack_food",
  "lack_medicine",
  "power_outage",
  "water_outage",
  "heating_problem",
  "cannot_go_hospital",
  "cannot_contact_family",
] as const;

export type SnowCategoryKey = (typeof SNOW_CATEGORY_KEYS)[number];

export const AI_SIGNAL_KEYS = [
  ...SNOW_CATEGORY_KEYS,
  "fall_or_injury",
  "unable_to_move",
  "breathing_difficulty",
  "unknown",
] as const;

export type AiSignal = (typeof AI_SIGNAL_KEYS)[number];
export type TriageLevel = "normal" | "priority" | "urgent_confirmation";

const CRITICAL_SELECTED: SnowCategoryKey[] = [
  "lack_medicine",
  "power_outage",
  "heating_problem",
];
const URGENT_CONFIRM_SIGNALS: AiSignal[] = [
  "fall_or_injury",
  "unable_to_move",
  "breathing_difficulty",
];
const PRIORITY_SELECTED: SnowCategoryKey[] = [
  "snow_blocked_entrance",
  "cannot_go_hospital",
];

export function determineTriage(
  selectedKeys: SnowCategoryKey[],
  aiSignals: AiSignal[]
): { level: TriageLevel; reasons: string[] } {
  const criticalReasons = CRITICAL_SELECTED.filter((key) =>
    selectedKeys.includes(key)
  ).map((key) => `selected:${key}`);
  if (criticalReasons.length > 0) {
    return { level: "urgent_confirmation", reasons: criticalReasons };
  }

  const urgentReasons = URGENT_CONFIRM_SIGNALS.filter((signal) =>
    aiSignals.includes(signal)
  ).map((signal) => `ai_signal_requires_human_confirmation:${signal}`);
  if (urgentReasons.length > 0) {
    return { level: "urgent_confirmation", reasons: urgentReasons };
  }

  const priorityReasons = PRIORITY_SELECTED.filter((key) =>
    selectedKeys.includes(key)
  ).map((key) => `selected:${key}`);
  if (priorityReasons.length > 0) {
    return { level: "priority", reasons: priorityReasons };
  }

  return { level: "normal", reasons: ["no_priority_rule_matched"] };
}
