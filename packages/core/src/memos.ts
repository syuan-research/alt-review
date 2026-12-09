import fs from "node:fs";
import path from "node:path";
import YAML from "yaml";
import { StoreError } from "./errors.js";
import type { AnalyticalMemo } from "./types.js";

export function memoFiles(directory: string): string[] {
  if (!fs.existsSync(directory)) return [];
  return fs.readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".md"))
    .map((entry) => path.join(entry.parentPath, entry.name))
    .sort();
}

export function readMemoFile(file: string, useFileTime = false): AnalyticalMemo {
  const raw = fs.readFileSync(file, "utf8");
  const frontmatter = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(raw);
  if (!frontmatter) throw new StoreError("INVALID_INPUT", "Missing Memo frontmatter: " + path.basename(file));
  const header = YAML.parse(frontmatter[1]) as Omit<AnalyticalMemo, "markdown"> | null;
  if (!header || header.memo_id !== path.basename(file, ".md") ||
      (header.scope !== "code" && header.scope !== "free") ||
      typeof header.title !== "string" || typeof header.created_at !== "string" ||
      typeof header.updated_at !== "string") {
    throw new StoreError("INVALID_INPUT", "Invalid Memo frontmatter: " + path.basename(file));
  }
  // External editors often change only the Markdown body.
  const fileTime = useFileTime ? fs.statSync(file).mtime.toISOString() : "";
  return {
    ...header,
    updated_at: fileTime > header.updated_at ? fileTime : header.updated_at,
    markdown: raw.slice(frontmatter[0].length),
  };
}

export function serializeMemo(memo: AnalyticalMemo): string {
  const { markdown, ...header } = memo;
  return "---\n" + YAML.stringify(header) + "---\n" + markdown;
}

export function quotedIds(markdown: string): string[] {
  return Array.from(markdown.matchAll(/\[\[quote:([a-zA-Z0-9_-]+)\]\]/g), (match) => match[1]);
}
