import fs from "node:fs/promises";
import { statSync } from "node:fs";
import path from "node:path";
import { parseDocument } from "htmlparser2";
import type { NormalizedBlock, OpenFields } from "@tracecraft/core";
import type { AdapterDecodeResult, HarnessAdapter } from "./index.js";

const formats = {
  ".md": "markdown", ".markdown": "markdown", ".txt": "text", ".docx": "docx", ".pdf": "pdf",
} as const;

export function documentAdapterName(file: string) {
  return formats[path.extname(file).toLowerCase() as keyof typeof formats];
}

export function documentBlock(id: string, position: number, content: string, fields?: OpenFields): NormalizedBlock {
  // Keep legacy block/outline fields for existing readers. Document semantics live in fields.
  return { block_id: id, turn_idx: position, kind: "message", role: "user", content, ...(fields ? { fields } : {}) };
}

export const plainText: HarnessAdapter = {
  harness: "text",
  detect: (file) => documentAdapterName(file) === "text" && statSync(file).isFile(),
  async decode(file) {
    const bytes = await fs.readFile(file);
    const encoding = bytes[0] === 255 && bytes[1] === 254 ? "utf-16le"
      : bytes[0] === 254 && bytes[1] === 255 ? "utf-16be" : "utf-8";
    const text = new TextDecoder(encoding).decode(bytes);
    const blocks: NormalizedBlock[] = [];
    let start = 0;
    let line = 1;
    while (start < text.length) {
      let end = Math.min(text.length, start + 800);
      if (end < text.length) {
        const window = text.slice(start + 300, end);
        const breaks = [...window.matchAll(/\r?\n[ \t]*\r?\n|\r\r/g)];
        const paragraphBreak = breaks.at(-1);
        const whitespace = window.search(/\s\S*$/);
        if (paragraphBreak) end = start + 300 + paragraphBreak.index + paragraphBreak[0].length;
        else if (whitespace >= 0) end = start + 300 + whitespace + 1;
        else if (/[\uD800-\uDBFF]/.test(text[end - 1])) end++;
      }
      const content = text.slice(start, end);
      const lines = content.match(/\r\n|\r|\n/g)?.length ?? 0;
      blocks.push({
        ...documentBlock("offset-" + start, blocks.length + 1, content),
        raw_ref: { path: file, line, end_line: line + lines },
      });
      start = end;
      line += lines;
    }
    return {
      title: path.parse(file).name, harness: "text", content_kind: "document",
      source_identity_kind: "content", blocks,
    };
  },
};

type HtmlNode = ReturnType<typeof parseDocument>["children"][number];

function isTag(node: HtmlNode): node is Extract<HtmlNode, { name: string; children: HtmlNode[] }> {
  return node.type === "tag";
}

function textOf(node: HtmlNode): string {
  if (node.type === "text") return node.data;
  if (isTag(node) && node.name === "br") return "\n";
  return "children" in node ? node.children.map(textOf).join("") : "";
}

function listMarkdown(list: HtmlNode, depth = 0): string {
  if (!isTag(list)) return "";
  return list.children.filter(isTag).filter((node) => node.name === "li").map((item, index) => {
    const nested = item.children.filter(isTag).filter((node) => node.name === "ol" || node.name === "ul");
    const content = item.children.filter((node) => !nested.some((list) => list === node))
      .map(textOf).join("").trim().replace(/\s+/g, " ");
    const prefix = list.name === "ol" ? (Number(list.attribs.start || 1) + index) + ". " : "- ";
    return ["    ".repeat(depth) + prefix + content, ...nested.map((node) => listMarkdown(node, depth + 1))].join("\n");
  }).join("\n");
}

function tableMarkdown(table: HtmlNode): string {
  if (!isTag(table)) return "";
  const rows = table.children.filter(isTag).flatMap((child) =>
    child.name === "tr" ? [child] : ["thead", "tbody", "tfoot"].includes(child.name)
      ? child.children.filter(isTag).filter((row) => row.name === "tr") : []);
  const cells = rows.map((row) => row.children.filter(isTag)
    .filter((cell) => cell.name === "th" || cell.name === "td")
    .flatMap((cell) => [
      cell.children.map(textOf).filter(Boolean).join(" ").replace(/\s+/g, " ").trim()
        .replace(/\\/g, "\\\\").replace(/\|/g, "\\|"),
      ...Array.from({ length: Math.min(256, Math.max(1, Number(cell.attribs.colspan) || 1)) - 1 }, () => ""),
    ]));
  const width = Math.max(0, ...cells.map((row) => row.length));
  if (!width) return "";
  const line = (row: string[]) => "| " + Array.from({ length: width }, (_, i) => row[i] ?? "").join(" | ") + " |";
  const hasHeader = rows[0].children.filter(isTag).some((cell) => cell.name === "th");
  return [
    line(hasHeader ? cells[0] : []),
    line(Array.from({ length: width }, () => "---")),
    ...cells.slice(hasHeader ? 1 : 0).map(line),
  ].join("\n");
}

export const docx: HarnessAdapter = {
  harness: "docx",
  archive_original: true,
  detect: (file) => documentAdapterName(file) === "docx" && statSync(file).isFile(),
  async decode(file, bytes): Promise<AdapterDecodeResult> {
    const mammoth = await import("mammoth");
    const { value, messages } = await mammoth.convertToHtml({ buffer: bytes ?? await fs.readFile(file) }, {
      convertImage: mammoth.images.imgElement(async () => ({ alt: "", src: "" })),
    });
    const blocks: NormalizedBlock[] = [];
    let paragraph = 0;
    let table = 0;
    let list = 0;
    let headingTitle: string | undefined;
    for (const node of parseDocument(value).children.filter(isTag)) {
      const text = textOf(node).trim();
      const heading = /^h([1-6])$/.exec(node.name);
      let fields: OpenFields;
      let id: string;
      let content: string;
      if (node.name === "table") {
        fields = { structure: "table", table_index: ++table };
        id = "table-" + table;
        content = tableMarkdown(node);
      } else if (node.name === "ol" || node.name === "ul") {
        fields = { structure: "list", list_index: ++list };
        id = "list-" + list;
        content = listMarkdown(node);
      } else {
        fields = { structure: heading ? "heading" : "paragraph", paragraph_index: ++paragraph };
        id = "paragraph-" + paragraph;
        if (heading && text && heading[1] === "1") headingTitle ??= text;
        content = heading ? "#".repeat(Number(heading[1])) + " " + text : text;
      }
      if (content.trim()) blocks.push(documentBlock(id, blocks.length + 1, content, fields));
    }
    return {
      title: headingTitle ?? path.parse(file).name, harness: "docx", content_kind: "document",
      source_identity_kind: "content", blocks,
      fields: { conversion_warnings: Array.from(new Set(messages.map((message) => message.message))) },
    };
  },
};
