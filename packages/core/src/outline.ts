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
  const codeColorsById = new Map(codebook.codes.map((c) => [c.code_id, c.color]));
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

  const turnColors = new Map<number, Set<string>>();
  const quotById = new Map(quotations.map((q) => [q.quotation_id, q]));
  for (const cod of codings) {
    const q = quotById.get(cod.quotation_id);
    if (!q || q.target.kind === "whole_source") continue;
    const tIdx =
      q.target.kind === "text_span"
        ? blockToTurn.get(q.target.block_id)
        : q.target.kind === "block_range"
          ? blockToTurn.get(q.target.start_block_id)
          : undefined;
    if (tIdx === undefined) continue;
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

  const pendingAiByTurn = new Map<number, number>();
  for (const s of resolvedStaging) {
    if (s.status !== "pending" || !s.target) continue;
    const tTarget =
      "quotation_id" in s.target ? quotById.get(s.target.quotation_id)?.target : s.target.inline_target;
    if (!tTarget || tTarget.kind === "whole_source") continue;
    const tIdx =
      tTarget.kind === "text_span"
        ? blockToTurn.get(tTarget.block_id)
        : tTarget.kind === "block_range"
          ? blockToTurn.get(tTarget.start_block_id)
          : undefined;
    if (tIdx !== undefined) {
      pendingAiByTurn.set(tIdx, (pendingAiByTurn.get(tIdx) ?? 0) + 1);
    }
  }

  const sortedTurnIndices = Array.from(turnsMap.keys()).sort((a, b) => a - b);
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
      code_colors: Array.from(turnColors.get(turnIdx) ?? []),
      pending_ai_count: pendingAiByTurn.get(turnIdx) ?? 0,
    };
  });
}
