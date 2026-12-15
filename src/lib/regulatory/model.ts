import { createHash } from "node:crypto";
import { z } from "zod";

export const sha = (value: string | Uint8Array) => createHash("sha256").update(value).digest("hex");

export class RegError extends Error {
  constructor(public status: number, public code: string) {
    super(code);
  }
}

export const id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/);
export const isoDate = z.iso.date();
export const format = z.enum(["txt", "md", "docx", "pdf"]);
export const source = z.enum(["upload", "egov", "mhlw", "fee", "municipal", "synthetic"]);
export const scopeSchema = z.object({
  jurisdiction: z.string().trim().min(1).max(80),
  services: z.array(z.string().trim().min(1).max(80)).max(20),
  conditions: z.string().trim().max(1500).default(""),
}).strict();

export type Scope = z.infer<typeof scopeSchema>;
export type Format = z.infer<typeof format>;
export type Source = z.infer<typeof source>;

export interface Unit {
  path: string;
  label: string;
  kind: string;
  text: string;
  timing: "main" | "supplement" | "commencement" | "transition";
}

export interface Regulation {
  document_id: string;
  title: string;
  law_number: string | null;
  source: Source;
  source_url: string | null;
  jurisdiction: string;
  document_type: string;
  promulgation_date: string | null;
  publication_date: string | null;
  effective_date: string | null;
  retrieved_at: string;
  registered_at?: string;
  temporal?: import("./temporal").TemporalWindow;
  version_id: string;
  content_hash: string;
  raw_content: string;
  raw_encoding: "utf8" | "base64";
  raw_format?: Format;
  normalized_content: Unit[];
  parser_version: string;
  scope: Scope;
}

export interface Segment {
  segment_id: string;
  document_id: string;
  document_version: string;
  heading_path: string[];
  paragraph_index: number;
  page_number: number | null;
  source_offset: number;
  text: string;
  content_hash: string;
  cross_references: string[];
  embedding_id: string;
  location: "paragraph" | "heading" | "table";
}

export interface DocumentVersion {
  document_id: string;
  document_version: string;
  title: string;
  format: Format;
  jurisdiction: string;
  service: string;
  content_hash: string;
  raw: string;
  registered_at?: string;
  parser_version?: string;
  segments: Segment[];
}

export const diffKinds = ["ADDITION", "DELETION", "REPLACEMENT", "RELOCATION", "RENUMBERING",
  "DEFINITION_CHANGE", "NUMERIC_CHANGE", "DEADLINE_CHANGE", "OBLIGATION_CHANGE",
  "EXCEPTION_CHANGE", "REFERENCE_CHANGE", "FORMAT_ONLY", "UNKNOWN"] as const;
export type DiffKind = typeof diffKinds[number];
export interface Change {
  id: string;
  before: Unit | null;
  after: Unit | null;
  kinds: DiffKind[];
  substantive: boolean;
}

export type ImpactKind = "DIRECT_IMPACT" | "INDIRECT_IMPACT" | "POSSIBLE_IMPACT" | "NO_IMPACT" | "HUMAN_REVIEW_REQUIRED";
export interface Impact {
  changeId: string;
  documentId: string;
  version: string;
  segmentId: string;
  kind: ImpactKind;
  applicability: "MATCH" | "OUT_OF_SCOPE" | "FUTURE" | "UNKNOWN";
  evidence: string[];
  scores: { bm25: number; vector: number; rrf: number };
}

export interface Citation {
  document_id: string;
  version_id: string;
  source_url: string | null;
  content_hash: string;
  path: string;
  quote: string;
}

export const patchSchema = z.object({
  proposal_id: id,
  document_id: id,
  document_version: id,
  segment_id: id,
  original_text: z.string().min(1).max(8000),
  proposed_text: z.string().min(1).max(8000),
  change_reason: z.string().min(1).max(1500),
  source_citations: z.array(z.object({
    document_id: id, version_id: id, source_url: z.url().nullable(),
    content_hash: z.string().regex(/^[a-f0-9]{64}$/),
    path: z.string().min(1),
    quote: z.string().min(1),
  }).strict()).length(2),
  applicability_conditions: scopeSchema,
  risk_flags: z.array(z.string().min(1)).max(12),
  expected_before_hash: z.string().regex(/^[a-f0-9]{64}$/),
  requires_human_review: z.literal(true),
}).strict();
export type Patch = z.infer<typeof patchSchema>;

export type Status = "DETECTED" | "ANALYZED" | "PROPOSED" | "REVIEW_REQUIRED" |
  "APPROVED" | "REJECTED" | "APPLIED" | "VERIFIED" | "CONFLICT" | "ROLLED_BACK";
export interface Proposal {
  patch: Patch;
  span?: import("./span").SpanPatch;
  status: Status;
  runId: string;
  changeId: string;
  approvedHash?: string;
  appliedVersion?: string;
  createdBy?: string;
  editedBy?: string;
  verification?: import("./verification").Verification;
}
export interface Run {
  id: string;
  beforeVersion: string;
  afterVersion: string;
  changes: Change[];
  impacts: Impact[];
  asOf: string;
  knownAt?: string;
  dependencies?: import("./dependencies").Dependency[];
  indexStats?: import("./analysis").IndexStats;
  recovery?: import("./recovery").Recovery;
  obligationEvidence?: import("./retrieval").RetrievalEvidence;
  corpus: { documentId: string; version: string }[];
  cycles: string[];
}

export interface Workspace {
  regulations: Regulation[];
  documents: DocumentVersion[];
  runs: Run[];
  proposals: Proposal[];
  dependencies?: import("./dependencies").Dependency[];
  analysisJobs?: import("./jobs").AnalysisJob[];
  jobAttempts?: import("./jobs").JobAttempt[];
  watches?: import("./monitor").Watch[];
  observations?: import("./monitor").Observation[];
  temporalRecords?: import("./temporal").TimingRecord[];
}
export const emptyWorkspace = (): Workspace => ({ regulations: [], documents: [], runs: [], proposals: [] });
export const latest = ({ documents }: Workspace) => [...new Map(documents.map(doc => [doc.document_id, doc])).values()];

export function canonical(value: unknown): string {
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  if (value && typeof value === "object") {
    return "{" + Object.entries(value).filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => a < b ? -1 : a === b ? 0 : 1)
      .map(([key, item]) => JSON.stringify(key) + ":" + canonical(item)).join(",") + "}";
  }
  return JSON.stringify(value);
}

export const jstToday = () => new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Tokyo" }).format(new Date());
