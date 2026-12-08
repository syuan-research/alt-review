import type {
  CalibrationStatsDto,
  ConfusionMatrixDto,
  CriterionAlignmentDto,
} from "./dto.js";
import type {
  BinaryVerdict,
  CalibrationEvent,
  Criterion,
  CriterionGradeEvent,
  EffectiveStagingStatus,
  OutlierFlag,
  ResolvedStagingItem,
  SourceMeta,
  StagingItem,
} from "./types.js";

/**
 * Fold append-only `calibration.jsonl` over immutable `staging.jsonl` by `staging_id`.
 * A `retract` event reverts the staging item cleanly back to `pending` (for Undo).
 */
export function resolveStagingItems(
  stagingItems: readonly StagingItem[],
  calibrationEvents: readonly CalibrationEvent[],
): ResolvedStagingItem[] {
  const latestByStaging = new Map<string, CalibrationEvent>();
  for (const ev of calibrationEvents) {
    latestByStaging.set(ev.staging_id, ev);
  }

  return stagingItems.map((item) => {
    const latest = latestByStaging.get(item.staging_id) ?? null;
    let status: EffectiveStagingStatus = "pending";
    if (latest) {
      if (latest.action === "approve") status = "approved";
      else if (latest.action === "reassign") status = "reassigned";
      else if (latest.action === "dismiss") status = "dismissed";
      else if (latest.action === "retract") status = "pending";
    }
    return {
      ...item,
      status,
      latest_calibration: latest && latest.action !== "retract" ? latest : null,
    };
  });
}

/**
 * Fold append-only `criteria-grades.jsonl` into `Map<source_id, Record<criterion_id, BinaryVerdict | null>>`.
 */
export function resolveCriteriaGrades(
  events: readonly CriterionGradeEvent[],
): Map<string, Record<string, BinaryVerdict | null>> {
  const bySource = new Map<string, Record<string, BinaryVerdict | null>>();
  for (const ev of events) {
    let map = bySource.get(ev.source_id);
    if (!map) {
      map = {};
      bySource.set(ev.source_id, map);
    }
    map[ev.criterion_id] = ev.grade;
  }
  return bySource;
}

/**
 * Compute EvalGen-aligned 2x2 confusion matrix comparing a criterion's pass/fail grades
 * against human whole-trajectory `SourceMeta.verdict`.
 */
export function computeConfusionMatrix(
  pairs: ReadonlyArray<{ human: BinaryVerdict; pred: BinaryVerdict }>,
): ConfusionMatrixDto {
  let true_pass = 0;
  let true_fail = 0;
  let false_pass = 0;
  let false_fail = 0;

  for (const { human, pred } of pairs) {
    if (human === "pass" && pred === "pass") true_pass++;
    else if (human === "fail" && pred === "fail") true_fail++;
    else if (human === "fail" && pred === "pass") false_pass++;
    else if (human === "pass" && pred === "fail") false_fail++;
  }

  const failDenom = true_fail + false_pass;
  const passDenom = true_pass + false_fail;
  const f1Denom = 2 * true_fail + false_fail + false_pass;

  return {
    true_pass,
    true_fail,
    false_pass,
    false_fail,
    failure_coverage: failDenom > 0 ? true_fail / failDenom : null,
    false_failure_rate: passDenom > 0 ? false_fail / passDenom : null,
    f1: f1Denom > 0 ? (2 * true_fail) / f1Denom : null,
  };
}

export function computeCalibrationStats(
  projectSlug: string,
  resolvedStaging: readonly ResolvedStagingItem[],
  sources: readonly SourceMeta[],
  criteria: readonly Criterion[],
  gradeEvents: readonly CriterionGradeEvent[],
): CalibrationStatsDto {
  let pending = 0;
  let approved = 0;
  let reassigned = 0;
  let dismissed = 0;

  for (const item of resolvedStaging) {
    if (item.status === "pending") pending++;
    else if (item.status === "approved") approved++;
    else if (item.status === "reassigned") reassigned++;
    else if (item.status === "dismissed") dismissed++;
  }

  const decided = approved + reassigned + dismissed;
  const agreement_rate = decided > 0 ? approved / decided : null;

  const verdictBySource = new Map<string, BinaryVerdict>();
  for (const s of sources) {
    if (s.verdict === "pass" || s.verdict === "fail") {
      verdictBySource.set(s.source_id, s.verdict);
    }
  }

  const gradesBySource = resolveCriteriaGrades(gradeEvents);
  const criteria_alignment: CriterionAlignmentDto[] = criteria.map((cr) => {
    let graded_count = 0;
    let pass_count = 0;
    let fail_count = 0;
    const pairs: Array<{ human: BinaryVerdict; pred: BinaryVerdict }> = [];

    for (const [sourceId, map] of gradesBySource.entries()) {
      const g = map[cr.criterion_id];
      if (g !== "pass" && g !== "fail") continue;
      graded_count++;
      if (g === "pass") pass_count++;
      else fail_count++;
      const human = verdictBySource.get(sourceId);
      if (human) {
        pairs.push({ human, pred: g });
      }
    }

    return {
      criterion_id: cr.criterion_id,
      title: cr.title,
      eval_method: cr.eval_method,
      graded_count,
      pass_count,
      fail_count,
      alignment: computeConfusionMatrix(pairs),
    };
  });

  return {
    project_slug: projectSlug,
    staging_total: resolvedStaging.length,
    pending,
    approved,
    reassigned,
    dismissed,
    agreement_rate,
    criteria_alignment,
  };
}

export interface SourceMetricTotals {
  duration_ms: number | null;
  think_tokens: number | null;
  tool_count: number;
}

/**
 * Compute header-only P90 outlier flags across a project, ignoring `null` telemetry values
 * so Markdown notes or timestamp-less transcripts never skew duration/thinking baselines.
 */
export function computeOutlierFlags(
  target: SourceMetricTotals,
  population: readonly SourceMetricTotals[],
): OutlierFlag[] {
  const flags: OutlierFlag[] = [];
  const check = (
    metric: OutlierFlag["metric"],
    val: number | null,
    labelFn: (pct: number) => string,
  ) => {
    if (val === null || val <= 0) return;
    const vals = population
      .map((p) => p[metric])
      .filter((v): v is number => v !== null && v > 0)
      .sort((a, b) => a - b);
    if (vals.length < 4) return;
    const p90Idx = Math.min(vals.length - 1, Math.ceil(0.9 * vals.length) - 1);
    const p90 = vals[p90Idx];
    const below = vals.filter((v) => v < val).length;
    if (val >= p90 && below >= Math.ceil(0.75 * vals.length)) {
      const pct = Math.round((below / vals.length) * 100);
      flags.push({
        metric,
        value: val,
        p90_threshold: p90,
        percentile: pct,
        label: labelFn(pct),
      });
    }
  };

  check("think_tokens", target.think_tokens, (pct) => `思考量 > ${pct}% 样本`);
  check("duration_ms", target.duration_ms, (pct) => `耗时 > ${pct}% 样本`);
  check("tool_count", target.tool_count > 0 ? target.tool_count : null, (pct) => `工具调用 > ${pct}% 样本`);
  return flags;
}
