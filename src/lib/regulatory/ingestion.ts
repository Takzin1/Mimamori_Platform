import { z } from "zod";
import { articlePattern, fileBytes, parseDocument } from "./documents";
import { format, id, isoDate, RegError, scopeSchema, sha, type Regulation, type Unit } from "./model";

export const metadataSchema = z.object({
  document_id: id, version_id: id, title: z.string().trim().min(1).max(160),
  document_type: z.string().trim().min(1).max(80), law_number: z.string().trim().min(1).max(120).nullable().default(null),
  source_url: z.url().max(1000).nullable().default(null),
  promulgation_date: isoDate.nullable().default(null), publication_date: isoDate.nullable().default(null),
  effective_date: isoDate.nullable().default(null), scope: scopeSchema,
}).strict();

export const egovLawId = z.string().regex(/^[0-9]{3}[A-Z0-9]{12}$/);
const egovRevisionId = z.string().regex(/^[0-9]{3}[A-Z0-9]{12}_[0-9]{8}_[A-Z0-9]{15}$/);

export const ingestionSchema = z.discriminatedUnion("adapter", [
  z.object({ adapter: z.literal("upload"), source: z.enum(["upload", "mhlw", "fee", "municipal"]),
    meta: metadataSchema, format, content: z.string().max(2_000_004) }).strict(),
  z.object({ adapter: z.enum(["mhlw", "fee"]), meta: metadataSchema }).strict(),
  z.object({ adapter: z.literal("egov"), revision: egovRevisionId,
    scope: scopeSchema }).strict(),
]);

function timing(text: string, supplemental: boolean): Unit["timing"] {
  if (/経過措置|なお従前の例|みなす/.test(text) && supplemental) return "transition";
  if (/施行期日|施行する|施行の日/.test(text) && supplemental) return "commencement";
  return supplemental ? "supplement" : "main";
}

function numberedPath(path: string, counts: Map<string, number>) {
  const occurrence = (counts.get(path) ?? 0) + 1;
  counts.set(path, occurrence);
  return occurrence === 1 ? path : path + "~" + occurrence;
}

/** Structural text uploads. Section markers, article/paragraph/item labels and table rows retain order. */
export function parseRegulatoryText(lines: string[]): Unit[] {
  let section = "本則";
  let article = "";
  let paragraph = "";
  let currentTiming: Unit["timing"] = "main";
  const counts = new Map<string, number>();
  const result: Unit[] = [];
  for (const line of lines) {
    const text = line.replace(/^\s*#{1,6}\s+/, "").trim();
    if (!text) continue;
    if (/^附\s*則/.test(text) || /^別表/.test(text)) {
      section = text;
      article = "";
      paragraph = "";
      currentTiming = timing(text, /^附/.test(text));
      result.push({ path: numberedPath(text, counts), label: text, kind: "section", text, timing: currentTiming });
      continue;
    }
    const heading = /^[（(].+[）)]$/.test(text);
    if (heading) currentTiming = timing(text, /^附/.test(section));
    const articleMatch = new RegExp("^(" + articlePattern.source + ")\\s*").exec(text);
    const para = /^([0-9０-９]+)[\s　]+/.exec(text);
    const item = /^([一二三四五六七八九十]+)[\s　]+/.exec(text);
    let body = text;
    let kind = heading ? "heading" : /^\|/.test(text) ? "row" : /^(注[記：:]?|備考)(?:\s|[：:]|$)/.test(text) ? "note" : "text";
    let label = article || section;
    if (articleMatch) {
      article = articleMatch[1];
      paragraph = "";
      label = article;
      kind = "article";
      body = text.slice(articleMatch[0].length);
      if (!body) continue;
    } else if (para) {
      paragraph = para[1].normalize("NFKC");
      label += "/第" + paragraph + "項";
      kind = "paragraph";
      body = text.slice(para[0].length);
    } else if (item) {
      label += (paragraph ? "/第" + paragraph + "項" : "") + "/第" + item[1] + "号";
      kind = "item";
      body = text.slice(item[0].length);
    }
    const unitTiming = timing(text, /^附/.test(section));
    result.push({
      path: numberedPath(section + "/" + label + "/" + kind, counts),
      label, kind, text: body || text, timing: unitTiming === "supplement" ? currentTiming : unitTiming,
    });
  }
  return result;
}

interface LawNode { tag: string; attr?: Record<string, string>; children?: (LawNode | string)[] }
const lawNode: z.ZodType<LawNode> = z.lazy(() => z.object({
  tag: z.string(), attr: z.record(z.string(), z.string()).optional(),
  children: z.array(z.union([z.string(), lawNode])).optional(),
}));
const egovResponse = z.object({
  law_info: z.object({ law_id: id, law_num: z.string().min(1), law_type: z.string(),
    promulgation_date: isoDate.nullable() }),
  revision_info: z.object({ law_revision_id: id, law_title: z.string().min(1),
    amendment_promulgate_date: isoDate.nullable(), amendment_enforcement_date: isoDate.nullable(),
    amendment_enforcement_comment: z.string().nullable().optional(), repeal_status: z.string().optional() }),
  law_full_text: lawNode,
});

const units = new Set(["Paragraph", "Item", "TableRow", "TableHeaderRow", "Note", "Remarks",
  "SupplProvision", "Article", "AppdxTable", ...Array.from({ length: 10 }, (_, i) => "Subitem" + (i + 1))]);
const sections = new Set(["MainProvision", "SupplProvision", "Chapter", "Section", "Subsection", "Division", "Part",
  "Article", "Paragraph", "Item", "AppdxTable", ...units]);
function legalText(node: LawNode, skipNested: boolean): string {
  return (node.children ?? []).map(child => typeof child === "string" ? child :
    (skipNested && units.has(child.tag)) || /^(Rt|ArticleTitle|ParagraphNum|ItemTitle|SupplProvisionLabel|Subitem\d+Title)$/.test(child.tag)
      ? "" : legalText(child, skipNested)).join("");
}

export function parseEgovTree(root: LawNode): Unit[] {
  const result: Unit[] = [];
  const counts = new Map<string, number>();
  function visit(node: LawNode, parent: string, title: string, supplemental: boolean, context: string) {
    const children = (node.children ?? []).filter((child): child is LawNode => typeof child !== "string");
    const articleTitle = children.find(child => child.tag === "ArticleTitle");
    const caption = children.find(child => child.tag === "ArticleCaption" || child.tag === "ParagraphCaption");
    const label = articleTitle ? legalText(articleTitle, false) : title;
    const extra = caption ? legalText(caption, false) : context;
    const supplement = supplemental || node.tag === "SupplProvision";
    const path = sections.has(node.tag) ? numberedPath(parent + "/" + node.tag + "[" +
      (node.attr?.Num || node.attr?.AmendLawNum || label || "1") + "]", counts) : parent;
    if (units.has(node.tag)) {
      const text = legalText(node, true).trim();
      if (text) result.push({
        path, label: label || node.tag, kind: node.tag, text,
        timing: timing(extra + " " + text, supplement),
      });
    }
    for (const child of children) visit(child, path, label, supplement, extra);
  }
  visit(root, "", "", false, "");
  return result;
}

async function fetchCapped(url: URL, transport: typeof fetch, limit: number) {
  try {
    const response = await transport(url, { redirect: "error", signal: AbortSignal.timeout(12_000) });
    if (!response.ok || !response.body) throw new Error("Upstream error");
    const body = response.body.getReader();
    const parts: Uint8Array[] = [];
    let size = 0;
    try {
      for (;;) {
        const { done, value } = await body.read();
        if (done) break;
        size += value.length;
        if (size > limit) throw new RegError(422, "SOURCE_LIMIT");
        parts.push(value);
      }
    } finally {
      await body.cancel().catch(() => {});
    }
    return Buffer.concat(parts);
  } catch (error) {
    if (error instanceof RegError) throw error;
    throw new RegError(502, "SOURCE_UNAVAILABLE");
  }
}

export async function listEgovRevisions(lawId: string, transport: typeof fetch = fetch) {
  const safeId = egovLawId.safeParse(lawId);
  if (!safeId.success) throw new RegError(400, "INVALID_INPUT");
  const url = new URL("https://laws.e-gov.go.jp/api/2/law_revisions/" + safeId.data);
  url.search = "response_format=json";
  const raw = await fetchCapped(url, transport, 1_500_000);
  try {
    const data = z.object({
      law_info: z.object({ law_id: egovLawId, law_num: z.string() }),
      revisions: z.array(z.object({
        law_revision_id: egovRevisionId, law_title: z.string(),
        amendment_enforcement_date: isoDate.nullable(),
        amendment_promulgate_date: isoDate.nullable(),
        current_revision_status: z.string(), updated: z.string().nullable().optional(),
      })).max(500),
    }).parse(JSON.parse(raw.toString("utf8")));
    if (data.law_info.law_id !== lawId || data.revisions.some(item => !item.law_revision_id.startsWith(lawId + "_")))
      throw new Error("Law identifier mismatch");
    return data;
  } catch {
    throw new RegError(502, "EGOV_INVALID_RESPONSE");
  }
}

function sourceUrl(value: string | null) {
  const url = value ? new URL(value) : null;
  if (url && (url.protocol !== "https:" || url.username || url.password || url.port))
    throw new RegError(400, "INVALID_SOURCE_URL");
  return url;
}

async function ingestEgov(input: Extract<z.infer<typeof ingestionSchema>, { adapter: "egov" }>,
    now: string, transport: typeof fetch): Promise<Regulation> {
  if (input.scope.jurisdiction !== "全国") throw new RegError(400, "EGOV_NATIONAL_SCOPE_REQUIRED");
  const url = new URL("https://laws.e-gov.go.jp/api/2/law_data/" + input.revision);
  url.search = "response_format=json&json_format=full";
  const bytes = await fetchCapped(url, transport, 3_000_000);
  const raw = bytes.toString("utf8");
  let parsed: z.infer<typeof egovResponse>;
  try {
    parsed = egovResponse.parse(JSON.parse(raw));
  } catch {
    throw new RegError(502, "EGOV_INVALID_RESPONSE");
  }
  const { law_info: law, revision_info: revision } = parsed;
  if (revision.law_revision_id !== input.revision || parsed.law_full_text.tag !== "Law")
    throw new RegError(502, "EGOV_REVISION_MISMATCH");
  const normalized = parseEgovTree(parsed.law_full_text);
  if (!normalized.length || normalized.length > 5000) throw new RegError(422, "SOURCE_LIMIT");
  const qualifiers = [revision.amendment_enforcement_comment, revision.repeal_status && revision.repeal_status !== "None" ?
    "廃止・失効状態の確認が必要です" : "", input.scope.conditions].filter(Boolean).join(" / ");
  return {
    document_id: law.law_id, version_id: revision.law_revision_id, title: revision.law_title, law_number: law.law_num,
    jurisdiction: "全国", document_type: law.law_type, source: "egov", source_url: url.href,
    promulgation_date: revision.amendment_promulgate_date ?? law.promulgation_date, publication_date: null,
    effective_date: revision.amendment_enforcement_date, retrieved_at: now, content_hash: sha(bytes),
    raw_content: bytes.toString("base64"), raw_encoding: "base64", normalized_content: normalized,
    parser_version: "egov-v2-full/1", scope: { ...input.scope, conditions: qualifiers },
  };
}

async function normalizeFile(meta: z.infer<typeof metadataSchema>, bytes: Buffer,
    fileFormat: z.infer<typeof format>, adapter: Regulation["source"], now: string): Promise<Regulation> {
  const doc = await parseDocument({ ...meta, document_version: meta.version_id, format: fileFormat,
    jurisdiction: meta.scope.jurisdiction, service: "" }, bytes);
  return {
    ...meta, source: adapter, jurisdiction: meta.scope.jurisdiction, retrieved_at: now,
    raw_content: bytes.toString("base64"), raw_encoding: "base64", raw_format: fileFormat, content_hash: sha(bytes),
    normalized_content: parseRegulatoryText(doc.segments.map(segment => segment.text)), parser_version: "structural-upload/1",
  };
}

export function mhlwPdfUrl(value: string | null) {
  const url = sourceUrl(value);
  if (!url || url.hostname !== "www.mhlw.go.jp" || !/^\/(?:content|stf|file)\//.test(url.pathname) ||
      !url.pathname.endsWith(".pdf") || url.search || url.hash) throw new RegError(400, "SOURCE_NOT_ALLOWED");
  return url;
}

async function downloadMhlw(input: Extract<z.infer<typeof ingestionSchema>, { adapter: "mhlw" | "fee" }>,
    now: string, transport: typeof fetch) {
  const url = mhlwPdfUrl(input.meta.source_url);
  return normalizeFile(input.meta, await fetchCapped(url, transport, 1_500_000), "pdf", input.adapter, now);
}

export async function ingest(input: z.infer<typeof ingestionSchema>, now: string, transport: typeof fetch = fetch) {
  switch (input.adapter) {
    case "egov": return ingestEgov(input, now, transport);
    case "mhlw":
    case "fee": return downloadMhlw(input, now, transport);
    case "upload": {
      const url = sourceUrl(input.meta.source_url);
      if ((input.source === "mhlw" || input.source === "fee") && url?.hostname !== "www.mhlw.go.jp")
        throw new RegError(400, "SOURCE_NOT_ALLOWED");
      return normalizeFile(input.meta, fileBytes(input.content), input.format, input.source, now);
    }
  }
}

/** Re-extract a citation from the immutable bytes; no transport or model is involved. */
export async function verifyStoredQuote(reg: Regulation, path: string, quote: string) {
  const bytes = Buffer.from(reg.raw_content, reg.raw_encoding);
  if (sha(bytes) !== reg.content_hash) return false;
  let content: Unit[];
  if (reg.source === "egov") {
    const parsed = egovResponse.safeParse(JSON.parse(bytes.toString("utf8")));
    if (!parsed.success || parsed.data.law_info.law_id !== reg.document_id ||
        parsed.data.law_info.law_num !== reg.law_number || parsed.data.revision_info.law_revision_id !== reg.version_id)
      return false;
    content = parseEgovTree(parsed.data.law_full_text);
  } else {
    const fileFormat = reg.raw_format ?? (bytes.subarray(0, 5).toString() === "%PDF-" ? "pdf" :
      bytes.subarray(0, 2).toString() === "PK" ? "docx" : "txt");
    const doc = await parseDocument({
      document_id: reg.document_id, document_version: reg.version_id, title: reg.title,
      format: fileFormat, jurisdiction: reg.jurisdiction, service: "",
    }, bytes);
    content = parseRegulatoryText(doc.segments.map(segment => segment.text));
  }
  return content.some(unit => unit.path === path && unit.text === quote);
}
