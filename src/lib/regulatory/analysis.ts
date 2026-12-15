import { articlePattern } from "./documents";
import { RegError, sha, type Change, type DiffKind, type DocumentVersion, type Impact,
  type Regulation, type Run, type Segment, type Unit } from "./model";

const norm = (text: string) => text.replace(/[！-～]/g, character => String.fromCharCode(character.charCodeAt(0) - 0xfee0))
  .replace(/[\s　]+/g, " ").trim();

export const numbers = (text: string) => norm(text).match(/\d+(?:[,.:]\d+)*|[〇零一二三四五六七八九十百千万億]+(?=円|日|月|年|時|分|回|人|割|％|%|条|項|号)/g) ?? [];
const references = (text: string) => norm(text).match(articlePattern) ?? [];
const same = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right);

function classify(before: Unit, after: Unit): DiffKind[] {
  if (norm(before.text) === norm(after.text) && before.timing === after.timing) return ["FORMAT_ONLY"];
  const kinds: DiffKind[] = [];
  const changed = (pattern: RegExp) => !same(before.text.match(pattern), after.text.match(pattern));
  if (!same(numbers(before.text), numbers(after.text))) kinds.push("NUMERIC_CHANGE");
  if (changed(/(?:\d+|[〇零一二三四五六七八九十百]+)(?:営業日|日|か月|月|年|時間|時|分)|期限|までに|以内/g) ||
      before.timing !== after.timing) kinds.push("DEADLINE_CHANGE");
  if (/をいう|と定義|とは[、,]/.test(before.text + after.text)) kinds.push("DEFINITION_CHANGE");
  if (changed(/しなければならない|義務|してはならない|必要がある|ものとする|努める|できる/g)) kinds.push("OBLIGATION_CHANGE");
  if (/ただし|除く|に限り|場合に限|にかかわらず/.test(before.text + after.text)) kinds.push("EXCEPTION_CHANGE");
  if (!same(references(before.text), references(after.text))) kinds.push("REFERENCE_CHANGE");
  return kinds.length ? kinds : ["REPLACEMENT"];
}

export function compareVersions(before: Regulation, after: Regulation): Change[] {
  if (before.document_id !== after.document_id || before.source !== after.source || before.version_id === after.version_id)
    throw new RegError(400, "VERSION_PAIR_REQUIRED");

  const result: Change[] = [];
  const used = new Set<string>();
  const rightByPath = new Map(after.normalized_content.map(unit => [unit.path, unit]));
  const key = (unit: Unit) => JSON.stringify([unit.kind, unit.timing, norm(unit.text)]);
  const group = (entries: Unit[]) => {
    const byText = new Map<string, Unit[]>();
    for (const entry of entries) {
      const text = key(entry);
      const matches = byText.get(text) ?? [];
      matches.push(entry);
      byText.set(text, matches);
    }
    return byText;
  };
  const leftGroups = group(before.normalized_content);
  const rightGroups = group(after.normalized_content);
  const matched = new Set<string>();
  const add = (left: Unit | null, right: Unit | null, kinds: DiffKind[]) => {
    result.push({ id: "c-" + sha(JSON.stringify([before.version_id, after.version_id, left?.path, right?.path])).slice(0, 24),
      before: left, after: right, kinds, substantive: kinds.some(kind => !["FORMAT_ONLY", "RELOCATION", "RENUMBERING"].includes(kind)) });
  };

  // Preserve stable unchanged paths before pairing unique relocations, including swaps.
  for (const left of before.normalized_content) {
    const right = rightByPath.get(left.path);
    if (right && key(left) === key(right)) {
      matched.add(left.path);
      used.add(right.path);
      if (left.text !== right.text || left.label !== right.label) add(left, right, ["FORMAT_ONLY"]);
    }
  }
  for (const left of before.normalized_content) {
    if (matched.has(left.path)) continue;
    const options = rightGroups.get(key(left)) ?? [];
    const right = options[0];
    if (leftGroups.get(key(left))?.length === 1 && options.length === 1 && !used.has(right.path)) {
      used.add(right.path);
      matched.add(left.path);
      add(left, right, [left.label === right.label ? "RELOCATION" : "RENUMBERING"]);
    }
  }
  for (const left of before.normalized_content) {
    if (matched.has(left.path)) continue;
    const right = rightByPath.get(left.path);
    if (!right || used.has(right.path)) add(left, null, rightGroups.has(key(left)) ? ["UNKNOWN"] : ["DELETION"]);
    else {
      used.add(right.path);
      add(left, right, classify(left, right));
    }
  }
  for (const right of after.normalized_content) {
    if (!used.has(right.path)) add(null, right, leftGroups.has(key(right)) ? ["UNKNOWN"] : ["ADDITION"]);
  }
  return result;
}

function terms(text: string) {
  const counts = new Map<string, number>();
  const compact = norm(text).toLowerCase().replace(/[^\p{L}\p{N}]/gu, " ");
  for (const word of compact.split(/\s+/)) {
    if (!word) continue;
    for (let index = 0; index < Math.max(1, word.length - 1); index++) {
      const term = word.slice(index, index + 2);
      counts.set(term, (counts.get(term) ?? 0) + 1);
    }
  }
  return counts;
}

interface Indexed {
  doc: DocumentVersion;
  segment: Segment;
  terms: Map<string, number>;
  size: number;
  magnitude: number;
}

function indexCorpus(documents: DocumentVersion[]) {
  if (documents.reduce((sum, doc) => sum + doc.segments.length, 0) > 6000)
    throw new RegError(422, "ANALYSIS_CORPUS_LIMIT");
  const frequency = new Map<string, number>();
  const entries: Indexed[] = [];
  for (const doc of documents) {
    for (const segment of doc.segments) {
      const tokens = terms(segment.text);
      for (const token of tokens.keys()) frequency.set(token, (frequency.get(token) ?? 0) + 1);
      const weights = [...tokens.values()];
      entries.push({ doc, segment, terms: tokens,
        size: weights.reduce((sum, value) => sum + value, 0),
        magnitude: Math.sqrt(weights.reduce((sum, value) => sum + value * value, 0)) });
    }
  }
  return { entries, frequency, mean: entries.reduce((sum, entry) => sum + entry.size, 0) / (entries.length || 1) || 1 };
}

export function applicability(reg: Regulation, doc: DocumentVersion, asOf: string, change: Change): Impact["applicability"] {
  const { jurisdiction, services, conditions } = reg.scope;
  if (jurisdiction !== "全国" && doc.jurisdiction && jurisdiction !== doc.jurisdiction) return "OUT_OF_SCOPE";
  if (services.length && doc.service && !services.includes(doc.service)) return "OUT_OF_SCOPE";
  if (reg.effective_date && reg.effective_date > asOf) return "FUTURE";
  if (!reg.effective_date || !doc.jurisdiction || !doc.service || !services.length || conditions ||
      change.before?.timing !== "main" || change.after?.timing !== "main" ||
      change.kinds.some(kind => kind === "EXCEPTION_CHANGE" || kind === "UNKNOWN")) return "UNKNOWN";
  return "MATCH";
}

const referenceNumber = (value: string) => {
  const digits = "〇一二三四五六七八九";
  const unit: Record<string, number> = { 十: 10, 百: 100, 千: 1000, 万: 10000 };
  const text = norm(value).replaceAll("零", "〇");
  if (!/[十百千万]/.test(text))
    return text.replace(/[〇一二三四五六七八九]/g, character => String(digits.indexOf(character))).replace(/^0+(?=\d)/, "");
  let total = 0, group = 0, digit = 0;
  for (const character of text) {
    if (character === "万") {
      total += (group + digit || 1) * unit[character];
      group = digit = 0;
    } else if (unit[character]) {
      group += (digit || 1) * unit[character];
      digit = 0;
    } else {
      digit = (digit * 10) + (digits.includes(character) ? digits.indexOf(character) : Number(character));
    }
  }
  return String(total + group + digit);
};

function canonicalArticle(value: string) {
  return value.replace(/^第/, "").replace("条", "").split("の").map(referenceNumber).join("-");
}

function exactReference(text: string, reg: Regulation, change: Change) {
  const article = (change.before?.label ?? change.after?.label ?? "").match(articlePattern)?.[0];
  if (!article) return false;
  for (const name of [reg.title, reg.law_number]) {
    if (!name) continue;
    let start = text.indexOf(name);
    while (start >= 0) {
      const tail = text.slice(start + name.length, start + name.length + 36).replace(/^\s*(?:の\s*)?/, "");
      const reference = tail.match(new RegExp("^" + articlePattern.source))?.[0];
      if (reference && canonicalArticle(reference) === canonicalArticle(article)) return true;
      start = text.indexOf(name, start + name.length);
    }
  }
  return false;
}

function rank(corpus: ReturnType<typeof indexCorpus>, before: Regulation, after: Regulation, change: Change) {
  const query = terms([change.before?.text, change.after?.text].filter(Boolean).join(" "));
  const magnitude = Math.hypot(...query.values()) || 1;
  const candidates = corpus.entries.map(entry => {
    const { text } = entry.segment;
    const ref = exactReference(text, before, change) || exactReference(text, after, change);
    const quote = (change.before?.text.length ?? 0) >= 8 && text.includes(change.before!.text);
    let bm25 = 0;
    let dot = 0;
    for (const [term, count] of query) {
      const tf = entry.terms.get(term);
      if (!tf) continue;
      const df = corpus.frequency.get(term)!;
      bm25 += Math.log(1 + (corpus.entries.length - df + 0.5) / (df + 0.5)) *
        tf * 2.2 / (tf + 1.2 * (0.25 + 0.75 * entry.size / corpus.mean));
      dot += tf * count;
    }
    return { entry, ref, quote, bm25, vector: dot / ((entry.magnitude || 1) * magnitude), rrf: 0 };
  });
  const byId = (a: typeof candidates[number], b: typeof candidates[number]) =>
    a.entry.segment.segment_id.localeCompare(b.entry.segment.segment_id);
  const rankings = [
    candidates.filter(item => item.bm25 > 0).sort((a, b) => b.bm25 - a.bm25 || byId(a, b)),
    candidates.filter(item => item.vector > 0).sort((a, b) => b.vector - a.vector || byId(a, b)),
    candidates.filter(item => item.ref || item.quote)
      .sort((a, b) => Number(b.ref && b.quote) - Number(a.ref && a.quote) || byId(a, b)),
  ];
  for (const ranking of rankings) ranking.slice(0, 40).forEach((item, index) => { item.rrf += 1 / (61 + index); });
  return candidates.sort((a, b) => Number(b.ref) - Number(a.ref) || b.rrf - a.rrf || byId(a, b));
}

/** An isolated character-vector baseline for the evaluation harness. */
export function vectorBaseline(before: Regulation, after: Regulation, documents: DocumentVersion[]) {
  const corpus = indexCorpus(documents);
  const change = compareVersions(before, after).find(item => item.substantive);
  if (!change) return [];
  return rank(corpus, before, after, change).filter(item => item.vector > 0)
    .sort((a, b) => b.vector - a.vector || a.entry.segment.segment_id.localeCompare(b.entry.segment.segment_id))
    .map(item => ({ segmentId: item.entry.segment.segment_id, score: item.vector }));
}

export function analyze(before: Regulation, after: Regulation, documents: DocumentVersion[], asOf: string, id: string): Run {
  const changes = compareVersions(before, after);
  if (changes.length > 150) throw new RegError(422, "DIFF_LIMIT");
  const corpus = indexCorpus(documents);
  const incoming = new Map<string, Indexed[]>();
  const documentIds = new Set(documents.map(doc => doc.document_id));
  for (const entry of corpus.entries) {
    for (const ref of entry.segment.cross_references.filter(ref => documentIds.has(ref))) {
      const edges = incoming.get(ref) ?? [];
      edges.push(entry);
      incoming.set(ref, edges);
    }
  }
  const impacts: Impact[] = [];
  const cycles = new Set<string>();
  for (const change of changes.filter(diff => diff.substantive)) {
    const result = new Map<string, Impact>();
    const seeds = new Set<string>();
    for (const candidate of rank(corpus, before, after, change)
      .filter(item => item.ref || item.quote || item.vector >= 0.18).slice(0, 20)) {
      const { doc, segment } = candidate.entry;
      const scope = applicability(after, doc, asOf, change);
      const evidence = [
        ...(candidate.ref ? ["法令名・条番号の明示参照"] : []),
        ...(candidate.quote ? ["旧条文の完全一致"] : []),
      ];
      let kind: Impact["kind"];
      if (scope === "OUT_OF_SCOPE") kind = "NO_IMPACT";
      else if (scope !== "MATCH") kind = "HUMAN_REVIEW_REQUIRED";
      else if (candidate.ref && candidate.quote) kind = "DIRECT_IMPACT";
      else if (evidence.length) kind = "POSSIBLE_IMPACT";
      else kind = "HUMAN_REVIEW_REQUIRED";
      if (kind === "DIRECT_IMPACT") seeds.add(doc.document_id);
      result.set(segment.segment_id, { changeId: change.id, documentId: doc.document_id, version: doc.document_version,
        segmentId: segment.segment_id, kind, applicability: scope, evidence,
        scores: { bm25: candidate.bm25, vector: candidate.vector, rrf: candidate.rrf } });
    }

    const explored = new Set<string>();
    const queue = [...seeds].map(doc => ({ doc, trail: [doc] }));
    for (let index = 0; index < queue.length && index < 100; index++) {
      const { doc, trail } = queue[index];
      if (trail.length > 3 || explored.has(doc)) continue;
      explored.add(doc);
      for (const entry of (incoming.get(doc) ?? []).slice(0, 60)) {
        const next = entry.doc.document_id;
        if (trail.includes(next)) {
          cycles.add([...trail, next].join(" → "));
          continue;
        }
        const scope = applicability(after, entry.doc, asOf, change);
        if (scope === "OUT_OF_SCOPE") continue;
        const previous = result.get(entry.segment.segment_id);
        if (previous?.kind !== "DIRECT_IMPACT" && !previous?.evidence.some(value => value.startsWith("参照経路"))) {
          result.set(entry.segment.segment_id, { changeId: change.id, documentId: next, version: entry.doc.document_version,
            segmentId: entry.segment.segment_id, kind: scope === "MATCH" ? "INDIRECT_IMPACT" : "HUMAN_REVIEW_REQUIRED",
            applicability: scope, evidence: ["参照経路 " + [...trail, next].reverse().join(" → ")],
            scores: previous?.scores ?? { bm25: 0, vector: 0, rrf: 0 } });
        }
        if (queue.length < 100 && !explored.has(next)) queue.push({ doc: next, trail: [...trail, next] });
      }
    }
    impacts.push(...result.values());
  }
  return { id, beforeVersion: before.version_id, afterVersion: after.version_id, changes, impacts, asOf,
    corpus: documents.map(doc => ({ documentId: doc.document_id, version: doc.document_version })), cycles: [...cycles] };
}
