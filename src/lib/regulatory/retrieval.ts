import { applicability, compareVersions, exactReference, lexicalIndex, type DifferentialCache } from "./analysis";
import { canonical, RegError, sha, type DocumentVersion, type Impact, type Regulation, type Run, type Segment } from "./model";
import { COMPILER_VERSION, describeText, type Obligation } from "./obligations";
import { semanticDiff, type SemanticChange } from "./semantic-diff";
import { DICTIONARY_VERSION, normalizeTerm, referenceAliases, scopedTerms, termMatches } from "./terminology";

export type Route = "BM25" | "CHARACTER" | "EXACT_REFERENCE" | "SCOPED_ALIAS" | "TERMINOLOGY" | "OBLIGATION" | "DEPENDENCY" | "SEMANTIC";
export interface CandidateTrace {
  changeId: string;
  documentId: string;
  segmentId: string;
  version: string;
  rank: number;
  routes: Route[];
  anchors: string[];
  outcome: "SELECTED" | "SCOPE_EXCLUDED" | "RETRIEVAL_ONLY";
  applicability: Impact["applicability"];
  dictionaryIds: string[];
}
export interface RetrievalEvidence {
  policy: string;
  dictionaryVersion: string;
  compilerVersion: string;
  semantic: SemanticChange[];
  candidates: CandidateTrace[];
  complete: boolean;
}
export interface SemanticVectors {
  model: string;
  queries: ReadonlyMap<string, readonly number[]>;
  segments: ReadonlyMap<string, readonly number[]>;
}
export interface RetrievalOptions {
  temporal?: boolean;
  aliases?: boolean;
  obligations?: boolean;
  rerank?: boolean;
  graph?: boolean;
  cache?: DifferentialCache;
  scope?: string;
  dependencies?: Run["dependencies"];
  semanticVectors?: SemanticVectors;
}

// Frozen decision policy. The initial cutoffs are grounded in error analysis and
// intentionally separate discovery from the queue of evidence-backed candidates.
export const RETRIEVAL_POLICY = Object.freeze({
  version: "evidence/1", routeLimit: 40, candidatesPerChange: 80, retainedPerChange: 24,
  maxTrace: 1800, legacyVectorGate: .18, optionalVectorGate: .55,
});
export const INTEGRATED_RETRIEVAL: RetrievalOptions = Object.freeze({
  temporal: true, aliases: true, obligations: true, rerank: true, graph: true,
});

const folded = normalizeTerm;
const labelsOnly = (text: string) => /(?:^[□※]|[：:]\s*$|【[^】]+】\s*$)/.test(text.trim());
const staffingRole = /管理栄養士|栄養士|看護職員|介護職員|生活相談員|機能訓練指導員/g;
const placement = /員数|人員基準|人員に関する基準|配置|従業者|置かない|置くべき/;
const facility = /介護老人保健施設|介護医療院|病院|診療所/g;
const protectedBoundary = /ただし|を除く|に限り|場合に限|にかかわらず/;
const conceptActions: [RegExp, string][] = [[/保存|保管/, "retention"], [/配置|員数|確保/, "staffing"],
  [/報告|提出/, "submission"], [/研修/, "training"], [/開催/, "meeting"], [/実施|訓練/, "execution"]];
function sameAction(left: string, right: string) {
  return left === right || conceptActions.some(([matches]) => matches.test(left) && matches.test(right));
}

interface DocSignal {
  document: DocumentVersion;
  segment: Segment;
  context: string;
  slots: ReturnType<typeof describeText>;
}

function contextualize(documents: DocumentVersion[]) {
  return new Map(documents.flatMap(doc => doc.segments.map((segment, index) => {
    const neighbors = doc.segments.slice(Math.max(0, index - 2), index + 3).filter((other) =>
      other.page_number === segment.page_number && (other.heading_path.join("/") === segment.heading_path.join("/") ||
      doc.format === "pdf" || !segment.heading_path.length));
    const context = [doc.title, ...segment.heading_path, ...neighbors.map(item => item.text)].join("\n").slice(0, 3600);
    return [segment.segment_id, { document: doc, segment, context, slots: describeText(segment.text) }] as const;
  })));
}

function targetFacility(law: string) {
  const pattern = /^(介護老人保健施設|介護医療院)である|^療養病床.{0,120}を有する(病院又は診療所)/;
  const match = pattern.exec(law);
  return match ? [...(match[1] ?? match[2]).matchAll(facility)].map(item => item[0]) : [];
}

function termOverlap(expected: Obligation[], signal: DocSignal) {
  const text = folded(signal.segment.text);
  const targets = expected.flatMap(record => record.regulated_object ? [folded(record.regulated_object.quote)] : []);
  const actions = expected.flatMap(record => record.regulated_action ? [record.regulated_action.quote] : []);
  const object = targets.some(target => target.length >= 2 && text.includes(target));
  const action = signal.slots.actions.some(match => actions.some(expected => sameAction(expected, match.quote)));
  return { object, action, conflict: Boolean(targets.length && signal.slots.object && actions.length &&
    !object && !targets.some(target => target.includes(folded(signal.slots.object!.quote)))) };
}

export function cosineSimilarity(a: readonly number[] | undefined, b: readonly number[] | undefined) {
  if (!a || !b || !a.length || a.length !== b.length || a.length > 3072 ||
    a.some(value => !Number.isFinite(value) || Math.abs(value) > 1e6) ||
    b.some(value => !Number.isFinite(value) || Math.abs(value) > 1e6)) return 0;
  const dot = a.reduce((sum, value, index) => sum + value * b[index], 0);
  const magnitude = Math.hypot(...a) * Math.hypot(...b);
  return magnitude ? dot / magnitude : 0;
}

export function retrieveImpact(before: Regulation, after: Regulation, documents: DocumentVersion[], day: string, id: string,
  requested: RetrievalOptions = INTEGRATED_RETRIEVAL, observeHybrid?: (run: Run) => void): Run {
  const options = { ...requested };
  const changes = compareVersions(before, after);
  if (changes.length > 150) throw new RegError(422, "DIFF_LIMIT");
  const semantic = semanticDiff(before, after, changes);
  const lexical = lexicalIndex(documents, options.cache, options.scope);
  const signals = contextualize(documents);
  const graph = options.graph
    ? lexical.withDependencies(before, after, day, id, options.dependencies) : null;
  if (graph) observeHybrid?.(graph);
  const impacts: Impact[] = [];
  const candidates: CandidateTrace[] = [];
  let complete = true;

  for (const change of changes.filter(item => item.substantive)) {
    const meaning = semantic.find(item => item.changeId === change.id)!;
    const expected = [meaning.before, meaning.after].filter((item): item is Obligation => item !== null);
    const lawText = change.before?.text ?? change.after?.text ?? "";
    const joined = lawText + (change.after?.text ?? "");
    const disciplines = new Set(joined.match(staffingRole) ?? []);
    const requirementFacilities = targetFacility(lawText);
    const isException = protectedBoundary.test(joined) ||
      meaning.kinds.includes("EXCEPTION") || change.before?.timing === "transition" || change.after?.timing === "transition";
    const aliases = options.aliases ? referenceAliases(after.document_id) : [];
    const linked = new Map(graph?.impacts.filter(item => item.changeId === change.id && item.kind === "INDIRECT_IMPACT")
      .map(item => [item.segmentId, item] as const));
    const scored = lexical.candidates(before, after, change).map(candidate => {
      const signal = signals.get(candidate.segment.segment_id)!;
      const entries = options.aliases ? scopedTerms(after.document_id, signal.document.service) : [];
      const lawTerms = new Set(termMatches(joined, entries).map(item => item.id));
      const dictionary = termMatches(signal.context, entries).filter(term => lawTerms.has(term.id)).map(item => item.id);
      const junctions = [signal.segment.text, ...signal.segment.heading_path, signal.context].map(folded);
      const alias = aliases.find(item => junctions.some(text =>
        exactReference(text, { ...after, title: folded(item.label), law_number: null }, change)));
      const slot = termOverlap(expected, signal);
      const observedFacilities: string[] = signal.context.match(facility) ?? [];
      const facilityMatch = requirementFacilities.some(item => observedFacilities.includes(item));
      const facilityConflict = requirementFacilities.length > 0 && observedFacilities.length > 0 && !facilityMatch;
      const matchingRole = (signal.segment.text.match(staffingRole) ?? []).some(value => disciplines.has(value));
      const hasPlacement = placement.test(signal.context);
      const relevantStaffing = matchingRole && (hasPlacement || facilityMatch) && !facilityConflict &&
        (!isException || /除く|置かない|例外|ただし/.test(signal.context));
      const form = labelsOnly(signal.segment.text);
      const semanticScore = options.semanticVectors ?
        cosineSimilarity(options.semanticVectors.queries.get(change.id), options.semanticVectors.segments.get(signal.segment.segment_id)) : 0;
      return { ...candidate, slot, alias, dictionary, relevantStaffing, facilityConflict, form,
        context: signal.context, semanticScore, linked: linked.get(signal.segment.segment_id), rrf: 0, routes: [] as Route[] };
    });

    type Ranked = typeof scored[number];
    const order = (a: Ranked, b: Ranked) => a.segment.segment_id.localeCompare(b.segment.segment_id);
    const channel = (route: Route, values: Ranked[], sort: (a: Ranked, b: Ranked) => number) => {
      values.sort((a, b) => sort(a, b) || order(a, b)).slice(0, RETRIEVAL_POLICY.routeLimit).forEach((item, index) => {
        item.routes.push(route);
        item.rrf += 1 / (61 + index);
      });
    };
    channel("BM25", scored.filter(item => item.bm25 > 0), (a, b) => b.bm25 - a.bm25);
    channel("CHARACTER", scored.filter(item => item.vector > 0), (a, b) => b.vector - a.vector);
    channel("EXACT_REFERENCE", scored.filter(item => item.ref || item.quote), (a, b) => Number(b.ref && b.quote) - Number(a.ref && a.quote));
    if (options.aliases) {
      channel("SCOPED_ALIAS", scored.filter(item => item.alias), (a, b) => Number(b.relevantStaffing) - Number(a.relevantStaffing));
      channel("TERMINOLOGY", scored.filter(item => item.dictionary.length), (a, b) => b.dictionary.length - a.dictionary.length || b.vector - a.vector);
    }
    if (options.obligations) channel("OBLIGATION", scored.filter(item => (item.slot.object && item.slot.action) || item.relevantStaffing),
      (a, b) => Number(b.slot.object && b.slot.action) - Number(a.slot.object && a.slot.action) || b.vector - a.vector);
    if (options.graph) channel("DEPENDENCY", scored.filter(item => item.linked), (a, b) => b.vector - a.vector);
    if (options.semanticVectors) channel("SEMANTIC", scored.filter(item => item.semanticScore >= RETRIEVAL_POLICY.optionalVectorGate),
      (a, b) => b.semanticScore - a.semanticScore);

    const value = (item: Ranked) => item.rrf + (item.ref && item.quote ? .25 : 0) + (options.rerank ?
      (item.slot.object && item.slot.action ? .12 : 0) + (item.relevantStaffing ? .10 : 0) + (item.ref || item.alias ? .06 : 0) +
      (item.linked ? .07 : 0) - (item.facilityConflict ? .12 : 0) - (item.form && !item.ref ? .08 : 0) : 0);
    const pool = scored.filter(item => item.routes.length).sort((a, b) => value(b) - value(a) || order(a, b));
    if (pool.length > RETRIEVAL_POLICY.candidatesPerChange) complete = false;
    let retained = 0;
    for (const [rank, item] of pool.slice(0, RETRIEVAL_POLICY.candidatesPerChange).entries()) {
      const { document: doc, segment } = item;
      const scopedReg = options.temporal ? after : { ...after, temporal: undefined, effective_date: day };
      const scope = applicability(scopedReg, doc, day, change);
      const grounded = item.ref && item.quote;
      const explicit = item.ref || Boolean(item.alias);
      const operational = options.obligations && (item.slot.object && item.slot.action || item.relevantStaffing);
      const weakReference = explicit && (!isException || item.relevantStaffing || (item.slot.object && item.slot.action));
      const eligible = options.rerank
        ? grounded || Boolean(item.linked) || (!item.facilityConflict && (!item.form || item.ref) &&
          (weakReference || operational || item.quote))
        : grounded || explicit || operational || Boolean(item.linked) || item.quote || item.vector >= RETRIEVAL_POLICY.legacyVectorGate;
      const anchors = [
        ...(item.ref ? ["法令名・条番号"] : []), ...(item.quote ? ["旧条文の完全一致"] : []),
        ...(item.alias ? ["出典付き略称・条番号"] : []),
        ...(item.slot.object && item.slot.action ? ["対象と行為の両方が一致"] : []),
        ...(item.relevantStaffing ? ["配置・職種の記述に対応"] : []),
        ...(item.linked ? ["確認・明示参照の経路"] : []),
        ...(item.facilityConflict ? ["施設類型が異なる"] : []),
        ...(item.form && !item.ref ? ["入力欄・選択肢"] : []),
        ...(item.slot.conflict ? ["記載された対象が異なる可能性"] : []),
      ];
      const chosen = eligible && retained < RETRIEVAL_POLICY.retainedPerChange && scope !== "OUT_OF_SCOPE";
      const outcome = scope === "OUT_OF_SCOPE" ? "SCOPE_EXCLUDED" : chosen ? "SELECTED" : "RETRIEVAL_ONLY";
      if (scope !== "OUT_OF_SCOPE" && eligible && !chosen) complete = false;
      if (candidates.length < RETRIEVAL_POLICY.maxTrace)
        candidates.push({ changeId: change.id, documentId: doc.document_id, segmentId: segment.segment_id,
          version: doc.document_version, rank: rank + 1, routes: item.routes, anchors, outcome, applicability: scope,
          dictionaryIds: [...new Set([...item.dictionary, ...(item.alias ? [item.alias.id] : [])])] });
      else complete = false;
      if (!chosen) continue;
      retained++;
      const entity = expected.find(item => item.obligated_entity)?.obligated_entity;
      const observed = signals.get(segment.segment_id)?.slots.entity;
      const entityConflict = entity && observed && folded(entity.quote) !== folded(observed.quote);
      const kind: Impact["kind"] = scope !== "MATCH" || entityConflict ? "HUMAN_REVIEW_REQUIRED" : grounded ? "DIRECT_IMPACT" :
        item.linked ? "INDIRECT_IMPACT" : explicit || operational || item.quote ? "POSSIBLE_IMPACT" : "HUMAN_REVIEW_REQUIRED";
      impacts.push({ documentId: doc.document_id, segmentId: segment.segment_id, version: doc.document_version, changeId: change.id,
        kind, applicability: scope, evidence: anchors.length ? anchors : ["語句が類似。根拠の確認が必要"],
        scores: { bm25: item.bm25, vector: item.vector, rrf: item.rrf } });
    }
  }
  const evidence: RetrievalEvidence = {
    policy: RETRIEVAL_POLICY.version + "/" + sha(canonical({
      temporal: options.temporal, aliases: options.aliases, obligations: options.obligations,
      rerank: options.rerank, graph: options.graph, semanticModel: options.semanticVectors?.model,
    })).slice(0, 12),
    dictionaryVersion: DICTIONARY_VERSION, compilerVersion: COMPILER_VERSION, semantic, candidates, complete,
  };
  return { id, beforeVersion: before.version_id, afterVersion: after.version_id, changes, impacts, asOf: day,
    corpus: documents.map(doc => ({ documentId: doc.document_id, version: doc.document_version })),
    cycles: graph?.cycles ?? [], dependencies: graph?.dependencies ?? [], indexStats: lexical.stats, obligationEvidence: evidence };
}
