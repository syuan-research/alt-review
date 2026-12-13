import type {
  CodebookFile,
  Coding,
  NormalizedBlock,
  Quotation,
  ResolvedStagingItem,
  TurnOutlineEntry,
} from "./types.js";

/**
 * Pure structural projection from lossless `NormalizedBlock[]` into lightweight per-turn
 * outline entries (~150B each) feeding the ScrubRail, DSH strip, and CLI `outline`.
 * Missing telemetry stays `null` (never `0`) so P90 outlier baselines stay unbiased.
 */
export function buildTurnOutline(
  blocks: readonly NormalizedBlock[],
  quotations: readonly Quotation[] = [],
  codings: readonly Coding[] = [],
  codebook: CodebookFile = { version: 1, updated_at: "", codes: [] },
  resolvedStaging: readonly ResolvedStagingItem[] = [],
): TurnOutlineEntry[] {
  const blockToTurn = new Map<string, number>();
  const turnsMap = new Map<number, NormalizedBlock[]>();

  for (const b of blocks) {
    blockToTurn.set(b.block_id, b.turn_idx);
    let list = turnsMap.get(b.turn_idx);
    if (!list) {
      list = [];
      turnsMap.set(b.turn_idx, list);
    }
    list.push(b);
  }

  const sortedTurnIndices = Array.from(turnsMap.keys()).sort((a, b) => a - b);
  const marks = buildOutlineMarks(sortedTurnIndices, blockToTurn, quotations, codings, codebook, resolvedStaging);

  let lastModel: string | null = null;

  return sortedTurnIndices.map((turnIdx) => {
    const list = turnsMap.get(turnIdx)!;
    const primary = list.find((b) => b.kind === "message") ?? list[0];
    let durationSum = 0;
    let hasDuration = false;
    let thinkSum = 0;
    let hasThink = false;
    let outSum = 0;
    let hasOut = false;
    let toolCount = 0;
    let toolErrorCount = 0;
    let hasCompaction = false;
    let modelChangedTo: string | null = null;

    for (const b of list) {
      if (typeof b.duration_ms === "number") {
        durationSum += b.duration_ms;
        hasDuration = true;
      }
      if (typeof b.think_tokens === "number") {
        thinkSum += b.think_tokens;
        hasThink = true;
      }
      if (typeof b.output_tokens === "number") {
        outSum += b.output_tokens;
        hasOut = true;
      }
      if (b.kind === "tool_call") toolCount++;
      if (b.kind === "tool_result" && b.ok === false) toolErrorCount++;
      if (b.kind === "meta" && b.meta_kind === "compaction") hasCompaction = true;
      if (b.model && b.model !== lastModel) {
        if (lastModel !== null) modelChangedTo = b.model;
        lastModel = b.model;
      }
    }

    return {
      turn_idx: turnIdx,
      turn_id: primary.block_id,
      role: primary.role,
      preview_60: primary.content.replace(/\s+/g, " ").trim().slice(0, 60),
      duration_ms: hasDuration ? durationSum : null,
      think_tokens: hasThink ? thinkSum : null,
      output_tokens: hasOut ? outSum : null,
      tool_count: toolCount,
      tool_error_count: toolErrorCount,
      has_compaction: hasCompaction,
      model_changed_to: modelChangedTo,
      ...marks.get(turnIdx)!,
    };
  });
}

/** Recompute only the annotation marks after a lightweight refresh.
 * Pass the ordered positions represented in the outline and the stored block-to-position map.
 */
export function buildOutlineMarks(
  sortedTurnIndices: readonly number[],
  blockToTurn: ReadonlyMap<string, number>,
  quotations: readonly Quotation[],
  codings: readonly Coding[],
  codebook: Pick<CodebookFile, "codes">,
  resolvedStaging: readonly ResolvedStagingItem[],
): Map<number, Pick<TurnOutlineEntry, "code_colors" | "pending_ai_count">> {
  const codeColorsById = new Map(codebook.codes.map((code) => [code.code_id, code.color]));
  const firstTurnIdx = sortedTurnIndices[0];
  const lastTurnIdx = sortedTurnIndices[sortedTurnIndices.length - 1];

  const targetTurnIndices = (target: Quotation["target"]): number[] => {
    switch (target.kind) {
      case "whole_source": return [];
      case "pdf_region":
      case "text_span": {
        const t = blockToTurn.get(target.block_id);
        return t === undefined ? [] : [t];
      }
      case "multi_span": {
        const set = new Set<number>();
        for (const seg of target.segments) {
          const t = blockToTurn.get(seg.block_id);
          if (t !== undefined) set.add(t);
        }
        return Array.from(set);
      }
      case "block_range": break;
      default: return [];
    }
    const s = blockToTurn.get(target.start_block_id);
    const e = blockToTurn.get(target.end_block_id);
    if (s === undefined && e === undefined) return [];
    if (s === undefined) return [e!];
    if (e === undefined) return [s];
    const lo = Math.min(s, e);
    const hi = Math.max(s, e);
    // A block_range covering every turn in a multi-turn document acts like whole_source;
    // do not paint its color onto every single tick of the navigation rail.
    if (sortedTurnIndices.length > 1 && lo <= firstTurnIdx && hi >= lastTurnIdx) {
      return [];
    }
    const out: number[] = [];
    for (const t of sortedTurnIndices) {
      if (t >= lo && t <= hi) out.push(t);
    }
    return out;
  };

  const turnColors = new Map<number, Set<string>>();
  const quotById = new Map(quotations.map((q) => [q.quotation_id, q]));
  for (const cod of codings) {
    const q = quotById.get(cod.quotation_id);
    if (!q || q.target.kind === "whole_source") continue;
    for (const tIdx of targetTurnIndices(q.target)) {
      let set = turnColors.get(tIdx);
      if (!set) {
        set = new Set();
        turnColors.set(tIdx, set);
      }
      for (const cid of cod.code_ids) {
        const col = codeColorsById.get(cid);
        if (col) set.add(col);
      }
    }
  }

  const pendingAiByTurn = new Map<number, number>();
  for (const s of resolvedStaging) {
    if (s.status !== "pending" || !s.target) continue;
    const tTarget =
      "quotation_id" in s.target ? quotById.get(s.target.quotation_id)?.target : s.target.inline_target;
    if (!tTarget || tTarget.kind === "whole_source") continue;
    for (const tIdx of targetTurnIndices(tTarget)) {
      pendingAiByTurn.set(tIdx, (pendingAiByTurn.get(tIdx) ?? 0) + 1);
    }
  }

  return new Map(sortedTurnIndices.map((turnIdx) => [turnIdx, {
    code_colors: Array.from(turnColors.get(turnIdx) ?? []),
    pending_ai_count: pendingAiByTurn.get(turnIdx) ?? 0,
  }]));
}
