import { createHash } from "node:crypto";
import type { NormalizedBlock } from "./types.js";

export function hashSourceBlocks(blocks: readonly NormalizedBlock[], rawDocumentVersion?: string): string {
  const hash = createHash("sha256");
  if (rawDocumentVersion) hash.update("document:" + rawDocumentVersion + "\n");
  for (const block of blocks) hash.update(`${block.kind}|${block.role}|${block.content}\n`);
  return hash.digest("hex");
}
