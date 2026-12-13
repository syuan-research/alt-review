import { createHash } from "node:crypto";
import { SaxesParser, type SaxesTagNS } from "saxes";
import { StoreError } from "./errors.js";
import type { CodeNode } from "./types.js";
import type { WorkspaceStore } from "./store.js";

export const CODEBOOK_NAMESPACE = "urn:QDA-XML:codebook:1.0";
export const XML_HEADER = '<?xml version="1.0" encoding="UTF-8"?>\n';
const UUID_NAMESPACE = Buffer.from("7ee747652f164c099dbb00e0e31557c8", "hex");
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function refiGuid(kind: string, id: string): string {
  const bytes = createHash("sha1").update(UUID_NAMESPACE).update(kind + ":" + id).digest().subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-");
}

function normalizedGuid(guid: string) {
  const value = guid.trim().replace(/^\{([^{}]+)\}$/, "$1");
  return UUID.test(value) ? value.toLowerCase() : undefined;
}

export function codeGuid(code: CodeNode): string {
  return normalizedGuid(code.refi_guid ?? "") ?? refiGuid("code", code.code_id);
}

export function codesByGuid(codes: readonly CodeNode[]) {
  const result = new Map<string, CodeNode>();
  for (const code of codes) {
    const guid = codeGuid(code);
    const previous = result.get(guid);
    if (previous) {
      throw new StoreError("CONFLICT", "Duplicate REFI GUID " + guid + " for " + previous.code_id + " and " + code.code_id);
    }
    result.set(guid, code);
  }
  return result;
}

function colorHex(color?: string): string | undefined {
  if (!color) return undefined;
  const hex = color.trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(hex)) return hex;
  if (/^#[0-9a-f]{3}$/.test(hex)) return "#" + [...hex.slice(1)].map((digit) => digit.repeat(2)).join("");
  return undefined;
}

const escapes: Record<string, string> = {
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;",
  "\t": "&#9;", "\n": "&#10;", "\r": "&#13;",
};

export function xmlText(value: string): string {
  return value.replace(/[^\u0009\u000a\u000d\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, "\uFFFD")
    .replace(/[&<>"'\t\n\r]/g, (char) => escapes[char]);
}

export function element(tag: string, attrs: Record<string, string | number | undefined>, children = ""): string {
  const attributes = Object.entries(attrs).filter(([, value]) => value !== undefined)
    .map(([name, value]) => ' ' + name + '="' + xmlText(String(value)) + '"').join("");
  return children ? "<" + tag + attributes + ">" + children + "</" + tag + ">" : "<" + tag + attributes + "/>";
}

export function description(text: string | undefined): string {
  return text ? element("Description", {}, xmlText(text)) : "";
}

export function refiCodes(codes: readonly CodeNode[], notes: ReadonlyMap<string, string> = new Map()): string {
  const ids = new Set(codes.map((code) => code.code_id));
  const children = new Map<string | null, CodeNode[]>();
  for (const code of codes) {
    const parent = code.parent_id && ids.has(code.parent_id) ? code.parent_id : null;
    const siblings = children.get(parent) ?? [];
    siblings.push(code);
    children.set(parent, siblings);
  }
  const write = (parent: string | null): string => (children.get(parent) ?? []).map((code) => element("Code", {
    guid: codeGuid(code), name: code.name, isCodable: String(code.is_codable !== false), color: colorHex(code.color),
  }, description(code.definition) + (notes.get(code.code_id) ?? "") + write(code.code_id))).join("");
  return element("Codes", {}, write(null));
}

export function exportQdc(store: WorkspaceStore, project: string): string {
  store.getProject(project);
  const all = store.getCodebook(project).codes;
  codesByGuid(all);
  const codes = all.filter((code) => !code.merged_into);
  if (!codes.length) throw new StoreError("INVALID_INPUT", "REFI-QDA requires at least one active Code in a codebook.");
  return XML_HEADER + element("CodeBook", { xmlns: CODEBOOK_NAMESPACE, origin: "Tracecraft" }, refiCodes(codes)) + "\n";
}

export interface RefiCode {
  guid: string;
  parent_guid: string | null;
  name: string;
  is_codable: boolean;
  color?: string;
  definition?: string;
}

export function readQdc(xml: string) {
  let omitted_sets_count = 0;
  const parser = new SaxesParser({ xmlns: true });
  const stack: Array<{ tag: SaxesTagNS; code?: RefiCode; descriptionFor?: RefiCode }> = [];
  const seen = new Set<string>();
  const codes: RefiCode[] = [];
  const invalid = (message: string): never => { throw new StoreError("INVALID_INPUT", "Invalid QDC: " + message); };
  parser.on("doctype", () => invalid("DOCTYPE is not supported."));
  parser.on("error", (error) => invalid(error.message));
  parser.on("opentag", (tag) => {
    const parent = stack.at(-1);
    if (!parent && (tag.local !== "CodeBook" || tag.uri !== CODEBOOK_NAMESPACE)) {
      invalid("expected a REFI-QDA 1.0 CodeBook.");
    }
    const frame: (typeof stack)[number] = { tag };
    stack.push(frame);
    if (tag.uri !== CODEBOOK_NAMESPACE) return;
    if (tag.local === "Set" && parent?.tag.local === "Sets") omitted_sets_count++;
    if (tag.local === "Description" && parent?.code) {
      frame.descriptionFor = parent.code;
      parent.code.definition = "";
    }
    if (tag.local !== "Code") return;
    const rootCodes = stack.length === 3 && parent?.tag.local === "Codes" && parent.tag.uri === CODEBOOK_NAMESPACE;
    if (!rootCodes && !parent?.code) invalid("unexpected Code element.");
    const attr = (key: string) => tag.attributes[key]?.value;
    const guid = normalizedGuid(attr("guid") ?? "") ?? invalid("Code GUID is invalid.");
    if (seen.has(guid)) invalid("duplicate Code GUID " + guid + ".");
    seen.add(guid);
    const name = attr("name")?.trim() || invalid("Code name is empty.");
    const flag = attr("isCodable")?.trim() ?? "true";
    if (!["true", "false", "1", "0"].includes(flag)) invalid("isCodable must be a boolean.");
    const color = attr("color");
    if (color !== undefined && !colorHex(color)) invalid("invalid Code color.");
    frame.code = { guid, parent_guid: parent?.code?.guid ?? null, name,
      is_codable: flag === "true" || flag === "1", color: colorHex(color) };
    codes.push(frame.code);
  });
  const appendText = (text: string) => {
    const code = stack.at(-1)?.descriptionFor;
    if (code) code.definition += text;
  };
  parser.on("text", appendText);
  parser.on("cdata", appendText);
  parser.on("closetag", () => { stack.pop(); });
  parser.write(xml).close();
  if (!codes.length) invalid("no Codes.");
  return { codes, omitted_sets_count };
}

export const qdcFields = ["name", "parent_id", "is_codable", "definition", "color"] as const;
type QdcField = (typeof qdcFields)[number];
export interface ImportQdcOptions {
  dry_run?: boolean;
  overwrite_fields?: readonly QdcField[];
}

export interface QdcImportReport {
  added: number;
  updated: number;
  skipped: number;
  omitted_sets_count: number;
  conflicts: Array<{
    guid: string;
    code_id: string;
    field: QdcField;
    local: string | boolean | null;
    incoming: string | boolean | null;
  }>;
}

export function mergeRefiCodes(
  codes: CodeNode[], imported: ReturnType<typeof readQdc>, makeId: () => string, defaultColor: string, now: string,
  options: ImportQdcOptions,
): QdcImportReport {
  const byGuid = codesByGuid(codes);
  const byId = new Map(codes.map((code) => [code.code_id, code]));
  const overwrite = new Set(options.overwrite_fields);
  const result: QdcImportReport = {
    added: 0, updated: 0, skipped: 0, conflicts: [], omitted_sets_count: imported.omitted_sets_count,
  };
  for (const incoming of imported.codes) {
    const existing = byGuid.get(incoming.guid);
    if (existing?.merged_into) {
      result.skipped++;
      continue;
    }
    let parent = incoming.parent_guid ? byGuid.get(incoming.parent_guid) : undefined;
    const visited = new Set<string>();
    while (parent?.merged_into && !visited.has(parent.code_id)) {
      visited.add(parent.code_id);
      parent = byId.get(parent.merged_into);
    }
    const parent_id = parent && !parent.merged_into ? parent.code_id : null;
    if (!existing) {
      const node: CodeNode = {
        code_id: makeId(), refi_guid: incoming.guid, is_codable: incoming.is_codable,
        name: incoming.name, parent_id, color: incoming.color ?? parent?.color ?? defaultColor,
        definition: incoming.definition ?? "", templates: [], created_at: now, updated_at: now,
      };
      codes.push(node);
      byGuid.set(incoming.guid, node);
      byId.set(node.code_id, node);
      result.added++;
      continue;
    }
    let changed = false;
    for (const field of qdcFields) {
      const value = field === "parent_id" ? parent_id : incoming[field];
      // Older local Codes implicitly support direct coding.
      const local = field === "is_codable" ? existing.is_codable ?? true : existing[field];
      if (value === undefined || value === local ||
          (field === "color" && colorHex(existing.color) === value)) continue;
      if (local != null && (typeof local !== "string" || local.trim() !== "")) {
        result.conflicts.push({ guid: incoming.guid, code_id: existing.code_id, field, local, incoming: value });
        if (!overwrite.has(field)) continue;
      }
      Object.assign(existing, { [field]: value });
      changed = true;
    }
    if (changed) {
      existing.updated_at = now;
      result.updated++;
    } else {
      result.skipped++;
    }
  }
  // A partial hierarchy update can introduce a cycle even when both input trees were valid.
  for (const code of codes) {
    const seen = new Set<string>();
    for (let id = code.parent_id; id; id = byId.get(id)?.parent_id ?? null) {
      if (seen.has(id)) throw new StoreError("CONFLICT", "QDC would create a parent cycle at Code " + id);
      seen.add(id);
    }
  }
  return result;
}
