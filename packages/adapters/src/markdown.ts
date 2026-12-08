import fs from "node:fs";
import path from "node:path";
import type { OpenFields } from "@tracecraft/core";
import YAML from "yaml";
import type { HarnessAdapter } from "./index.js";
import { Blocks, record, str } from "./shared.js";

export const markdown: HarnessAdapter = {
  harness: "markdown",
  detect(inputPath) {
    return /\.(md|markdown)$/i.test(inputPath) && fs.statSync(inputPath).isFile();
  },
  decode(inputPath) {
    const lines = fs.readFileSync(inputPath, "utf8").match(/[^\r\n]*(?:\r\n|\n|\r|$)/g) ?? [];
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
            content: lines.slice(0, end + 1).join(""), raw_ref: { path: inputPath, line: 1, end_line: end + 1 },
          });
          start = end + 1;
        }
      }
    }

    let title: string | undefined;
    let fence: string | undefined;
    const flush = (end: number) => {
      if (end <= start) return;
      blocks.add({
        block_id: `line-${start + 1}`, kind: "message", role: "user",
        content: lines.slice(start, end).join(""), raw_ref: { path: inputPath, line: start + 1, end_line: end },
      });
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
        if (lines.slice(start, i).some((prefix) => prefix.trim())) flush(i);
      }
    }
    flush(lines.length);
    return {
      harness: "markdown", title: title ?? path.parse(inputPath).name, source_identity_kind: "content",
      fields, blocks: blocks.items,
    };
  },
};
