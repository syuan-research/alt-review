import fs from "node:fs";
import path from "node:path";
import type { OpenFields } from "@alt-review/core";
import YAML from "yaml";
import type { AdapterDecodeResult, HarnessAdapter } from "./index.js";
import { Blocks, record, str } from "./shared.js";

const MIN_CHUNK_CHARS = 160;
const MAX_CHUNK_CHARS = 800;

interface LineUnit {
  startLine: number; // 0-based index into lines[]
  endLine: number; // exclusive
  chars: number; // trimmed non-whitespace/content length estimate
  isHeading: boolean;
}

function visibleLength(lines: readonly string[], from: number, to: number): number {
  let len = 0;
  for (let i = from; i < to; i++) {
    len += lines[i].trim().length;
  }
  return len;
}

/**
 * Split a Markdown section [secStart, secEnd) into natural structural units
 * (headings, fenced code blocks, individual list items, blank-line paragraphs),
 * preserving exact byte-for-byte line ranges so joining all blocks reproduces the file verbatim.
 */
function buildSectionUnits(lines: readonly string[], secStart: number, secEnd: number): LineUnit[] {
  const units: LineUnit[] = [];
  let i = secStart;
  while (i < secEnd) {
    const start = i;
    const raw = lines[i].replace(/^\uFEFF/, "").trimEnd();

    // Leading blank lines attach to the following unit (or trailing unit if at section end)
    if (!raw.trim()) {
      while (i < secEnd && !lines[i].trim()) i++;
      if (i >= secEnd) {
        if (units.length > 0) {
          units[units.length - 1].endLine = i;
        } else {
          units.push({ startLine: start, endLine: i, chars: 0, isHeading: false });
        }
        break;
      }
    }

    const line = lines[i].replace(/^\uFEFF/, "").trimEnd();
    const fence = /^ {0,3}(~{3,}|`{3,})(.*)$/.exec(line);
    if (fence) {
      i++;
      while (i < secEnd) {
        const close = /^ {0,3}(~{3,}|`{3,})(.*)$/.exec(lines[i].trimEnd());
        i++;
        if (close && close[1][0] === fence[1][0] && close[1].length >= fence[1].length && !close[2].trim()) {
          break;
        }
      }
      units.push({ startLine: start, endLine: i, chars: visibleLength(lines, start, i), isHeading: false });
      continue;
    }

    if (/^ {0,3}#{1,4}[ \t]+/.test(line)) {
      i++;
      units.push({ startLine: start, endLine: i, chars: visibleLength(lines, start, i), isHeading: true });
      continue;
    }

    // Individual list item (plus indented continuation lines) so huge lists can split cleanly between items
    if (/^[ \t]*(?:[-*+]|\d+\.)[ \t]+/.test(line)) {
      i++;
      while (i < secEnd) {
        const nextRaw = lines[i].trimEnd();
        if (!nextRaw.trim()) break;
        if (/^[ \t]*(?:[-*+]|\d+\.)[ \t]+/.test(nextRaw)) break;
        if (/^ {0,3}(#{1,4}[ \t]+|~{3,}|`{3,})/.test(nextRaw)) break;
        i++;
      }
      units.push({ startLine: start, endLine: i, chars: visibleLength(lines, start, i), isHeading: false });
      continue;
    }

    // Ordinary paragraph / blockquote until blank line or structural break
    i++;
    while (i < secEnd) {
      const nextRaw = lines[i].trimEnd();
      if (!nextRaw.trim()) break;
      if (/^ {0,3}(#{1,4}[ \t]+|~{3,}|`{3,})/.test(nextRaw)) break;
      if (/^[ \t]*(?:[-*+]|\d+\.)[ \t]+/.test(nextRaw)) break;
      i++;
    }
    units.push({ startLine: start, endLine: i, chars: visibleLength(lines, start, i), isHeading: false });
  }
  return units;
}

/**
 * Group section units into comfortable reading chunks bounded roughly by [MIN_CHUNK_CHARS, MAX_CHUNK_CHARS]:
 * - Sections <= MAX_CHUNK_CHARS stay intact (zero needless fragmentation).
 * - Short consecutive units (< MIN_CHUNK_CHARS) merge together rather than becoming tiny 1-line blocks.
 * - Long lists or multi-paragraph sections split cleanly between list items / paragraphs near MAX_CHUNK_CHARS.
 */
function chunkSection(lines: readonly string[], secStart: number, secEnd: number): Array<[number, number]> {
  const totalChars = visibleLength(lines, secStart, secEnd);
  if (totalChars <= MAX_CHUNK_CHARS) {
    return [[secStart, secEnd]];
  }
  const units = buildSectionUnits(lines, secStart, secEnd);
  if (units.length <= 1) {
    return [[secStart, secEnd]];
  }

  const ranges: Array<{ start: number; end: number; chars: number }> = [];
  let curStart = units[0].startLine;
  let curEnd = units[0].endLine;
  let curChars = units[0].chars;
  let curOnlyHeading = units[0].isHeading;

  for (let idx = 1; idx < units.length; idx++) {
    const u = units[idx];
    // Always keep a heading attached to the first body unit right after it
    if (curOnlyHeading) {
      curEnd = u.endLine;
      curChars += u.chars;
      curOnlyHeading = false;
      continue;
    }
    // Start a fresh chunk at a sub-heading if the current chunk already has enough substance
    if (u.isHeading && curChars >= MIN_CHUNK_CHARS) {
      ranges.push({ start: curStart, end: curEnd, chars: curChars });
      curStart = u.startLine;
      curEnd = u.endLine;
      curChars = u.chars;
      curOnlyHeading = true;
      continue;
    }
    // Split when adding the next unit would exceed MAX_CHUNK_CHARS and current chunk already meets MIN_CHUNK_CHARS
    if (curChars >= MIN_CHUNK_CHARS && curChars + u.chars > MAX_CHUNK_CHARS) {
      ranges.push({ start: curStart, end: curEnd, chars: curChars });
      curStart = u.startLine;
      curEnd = u.endLine;
      curChars = u.chars;
      curOnlyHeading = u.isHeading;
      continue;
    }
    curEnd = u.endLine;
    curChars += u.chars;
  }
  ranges.push({ start: curStart, end: curEnd, chars: curChars });

  // Merge a tiny trailing chunk (< MIN_CHUNK_CHARS) back into the previous chunk if it stays reasonable
  if (ranges.length >= 2) {
    const last = ranges[ranges.length - 1];
    const prev = ranges[ranges.length - 2];
    if (last.chars < MIN_CHUNK_CHARS && prev.chars + last.chars <= MAX_CHUNK_CHARS + MIN_CHUNK_CHARS) {
      prev.end = last.end;
      prev.chars += last.chars;
      ranges.pop();
    }
  }

  return ranges.map((r) => [r.start, r.end]);
}

export function decodeMarkdownText(
  rawText: string,
  fallbackTitle: string,
  rawPath?: string,
): AdapterDecodeResult {
  const lines = rawText.match(/[^\r\n]*(?:\r\n|\n|\r|$)/g) ?? [];
  if (lines.at(-1) === "") lines.pop();
  const blocks = new Blocks();
  let fields: OpenFields = {};
  let start = 0;
  if (lines[0]?.replace(/^\uFEFF/, "").trimEnd() === "---") {
    const end = lines.findIndex((line, index) => index > 0 && /^(---|\.\.\.)[ \t]*$/.test(line.trimEnd()));
    if (end > 0) {
      const document = YAML.parseDocument(lines.slice(1, end).join(""));
      if (document.errors.length === 0) {
        const data: unknown = document.toJS();
        fields = data && typeof data === "object" && !Array.isArray(data) ? record(data) : { frontmatter: data };
        blocks.add({
          block_id: "frontmatter", kind: "meta", role: "system", meta_kind: "frontmatter",
          content: lines.slice(0, end + 1).join(""),
          ...(rawPath ? { raw_ref: { path: rawPath, line: 1, end_line: end + 1 } } : {}),
        });
        start = end + 1;
      }
    }
  }

  let title: string | undefined;
  let fence: string | undefined;
  const flushSection = (end: number) => {
    if (end <= start) return;
    for (const [chunkStart, chunkEnd] of chunkSection(lines, start, end)) {
      if (chunkEnd <= chunkStart) continue;
      blocks.add({
        block_id: `line-${chunkStart + 1}`, kind: "message", role: "user",
        content: lines.slice(chunkStart, chunkEnd).join(""),
        ...(rawPath ? { raw_ref: { path: rawPath, line: chunkStart + 1, end_line: chunkEnd } } : {}),
      });
    }
    start = end;
  };
  for (let i = start; i < lines.length; i++) {
    const line = lines[i].replace(/^\uFEFF/, "").trimEnd();
    const marker = /^ {0,3}(~{3,}|`{3,})(.*)$/.exec(line);
    if (fence) {
      if (marker && marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim()) fence = undefined;
      continue;
    }
    if (marker) {
      fence = marker[1];
      continue;
    }
    const heading = /^ {0,3}(#{1,2})[ \t]+(.+)$/.exec(line);
    if (heading) {
      if (heading[1] === "#") title ??= str(heading[2].replace(/[ \t]+#+$/, "").trim());
      if (lines.slice(start, i).some((prefix) => prefix.trim())) flushSection(i);
    }
  }
  flushSection(lines.length);
  return {
    harness: "markdown",
    content_kind: "document",
    title: title ?? fallbackTitle,
    source_identity_kind: "content",
    fields,
    blocks: blocks.items,
  };
}

export const markdown: HarnessAdapter = {
  harness: "markdown",
  detect(inputPath) {
    return /\.(md|markdown)$/i.test(inputPath) && fs.statSync(inputPath).isFile();
  },
  async decode(inputPath) {
    return decodeMarkdownText(fs.readFileSync(inputPath, "utf8"), path.parse(inputPath).name, inputPath);
  },
};
