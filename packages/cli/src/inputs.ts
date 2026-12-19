import {
  quotationSplitCodingPolicies, StoreError, type NormalizedBlock, type OpenFields,
  type QuotationTarget, type SplitQuotationInput, type WorkspaceStore,
} from "@alt-review/core";

export class InputError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

export function required(value: unknown, label: string): string {
  if (typeof value !== "string" || !value.trim()) throw new InputError(`${label} is required.`);
  return value;
}

export function object(value: unknown, label: string): OpenFields {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new InputError(`${label} must be a JSON object.`);
  return value as OpenFields;
}

export function choice<const T extends readonly string[]>(value: unknown, choices: T, label: string): T[number] {
  if (typeof value !== "string" || !choices.includes(value)) {
    throw new InputError(`${label} must be one of ${choices.join(", ")}.`);
  }
  return value;
}

export function integer(value: unknown, label: string, min = 0): number {
  const number = typeof value === "string" && /^\d+$/.test(value) ? Number(value) : value;
  if (typeof number !== "number" || !Number.isSafeInteger(number) || number < min) {
    throw new InputError(`${label} must be an integer of at least ${min}.`);
  }
  return number;
}

export function splitQuotationInput(offset: unknown, before: unknown, policy: unknown, segment?: unknown): SplitQuotationInput {
  if ([offset, before, segment].filter(v => v !== undefined).length !== 1) {
    throw new InputError("Supply one split offset, block ID or segment index.");
  }
  const coding_policy = policy === undefined ? undefined : choice(policy, quotationSplitCodingPolicies, "Coding policy");
  if (segment !== undefined) return { split_before_segment_index: integer(segment, "Segment index", 1), coding_policy };
  return offset !== undefined
    ? { split_offset: integer(offset, "Split offset", 1), coding_policy }
    : { split_before_block_id: required(before, "Split-before block ID"), coding_policy };
}

export function projectSlug(store: WorkspaceStore, slug?: string, sourceId?: string): string {
  if (slug && !/^[a-z0-9\u4e00-\u9fff_-]+$/.test(slug)) throw new InputError("Invalid project slug");
  const projects = slug ? store.listProjects().filter((project) => project.slug === slug) : store.listProjects();
  if (slug && !projects.length) throw new InputError(`Project not found: ${slug}`, 404);
  if (sourceId) {
    const matches = projects.filter((project) =>
      store.listSourceMetas(project.slug, { include_trashed: true }).some((source) => source.source_id === sourceId),
    );
    if (matches.length === 1) return matches[0].slug;
    if (!matches.length) throw new InputError(`Source not found: ${sourceId}`, 404);
  } else if (projects.length === 1) {
    return projects[0].slug;
  }
  throw new InputError("Specify a project with --project.");
}

export function sourceBlocks(store: WorkspaceStore, project: string, source: string): NormalizedBlock[] {
  if (!/^src_[a-f0-9]+$/.test(source)) throw new InputError("Invalid Source ID", 404);
  store.getSourceMeta(project, source);
  return store.getSourceBlocks(project, source);
}

export function range(value: string, label: string): [number, number] {
  const parts = /^(\d+)(?:\.\.(\d+))?$/.exec(value);
  if (!parts) throw new InputError(`${label} must look like 3 or 3..6.`);
  const first = integer(parts[1], label, 1);
  const last = integer(parts[2] ?? parts[1], label, first);
  return [first, last];
}

export function quotation(value: unknown, blocks: readonly NormalizedBlock[]): QuotationTarget {
  const target = object(value, "Quotation target");
  const positions = new Map(blocks.map((block, index) => [block.block_id, index]));
  const blockId = (id: unknown) => {
    const valid = required(id, "Block ID");
    if (!positions.has(valid)) throw new InputError(`Block not found in this Source: ${valid}`);
    return valid;
  };
  switch (target.kind) {
    case "whole_source":
      return { kind: "whole_source" };
    case "pdf_region": {
      const rect = object(target.rect_pt, "PDF rectangle");
      const { x, y, width, height } = rect;
      if (typeof x !== "number" || typeof y !== "number" || typeof width !== "number" || typeof height !== "number")
        throw new InputError("PDF rectangle requires point coordinates.");
      return { kind: "pdf_region", block_id: blockId(target.block_id),
        page_number: integer(target.page_number, "Page number", 1), rect_pt: { x, y, width, height },
        raw_sha256: required(target.raw_sha256, "Original SHA-256"),
        ...(typeof target.excerpt === "string" ? { excerpt: target.excerpt } : {}) };
    }
    case "block_range": {
      const start = blockId(target.start_block_id);
      const end = blockId(target.end_block_id);
      if (positions.get(start)! > positions.get(end)!) throw new InputError("The block range is reversed.");
      return { kind: "block_range", start_block_id: start, end_block_id: end };
    }
    case "text_span":
      return {
        kind: "text_span",
        block_id: blockId(target.block_id),
        exact: required(target.exact, "Quoted text"),
        prefix: typeof target.prefix === "string" ? target.prefix : "",
        suffix: typeof target.suffix === "string" ? target.suffix : "",
        ...(target.occurrence === undefined ? {} : { occurrence: integer(target.occurrence, "Occurrence") }),
      };
    case "multi_span": {
      if (!Array.isArray(target.segments) || target.segments.length === 0) {
        throw new InputError("Multi-span target requires at least one segment.");
      }
      const segments = target.segments.map((rawSeg) => {
        const s = object(rawSeg, "Multi-span segment");
        return {
          kind: "text_span" as const,
          block_id: blockId(s.block_id),
          exact: required(s.exact, "Quoted text"),
          prefix: typeof s.prefix === "string" ? s.prefix : "",
          suffix: typeof s.suffix === "string" ? s.suffix : "",
          ...(s.occurrence === undefined ? {} : { occurrence: integer(s.occurrence, "Occurrence") }),
        };
      });
      // The store checks resolved offsets and block order together, under its write lock.
      return segments.length === 1 ? segments[0] : { kind: "multi_span", segments };
    }
    default:
      throw new InputError("Use a whole_source, block_range, text_span, multi_span or pdf_region target.");
  }
}

export function cliTarget(value: string, blocks: readonly NormalizedBlock[]): QuotationTarget {
  if (value.startsWith("{")) return quotation(JSON.parse(value), blocks);
  if (value === "source") return { kind: "whole_source" };
  if (value.startsWith("turns:")) {
    const [first, last] = range(value.slice(6), "Turn range");
    const start = blocks.find((block) => block.turn_idx === first);
    const end = blocks.findLast((block) => block.turn_idx === last);
    if (!start || !end) throw new InputError("Turn range does not exist on this Source.");
    return { kind: "block_range", start_block_id: start.block_id, end_block_id: end.block_id };
  }
  if (value.startsWith("blocks:")) {
    const [first, last] = range(value.slice(7), "Block range");
    if (last > blocks.length) throw new InputError(`This Source has ${blocks.length} blocks.`);
    return { kind: "block_range", start_block_id: blocks[first - 1].block_id, end_block_id: blocks[last - 1].block_id };
  }
  if (value.startsWith("span:")) {
    const span = value.slice(5);
    if (span.startsWith("{")) {
      let data: unknown;
      try {
        data = JSON.parse(span);
      } catch {
        throw new InputError("Span target must contain valid JSON.");
      }
      return quotation({ ...object(data, "Span target"), kind: "text_span" }, blocks);
    }
    const block = blocks.reduce<NormalizedBlock | undefined>((longest, candidate) =>
      span.startsWith(candidate.block_id + ":") && (!longest || candidate.block_id.length > longest.block_id.length)
        ? candidate : longest, undefined);
    if (block) {
      return quotation({
        kind: "text_span", block_id: block.block_id, exact: span.slice(block.block_id.length + 1),
      }, blocks);
    }
  }
  throw new InputError("Use --target source, turns:3..6, blocks:4..6, or span:<block-id>:<quote>.");
}

export function findCriterion(store: WorkspaceStore, project: string, id: string) {
  const criterion = store.getCriteria(project).criteria.find((item) => item.criterion_id === id);
  if (!criterion) throw new InputError(`Criterion not found: ${id}`, 404);
  return criterion;
}

export function codeIds(store: WorkspaceStore, project: string, input: unknown): string[] {
  if (!Array.isArray(input) || input.some((id) => typeof id !== "string" || !id)) {
    throw new InputError("Code IDs must be an array of strings.");
  }
  if (!input.length) return [];
  const activeCodes = new Set(store.getCodebook(project).codes.filter((code) => !code.merged_into).map((code) => code.code_id));
  for (const id of input) {
    if (!activeCodes.has(id)) throw new InputError(`Active Code not found: ${id}`, 404);
  }
  return input;
}

export function errorPayload(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  return error instanceof StoreError ? { error: message, code: error.code, ...error.details } : { error: message };
}

export const reviewStates = ["unreviewed", "in_progress", "reviewed", "deferred"] as const;
export const verdicts = ["pass", "fail"] as const;
export const evalMethods = ["code", "llm_judge"] as const;
export const stagingStates = ["pending", "approved", "reassigned", "dismissed"] as const;
export const sourceUpdatePolicies = ["auto", "append_in_progress", "fork_new", "fork_migrate", "skip"] as const;
export const trashedSourcePolicies = ["restore", "import_new"] as const;
export const memoScopes = ["code", "free"] as const;
export const exemplarRoles = ["typical", "atypical", "close_but_no"] as const;
