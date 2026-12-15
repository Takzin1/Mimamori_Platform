import { applicability, exactReference, referenceNumber } from "./analysis";
import { canonical, sha, type Change, type DocumentVersion, type Impact, type Regulation, type Run, type Segment } from "./model";
import { describeText } from "./obligations";
import { INTEGRATED_RETRIEVAL, retrieveImpact, type RetrievalOptions } from "./retrieval";
import { normalizeTerm, referenceAliases } from "./terminology";

export const recoveryPolicy = "review-evidence/1";
export type Tier = 1 | 2 | 3;
export type EvidenceKind = "EXACT_CITATION" | "EXPLICIT_REFERENCE" | "STRUCTURAL_MATCH" | "NUMERIC_MATCH" |
  "OBLIGATION_MATCH" | "SEMANTIC_MATCH" | "INDIRECT_DEPENDENCY" | "CONFLICTING_EVIDENCE" | "INSUFFICIENT_EVIDENCE";
export type Evidence = {
  id: string; kind: EvidenceKind; reason: string;
  document: { version: string; hash: string; page: number | null; paragraph: number; start: number | null; end: number | null };
  source: { documentId: string; version: string; hash: string; url: string | null; path: string; label: string };
  applicability: Impact["applicability"];
};
export interface ReviewCandidate {
  id: string; changeId: string; documentId: string; version: string; segmentId: string;
  tier: Tier; paths: ("hybrid" | "evidence" | "reference")[]; evidence: Evidence[];
}
export interface Recovery {
  policy: string;
  candidates: ReviewCandidate[];
  complete: boolean;
}

const number = "[0-9０-９〇零一二三四五六七八九十百千万]+";
const refPattern = new RegExp("(附則[\\s　]*)?(第\\s*(" + number + ")\\s*条((?:\\s*の\\s*" + number + ")*))" +
  "(?:\\s*第\\s*(" + number + ")\\s*項)?(?:\\s*第\\s*(" + number + ")\\s*号)?|(別表|附則)\\s*(?:第?\\s*(" + number + "))?", "g");
const numbered = (value?: string) => value ? referenceNumber(value.trim()) : null;
type Ref = { start: number; end: number; area: string; article: string | null; branch: string; paragraph: string | null; item: string | null };

function refs(text: string): Ref[] {
  return [...text.matchAll(refPattern)].map(match => ({
    start: match.index, end: match.index + match[0].length,
    area: match[1] ? "附則" : match[7] ?? "本文",
    article: numbered(match[3] ?? match[8]),
    branch: (match[4]?.match(new RegExp(number, "g")) ?? []).map(referenceNumber).join("-"),
    paragraph: numbered(match[5]), item: numbered(match[6]),
  }));
}

function denotes(ref: Ref, change: Change) {
  return [change.before, change.after].some(unit => {
    if (!unit) return false;
    const target = refs(unit.label)[0];
    if (!target) return false;
    const area = unit.timing === "main" ? target.area : "附則";
    const paragraph = target.paragraph ?? /\/Paragraph\[(\d+)\]/.exec(unit.path)?.[1];
    // Item XPath ordinals may diverge from the legally printed number (e.g. 二の二).
    return ref.area === area && ref.article === target.article && ref.branch === target.branch &&
      (!ref.paragraph || ref.paragraph === paragraph) && (!ref.item || ref.item === target.item);
  });
}

function explicitReferences(text: string, doc: DocumentVersion, before: Regulation, after: Regulation, change: Change) {
  const names = [before.title, after.title, before.law_number, after.law_number,
    ...referenceAliases(after.document_id).map(item => item.label)].filter((v): v is string => !!v).map(normalizeTerm);
  const sameSingleService = !!doc.service && after.scope.services.length === 1 && after.scope.services[0] === doc.service;
  return refs(text).flatMap(ref => {
    if (!denotes(ref, change)) return [];
    const prefix = text.slice(Math.max(0, ref.start - 200), ref.start);
    const normalized = normalizeTerm(prefix).replace(/(?:の|[（(])$/, "");
    if (names.some(name => normalized.endsWith(name))) {
      const anchor = prefix.search(/[^。\n]*$/);
      return [{ start: Math.max(0, ref.start - prefix.length + anchor), end: ref.end, reason: "制度名・番号または確認済み略称と条項" }];
    }
    if (sameSingleService && /(?:^|[、。\s（(はがの、])基準\s*$/.test(prefix)) {
      const start = text.lastIndexOf("基準", ref.start);
      return [{ start, end: ref.end, reason: "同じサービスの「基準」短縮参照。制度の特定を要確認" }];
    }
    return [];
  });
}

const pairKey = (x: { changeId: string; documentId: string; segmentId: string }) => canonical([x.changeId, x.documentId, x.segmentId]);

export function recoverRun(before: Regulation, after: Regulation, documents: DocumentVersion[], day: string, id: string,
  options: RetrievalOptions = {}, mode: "union" | "recovery" | "integrated" = "integrated"): Run {
  let legacy: Run | null = null;
  const experimental = retrieveImpact(before, after, documents, day, id, { ...INTEGRATED_RETRIEVAL, ...options, graph: true },
    run => { legacy = run; });
  const stable = legacy as Run | null;
  return mergeEvidence(before, after, documents, day, experimental, stable!, mode);
}

function mergeEvidence(before: Regulation, after: Regulation, docs: DocumentVersion[], day: string,
  experiment: Run, stable: Run, mode: "union" | "recovery" | "integrated"): Run {
  const byStable = new Map(stable.impacts.map(row => [pairKey(row), row]));
  const byExperiment = new Map(experiment.impacts.map(row => [pairKey(row), row]));
  const traces = new Map(experiment.obligationEvidence!.candidates.map(row => [pairKey(row), row]));
  const candidates: ReviewCandidate[] = [];
  const impacts: Impact[] = [];
  let complete = experiment.obligationEvidence!.complete;
  for (const change of experiment.changes.filter(item => item.substantive)) {
    const valid: { row: ReviewCandidate; impact: Impact }[] = [];
    for (const doc of docs) for (const segment of doc.segments) {
      const key = pairKey({ changeId: change.id, documentId: doc.document_id, segmentId: segment.segment_id });
      const left = byStable.get(key);
      const right = byExperiment.get(key);
      const trace = traces.get(key);
      const explicit = mode !== "union" ? explicitReferences(segment.text, doc, before, after, change) : [];
      if (!left && !right && !trace && !explicit.length) continue;
      const scope = applicability(after, doc, day, change);
      const markers: Evidence[] = [];
      const source = change.before ? before : after;
      const unit = change.before ?? change.after!;
      const add = (kind: EvidenceKind, reason: string, start: number | null = null, end: number | null = null) => {
        const anchor = { version: doc.document_version, page: segment.page_number, paragraph: segment.paragraph_index,
          hash: segment.content_hash, start, end };
        const citation = { documentId: source.document_id, version: source.version_id, hash: source.content_hash,
          url: source.source_url, path: unit.path, label: unit.label };
        markers.push({ id: "ev-" + sha(canonical([key, anchor, citation, kind, reason])).slice(0, 40),
          kind, reason, document: anchor, source: citation, applicability: scope });
      };
      const old = change.before?.text || "";
      const index = old ? segment.text.indexOf(old) : -1;
      const unique = index >= 0 && index === segment.text.lastIndexOf(old);
      const anchored = exactReference(segment.text, before, change) || exactReference(segment.text, after, change);
      if (unique) add("EXACT_CITATION", "改定前の記述が段落内で一意に一致", index, index + old.length);
      for (const match of explicit.slice(0, 3)) add("EXPLICIT_REFERENCE", match.reason, match.start, match.end);
      if (!explicit.length && anchored) add("EXPLICIT_REFERENCE", "制度名または法令番号と条項が一致");
      const structural = explicit.some(match => match.reason.startsWith("制度名"));
      if (structural) add("STRUCTURAL_MATCH", "明示された条・項・枝番号などの位置が一致");
      const linked = [left, right].find(entry => entry?.kind === "INDIRECT_IMPACT" || entry?.evidence.some(s => s.startsWith("参照経路")));
      if (linked) add("INDIRECT_DEPENDENCY", "登録済みの文書・条項参照を経由");
      if (trace?.routes.includes("OBLIGATION")) add("OBLIGATION_MATCH", "対象と行為または職種を照合");
      if (trace?.routes.includes("CHARACTER") || left?.scores.vector) add("SEMANTIC_MATCH", "語句の類似。修正の根拠としては不足");
      if (unique && describeText(old).numeric.length) add("NUMERIC_MATCH", "一致箇所に改定前の数値・単位を確認", index, index + old.length);
      const conflict = scope === "OUT_OF_SCOPE" || Boolean(trace?.anchors.includes("施設類型が異なる"));
      if (conflict) add("CONFLICTING_EVIDENCE", "対象の地域・サービス・適用期間または施設類型が異なる");
      const canPatch = scope === "MATCH" && !conflict && unique && anchored && change.after?.text &&
        doc.format !== "pdf" && !/[\r\n]/.test(change.after.text) &&
        (left?.kind === "DIRECT_IMPACT" || right?.kind === "DIRECT_IMPACT");
      const candidate = [left, right].some(row => row && row.kind !== "NO_IMPACT");
      const priority = !conflict && (candidate || explicit.length > 0);
      const tier: Tier = canPatch ? 1 : priority ? 2 : 3;
      if (tier === 3 || (!unique && !explicit.length && !linked))
        add("INSUFFICIENT_EVIDENCE", "具体的な書き換えを確定できる根拠が不足");
      const paths = [left && "hybrid", (right || trace) && "evidence", explicit.length > 0 && "reference"]
        .filter((value): value is ReviewCandidate["paths"][number] => !!value);
      const row = { id: "cand-" + sha(canonical([experiment.id, key, doc.document_version])).slice(0, 42),
        changeId: change.id, documentId: doc.document_id, version: doc.document_version,
        segmentId: segment.segment_id, tier, paths, evidence: markers };
      const scores = right?.scores ?? left?.scores ?? { bm25: 0, vector: 0, rrf: 0 };
      valid.push({ row, impact: { documentId: row.documentId, changeId: row.changeId, segmentId: row.segmentId,
        version: row.version, kind: tier === 1 ? "DIRECT_IMPACT" : conflict ? "NO_IMPACT" :
        linked ? "INDIRECT_IMPACT" : "HUMAN_REVIEW_REQUIRED", evidence: markers.map(marker => marker.reason), applicability: scope, scores } });
    }
    valid.sort((a, b) => a.row.tier - b.row.tier || b.row.evidence.filter(e => e.kind === "EXPLICIT_REFERENCE").length -
      a.row.evidence.filter(e => e.kind === "EXPLICIT_REFERENCE").length || b.impact.scores.rrf - a.impact.scores.rrf ||
      a.row.documentId.localeCompare(b.row.documentId) || a.row.segmentId.localeCompare(b.row.segmentId));
    if (mode === "integrated") {
      const perDoc = new Map<string, number>();
      for (const item of valid) if (item.row.tier === 2) {
        const count = perDoc.get(item.row.documentId) ?? 0;
        if (count >= 3) item.row.tier = 3;
        else perDoc.set(item.row.documentId, count + 1);
      }
    }
    // Retain all priority items under the global bound, limiting reference-only reading burden.
    const kept = valid.filter((item, i) => item.row.tier < 3 || i < 80);
    if (kept.length !== valid.length || candidates.length + kept.length > 1800) complete = false;
    for (const item of kept.slice(0, Math.max(0, 1800 - candidates.length))) {
      candidates.push(item.row);
      if (item.row.tier < 3) impacts.push(item.impact);
    }
  }
  return { ...experiment, impacts, recovery: { policy: recoveryPolicy, candidates, complete } };
}
