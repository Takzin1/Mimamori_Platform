import { DOMParser, XMLSerializer, type Element } from "@xmldom/xmldom";
import { zipSync } from "fflate";
import { fromBuffer, type ZipFile } from "yauzl";
import { getDocumentProxy } from "unpdf";
import { RegError, sha, type DocumentVersion, type Format, type Segment } from "./model";

const WORD = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const XML = "http://www.w3.org/XML/1998/namespace";
const DOCUMENT_XML = "word/document.xml";
export const DOCUMENT_PARSER = "business-doc/2";
const MAX_FILE = 1_500_000;
const MAX_EXPANDED = 12_000_000;
export const articlePattern = /第[〇零一二三四五六七八九十百千万0-9０-９]+条(?:の[〇零一二三四五六七八九十百千万0-9０-９]+)*/g;

export function fileBytes(input: string) {
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(input) ||
      input.length > MAX_FILE * 4 / 3 + 4) throw new RegError(400, "INVALID_FILE");
  const bytes = Buffer.from(input, "base64");
  if (!bytes.length || bytes.length > MAX_FILE) throw new RegError(400, "INVALID_FILE");
  return bytes;
}

export function utf8(bytes: Buffer) {
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new RegError(422, "UTF8_REQUIRED");
  }
}

type Block = {
  text: string;
  offset: number;
  page: number | null;
  location: Segment["location"];
  level?: number;
};

function textBlocks(text: string, markdown: boolean, page: number | null = null, base = 0) {
  const result: Block[] = [];
  for (const line of text.matchAll(/[^\r\n]+/g)) {
    if (!line[0].trim()) continue;
    const heading = markdown ? /^\s{0,3}(#{1,6})\s+/.exec(line[0]) : null;
    const plainHeading = /^(第[一二三四五六七八九十0-9]+章\s|【[^】]+】)/.test(line[0]);
    result.push({
      text: line[0], offset: base + line.index!, page,
      location: heading || plainHeading ? "heading" : /^\s*\|.+\|\s*$/.test(line[0]) ? "table" : "paragraph",
      level: heading?.[1].length ?? (plainHeading ? 1 : undefined),
    });
  }
  return result;
}

async function readZip(bytes: Buffer): Promise<Map<string, Uint8Array>> {
  return new Promise((resolve, reject) => {
    fromBuffer(bytes, { lazyEntries: true, strictFileNames: true }, (error, zip) => {
      if (error || !zip) return reject(new RegError(422, "INVALID_DOCX"));
      const files = new Map<string, Uint8Array>();
      const seen = new Set<string>();
      let expanded = 0;
      const fail = () => {
        zip.close();
        reject(new RegError(422, "INVALID_DOCX"));
      };
      if (zip.entryCount > 300) return fail();
      zip.on("error", fail);
      zip.on("end", () => resolve(files));
      zip.on("entry", entry => {
        const name = entry.fileName;
        expanded += entry.uncompressedSize;
        if (expanded > MAX_EXPANDED || seen.has(name) || /(?:vbaProject|activeX\/|embeddings\/)/i.test(name)) return fail();
        seen.add(name);
        if (name.endsWith("/")) return zip.readEntry();
        (zip as ZipFile).openReadStream(entry, (streamError, readable) => {
          if (streamError || !readable) return fail();
          const chunks: Buffer[] = [];
          readable.on("error", fail);
          readable.on("data", chunk => chunks.push(chunk));
          readable.on("end", () => {
            files.set(name, Buffer.concat(chunks));
            zip.readEntry();
          });
        });
      });
      zip.readEntry();
    });
  });
}

function xml(body: string) {
  if (/<!DOCTYPE|<!ENTITY/i.test(body)) throw new RegError(422, "INVALID_DOCX");
  try {
    return new DOMParser({ onError: () => { throw new Error("Invalid XML"); } })
      .parseFromString(body, "application/xml");
  } catch {
    throw new RegError(422, "INVALID_DOCX");
  }
}

async function openDocx(bytes: Buffer) {
  const files = await readZip(bytes);
  const body = files.get(DOCUMENT_XML);
  if (!files.has("[Content_Types].xml") || !body) throw new RegError(422, "INVALID_DOCX");
  for (const [name, value] of files) {
    if (!name.endsWith(".rels")) continue;
    const relationships = xml(utf8(Buffer.from(value))).getElementsByTagNameNS("*", "Relationship");
    for (let index = 0; index < relationships.length; index++) {
      const relation = relationships.item(index);
      if (relation?.getAttribute("TargetMode")?.toLowerCase() !== "external") continue;
      const hyperlink = relation.getAttribute("Type") ===
        "http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink";
      const target = URL.canParse(relation.getAttribute("Target") ?? "") ?
        new URL(relation.getAttribute("Target")!) : null;
      if (!hyperlink || target?.protocol !== "https:" || target.username || target.password)
        throw new RegError(422, "EXTERNAL_DOCX_RELATIONSHIP");
    }
  }
  const tree = xml(utf8(Buffer.from(body)));
  if (tree.documentElement?.namespaceURI !== WORD || tree.documentElement.localName !== "document")
    throw new RegError(422, "INVALID_DOCX");
  const settings = files.get("word/settings.xml");
  const protectedPackage = [...files.keys()].some(name => /(?:^|\/)_xmlsignatures\//i.test(name))
    || Buffer.from(files.get("[Content_Types].xml")!).toString("utf8").includes("digital-signature")
    || tree.getElementsByTagNameNS(WORD, "fldChar").length > 0
    || (settings ? ["documentProtection", "writeProtection"].some(tag =>
      xml(utf8(Buffer.from(settings))).getElementsByTagNameNS(WORD, tag).length > 0) : false);
  const paragraphs: { nodes: Element[]; block: Block; editable: boolean; boundaries: Set<number> }[] = [];
  let offset = 0;
  const list = tree.getElementsByTagNameNS(WORD, "p");
  for (let index = 0; index < list.length; index++) {
    const element = list.item(index)!;
    let table = false;
    let nested = false;
    let protectedAncestor = false;
    for (let parent = element.parentNode; parent; parent = parent.parentNode) {
      if (parent.nodeType === 1 && (parent as Element).namespaceURI === WORD) {
        const name = (parent as Element).localName;
        if (name === "tc") table = true;
        if (name === "p" || name === "txbxContent") nested = true;
        if (["ins", "del", "moveTo", "moveFrom", "sdt"].includes(name ?? "")) protectedAncestor = true;
      }
    }
    if (nested) continue;
    const style = element.getElementsByTagNameNS(WORD, "pStyle").item(0)?.getAttributeNS(WORD, "val");
    const heading = /^(?:heading|見出し)([1-9])$/i.exec(style ?? "");
    const nodes: Element[] = [];
    let text = "";
    let editable = !protectedAncestor;
    const boundaries = new Set<number>();
    function visit(parent: Element) {
      for (let child = parent.firstChild; child; child = child.nextSibling) {
        if (child.nodeType !== 1) continue;
        const node = child as Element;
        if (node.namespaceURI !== WORD) {
          // Alternate-content branches can duplicate the same logical text.
          if (node.localName === "AlternateContent") editable = false;
          continue;
        }
        switch (node.localName) {
          case "t":
            nodes.push(node);
            text += node.textContent ?? "";
            break;
          case "tab": case "br": case "cr":
            text += node.localName === "tab" ? "\t" : "\n";
            editable = false;
            break;
          case "drawing": case "pict": case "object":
            boundaries.add(text.length);
            break;
          case "commentRangeStart": case "commentRangeEnd": case "commentReference":
          case "bookmarkStart": case "bookmarkEnd":
            boundaries.add(text.length);
            break;
          case "hyperlink":
            boundaries.add(text.length);
            visit(node);
            boundaries.add(text.length);
            break;
          case "del": case "moveFrom": case "instrText": case "fldChar":
            editable = false;
            break;
          case "ins": case "moveTo": case "fldSimple": case "sdt": case "ruby":
            editable = false;
            visit(node);
            break;
          case "pPr": case "rPr": break;
          default: visit(node);
        }
      }
    }
    visit(element);
    if (!text.trim()) continue;
    paragraphs.push({ nodes, editable, boundaries, block: {
      text, offset, page: null, location: heading ? "heading" : table ? "table" : "paragraph",
      level: heading ? Number(heading[1]) : undefined,
    } });
    offset += text.length + 1;
  }
  return { files, tree, paragraphs, protectedPackage };
}

async function pdfBlocks(bytes: Buffer): Promise<Block[]> {
  if (bytes.subarray(0, 5).toString() !== "%PDF-") throw new RegError(422, "INVALID_PDF");
  try {
    const pdf = await getDocumentProxy(new Uint8Array(bytes), { stopAtErrors: true, verbosity: 0 });
    try {
      if (pdf.numPages > 100) throw new RegError(422, "PDF_PAGE_LIMIT");
      const result: Block[] = [];
      let offset = 0;
      for (let page = 1; page <= pdf.numPages; page++) {
        const content = await (await pdf.getPage(page)).getTextContent();
        const text = content.items.map(item => "str" in item ? item.str + (item.hasEOL ? "\n" : "") : "").join("");
        result.push(...textBlocks(text, false, page, offset));
        offset += text.length + 1;
        if (offset > 400_000) throw new RegError(422, "DOCUMENT_LIMIT");
      }
      if (!result.length) throw new RegError(422, "PDF_TEXT_LAYER_REQUIRED");
      return result;
    } finally {
      await pdf.loadingTask.destroy();
    }
  } catch (error) {
    if (error instanceof RegError) throw error;
    throw new RegError(422, "INVALID_PDF");
  }
}

export async function parseDocument(
  meta: Pick<DocumentVersion, "document_id" | "document_version" | "title" | "format" | "jurisdiction" | "service" | "registered_at">,
  bytes: Buffer,
): Promise<DocumentVersion> {
  const blocks = meta.format === "docx" ? (await openDocx(bytes)).paragraphs.map(p => p.block)
    : meta.format === "pdf" ? await pdfBlocks(bytes) : textBlocks(utf8(bytes), meta.format === "md");
  if (!blocks.length || blocks.length > 1500 ||
      blocks.some(block => block.text.length > 8000 || /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(block.text)))
    throw new RegError(422, "DOCUMENT_LIMIT");

  const path: { level: number; title: string }[] = [];
  const segments = blocks.map((block, index) => {
    const level = block.level;
    if (level !== undefined) {
      while (path.length && path[path.length - 1].level >= level) path.pop();
      path.push({ level, title: block.text.replace(/^\s*#+\s*/, "").trim() });
    }
    const hash = sha(block.text);
    return {
      segment_id: "s-" + sha(meta.document_id + ":" + index).slice(0, 24),
      document_id: meta.document_id, document_version: meta.document_version,
      heading_path: path.map(heading => heading.title), paragraph_index: index, page_number: block.page,
      source_offset: block.offset, text: block.text, content_hash: hash, location: block.location,
      cross_references: [...new Set([
        ...Array.from(block.text.matchAll(articlePattern), match => match[0]),
        ...Array.from(block.text.matchAll(/\[\[([A-Za-z0-9][A-Za-z0-9_-]{0,79})\]\]/g), match => match[1]),
      ])],
      embedding_id: "character-bigram-v1:" + hash,
    };
  });
  return { ...meta, parser_version: DOCUMENT_PARSER, content_hash: sha(bytes), raw: bytes.toString("base64"), segments };
}

export function editRange(before: string, after: string) {
  const left = Array.from(before);
  const right = Array.from(after);
  let prefix = 0, suffix = 0;
  while (prefix < left.length && left[prefix] === right[prefix]) prefix++;
  while (suffix < left.length - prefix && suffix < right.length - prefix &&
    left[left.length - suffix - 1] === right[right.length - suffix - 1]) suffix++;
  return { start: left.slice(0, prefix).join("").length, end: left.slice(0, left.length - suffix).join("").length,
    text: right.slice(prefix, right.length - suffix).join("") };
}

export async function rewriteBytes(
  doc: DocumentVersion, segment: Segment, replacement: string, range?: import("./span").EditRange,
): Promise<Buffer> {
  const bytes = Buffer.from(doc.raw, "base64");
  if (sha(bytes) !== doc.content_hash || sha(segment.text) !== segment.content_hash)
    throw new RegError(409, "HASH_MISMATCH");
  if (range && (!Number.isInteger(range.start) || !Number.isInteger(range.end) || range.start < 0 ||
    range.end < range.start || range.end > segment.text.length ||
    segment.text.slice(0, range.start) + range.text + segment.text.slice(range.end) !== replacement))
    throw new RegError(422, "SPAN_RANGE_MISMATCH");
  if (doc.format === "pdf") throw new RegError(409, "PDF_ANNOTATION_ONLY");
  if (doc.format === "txt" || doc.format === "md") {
    const raw = utf8(bytes);
    const end = segment.source_offset + segment.text.length;
    if (raw.slice(segment.source_offset, end) !== segment.text) throw new RegError(409, "HASH_MISMATCH");
    if (!range) return Buffer.from(raw.slice(0, segment.source_offset) + replacement + raw.slice(end));
    return Buffer.from(raw.slice(0, segment.source_offset + range.start) + range.text + raw.slice(segment.source_offset + range.end));
  }

  const { files, tree, paragraphs, protectedPackage } = await openDocx(bytes);
  const paragraph = paragraphs[segment.paragraph_index];
  if (protectedPackage || !paragraph?.editable || paragraph.block.text !== segment.text)
    throw new RegError(422, "COMPLEX_DOCX_PATCH");
  const { start, end, text } = range ?? editRange(segment.text, replacement);
  if ([...paragraph.boundaries].some(boundary => start === end ? boundary === start : start < boundary && boundary < end))
    throw new RegError(422, "COMPLEX_DOCX_PATCH");

  let offset = 0;
  const slices = paragraph.nodes.flatMap((node, index) => {
    const current = node.textContent ?? "";
    const from = Math.max(0, start - offset);
    const to = Math.min(current.length, end - offset);
    const inside = start < end ? from < to : start >= offset && start <= offset + current.length;
    offset += current.length;
    return inside && current ? [{ node, index, current, from, to }] : [];
  });
  if (!slices.length) throw new RegError(422, "COMPLEX_DOCX_PATCH");
  if (start === end) slices.splice(1);
  const characters = Array.from(text);
  const serializer = new XMLSerializer();
  const originalTree = serializer.serializeToString(tree);
  const originals = slices.map(({ node, index, current, from, to }, ix) => {
    const space = node.getAttributeNS(XML, "space");
    const amount = Array.from(current.slice(from, to)).length;
    const next = current.slice(0, from) + characters.splice(0, ix === slices.length - 1 ? characters.length : amount).join("") +
      current.slice(to);
    node.textContent = next;
    if (/^\s|\s$/.test(next)) node.setAttributeNS(XML, "xml:space", "preserve");
    return { index, current, space, next };
  });
  files.set(DOCUMENT_XML, Buffer.from(serializer.serializeToString(tree)));
  const output = Buffer.from(zipSync(Object.fromEntries(files), { level: 6 }));

  // Reopen the generated package. Apart from edited text and necessary xml:space attributes,
  // the document tree and the uncompressed bytes in every other ZIP member must match.
  const verified = await openDocx(output);
  const revised = verified.paragraphs[segment.paragraph_index];
  if (!revised || revised.block.text !== replacement || verified.files.size !== files.size ||
    [...files].some(([name, payload]) => name !== DOCUMENT_XML &&
      (!verified.files.has(name) || !Buffer.from(payload).equals(Buffer.from(verified.files.get(name)!)))))
    throw new RegError(422, "PRESERVATION_CHECK_FAILED");
  // Empty runs may persist in the document; nodes retain their identity and ordinal.
  for (const { index, current, space, next } of originals) {
    const node = revised.nodes[index];
    if (!node || node.textContent !== next) throw new RegError(422, "PRESERVATION_CHECK_FAILED");
    node.textContent = current;
    if (space === null) node.removeAttributeNS(XML, "space");
    else node.setAttributeNS(XML, "xml:space", space);
  }
  if (serializer.serializeToString(verified.tree) !== originalTree)
    throw new RegError(422, "PRESERVATION_CHECK_FAILED");
  return output;
}

export const extension: Record<Format, string> = { txt: "txt", md: "md", pdf: "pdf", docx: "docx" };
