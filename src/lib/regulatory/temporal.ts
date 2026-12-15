import { z } from "zod";
import { isoDate, RegError, type Regulation, type Workspace } from "./model";

const date = isoDate.nullable();
export const temporalWindow = z.object({
  effectiveOn: date.optional(),
  publicationOn: date.optional(),
  promulgationOn: date.optional(),
  applicationFrom: date,
  applicationUntil: date,
  transitionFrom: date,
  transitionUntil: date,
  evidence: z.string().trim().min(1).max(800),
}).strict().refine(window => (
  !(window.applicationFrom && window.applicationUntil && window.applicationFrom >= window.applicationUntil) &&
  ((window.transitionFrom === null) === (window.transitionUntil === null)) &&
  !(window.transitionFrom && window.transitionUntil && window.transitionFrom >= window.transitionUntil)
), "Invalid interval");

export type TemporalWindow = z.infer<typeof temporalWindow>;
export type TimingRecord = { versionId: string; registeredAt: string; window: TemporalWindow };
export type TemporalStatus = "ACTIVE" | "PLANNED" | "ENDED" | "TRANSITION" | "SUPERSEDED" | "OVERLAP" | "UNKNOWN";
export const effectiveFrom = (reg: Regulation) => reg.temporal ? reg.temporal.applicationFrom : reg.effective_date;
export const inWindow = (day: string, start: string | null, end: string | null) =>
  Boolean(start && start <= day && (!end || day < end));

export function assertTiming(reg: Regulation, window: TemporalWindow) {
  const effective = window.effectiveOn === undefined ? reg.effective_date : window.effectiveOn;
  if (effective && window.applicationFrom && window.applicationFrom < effective)
    throw new RegError(422, "APPLICATION_PRECEDES_EFFECTIVE_DATE");
}

const timestamp = (value: string) => Date.parse(value);

export function regulationAt(state: Workspace, revision: Regulation, knownAt: string): Regulation {
  const facts = state.temporalRecords?.findLast(item =>
    item.versionId === revision.version_id && timestamp(item.registeredAt) <= timestamp(knownAt));
  if (!facts) return revision;
  const factsWindow = facts.window;
  return { ...revision, temporal: factsWindow,
    effective_date: factsWindow.effectiveOn === undefined ? revision.effective_date : factsWindow.effectiveOn,
    publication_date: factsWindow.publicationOn === undefined ? revision.publication_date : factsWindow.publicationOn,
    promulgation_date: factsWindow.promulgationOn === undefined ? revision.promulgation_date : factsWindow.promulgationOn };
}

export function timingStatus(reg: Regulation, on: string): TemporalStatus {
  if (!reg.effective_date) return "UNKNOWN";
  if (reg.effective_date > on) return "PLANNED";
  if (reg.temporal && inWindow(on, reg.temporal.transitionFrom, reg.temporal.transitionUntil)) return "TRANSITION";
  if (reg.temporal?.applicationUntil && on >= reg.temporal.applicationUntil) return "ENDED";
  const start = effectiveFrom(reg);
  if (!start) return "UNKNOWN";
  if (start > on) return "PLANNED";
  return "ACTIVE";
}

export function timeline(state: Workspace, validOn: string, knownAt: string, includeLegacy: boolean) {
  const entries = state.regulations.filter(reg =>
    reg.registered_at ? timestamp(reg.registered_at) <= timestamp(knownAt) : includeLegacy,
  ).map(input => {
    const reg = regulationAt(state, input, knownAt);
    // Legacy versions have an observed retrieval timestamp but an unknown registration time.
    const status = input.registered_at || includeLegacy ? timingStatus(reg, validOn) : "UNKNOWN";
    const { raw_content: _raw, normalized_content: _norm, ...provenance } = reg;
    return { ...provenance, status, effectiveFrom: effectiveFrom(reg) };
  });
  const groups = new Map<string, typeof entries>();
  for (const entry of entries) {
    if (entry.status !== "ACTIVE") continue;
    const key = JSON.stringify([entry.source, entry.document_id, entry.scope.jurisdiction, [...entry.scope.services].sort()]);
    const group = groups.get(key) ?? [];
    group.push(entry);
    groups.set(key, group);
  }
  for (const group of groups.values()) {
    group.sort((a, b) => (b.effectiveFrom ?? "").localeCompare(a.effectiveFrom ?? ""));
    if (!group[1]) continue;
    for (const earlier of group.slice(1)) {
      if (earlier.effectiveFrom === group[0].effectiveFrom || earlier.temporal?.applicationUntil ||
          earlier.temporal?.evidence || earlier.scope.conditions !== group[0].scope.conditions) {
        earlier.status = "OVERLAP";
        group[0].status = "OVERLAP";
      } else {
        earlier.status = "SUPERSEDED";
      }
    }
  }
  return { validOn, knownAt, entries, unknownRegistrationCount: state.regulations.filter(reg => !reg.registered_at).length };
}

export function checkCurrentLaw(state: Workspace, reg: Regulation, day: string, knownAt: string) {
  const entry = timeline(state, day, knownAt, true).entries.find(item => item.version_id === reg.version_id);
  return entry?.status === "ACTIVE";
}
