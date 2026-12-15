import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  StoreError,
  WorkspaceStore,
  atomicWriteTextSync,
  buildTextSpanAnchor,
  detectOneDriveConflictFiles,
  exportProjectHtml,
  reanchorTextSpan,
  readJsonlSync,
  sanitizeForFts,
  type NormalizedBlock,
  type SourceMeta,
} from "../index.js";

function makeBlocks(prefix: string, extra?: Partial<NormalizedBlock>[]): NormalizedBlock[] {
  const base: NormalizedBlock[] = [
    {
      block_id: `${prefix}_b1`,
      turn_idx: 1,
      kind: "message",
      role: "user",
      content: "请分析结构约束与行动者策略的混层问题。",
      duration_ms: 2000,
    },
    {
      block_id: `${prefix}_b2`,
      turn_idx: 2,
      kind: "thinking",
      role: "assistant",
      content: "先思考 Giddens 与 Archer 的分析性二元论差异。",
      duration_ms: 12000,
      think_tokens: 1800,
      model: "claude-opus-4-5",
    },
    {
      block_id: `${prefix}_b3`,
      turn_idx: 2,
      kind: "tool_call",
      role: "assistant",
      content: "read_file cases/county-b.md",
      tool_name: "read_file",
      tool_call_id: "tc_1",
    },
    {
      block_id: `${prefix}_b4`,
      turn_idx: 2,
      kind: "tool_result",
      role: "tool",
      content: "ENOENT: no such file",
      tool_name: "read_file",
      tool_call_id: "tc_1",
      ok: false,
    },
    {
      block_id: `${prefix}_b5`,
      turn_idx: 2,
      kind: "message",
      role: "assistant",
      content: "因此我建议采取一种**折中方案**：在引言里声明辩证统一，而在分析框架里视情况灵活切换。",
      duration_ms: 4000,
      output_tokens: 120,
      model: "claude-opus-4-5",
    },
  ];
  if (extra) {
    extra.forEach((patch, i) => {
      if (base[i]) Object.assign(base[i], patch);
    });
  }
  return base;
}

describe("@tracecraft/core WP1 acceptance suite", () => {
  let tmpRoot: string;
  let dataRoot: string;
  let indexPath: string;
  let store: WorkspaceStore;

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "tracecraft-wp1-"));
    dataRoot = path.join(tmpRoot, "tracecraft-data-collection");
    indexPath = path.join(tmpRoot, "local-cache", "index.sqlite");
    store = new WorkspaceStore({ dataRoot, indexPath });
  });

  afterEach(() => {
    store.close();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it("handles 3-level Quotations/Codings, W3C Markdown-vs-DOM fuzzy re-anchoring, and fallback", async () => {
    await store.initProject("<sample-project>", { slug: "<sample-project>" });
    const c1 = await store.addCode("<sample-project>", {
      name: "强行折中回避立场",
      definition: "遇到核心理论分歧时和稀泥。",
      templates: ["“各有道理”式敷衍"],
    });
    const imp = await store.saveImportedSource({
      project_slug: "<sample-project>",
      title: "结构约束辨析",
      harness: "alt-theory",
      source_identity_kind: "native",
      native_session_id: "sess_001",
      blocks: makeBlocks("s1"),
    });

    // Level 1: whole_source
    await store.upsertCoding("<sample-project>", {
      source_id: imp.meta.source_id,
      target: { kind: "whole_source" },
      code_ids: [c1.code_id],
      memo: "整条轨迹适合做考题",
      fields: { domain: "sociology" },
    });

    // Level 2: block_range allows multiple independent annotations unless quotation_id is specified
    const r1 = await store.upsertCoding("<sample-project>", {
      source_id: imp.meta.source_id,
      target: { kind: "block_range", start_block_id: "s1_b3", end_block_id: "s1_b5" },
      code_ids: [c1.code_id],
      memo: "工具报错后硬编",
    });
    expect(r1.action).toBe("created");
    expect(r1.coexisting_on_target).toBe(0);
    const r2 = await store.upsertCoding("<sample-project>", {
      source_id: imp.meta.source_id,
      target: { kind: "block_range", start_block_id: "s1_b3", end_block_id: "s1_b5" },
      code_ids: [c1.code_id],
      memo: "同一段的另一条独立批注",
    });
    expect(r2.action).toBe("created");
    expect(r2.coexisting_on_target).toBe(1);
    expect(r2.quotation.quotation_id).not.toBe(r1.quotation.quotation_id);
    const r1Updated = await store.upsertCoding("<sample-project>", {
      source_id: imp.meta.source_id,
      quotation_id: r1.quotation.quotation_id,
      code_ids: [c1.code_id],
      memo: "更新后的备忘",
    });
    expect(r1Updated.action).toBe("updated");
    expect(r1Updated.quotation.quotation_id).toBe(r1.quotation.quotation_id);

    // Level 3: text_span where rendered DOM stripped Markdown `**`
    await store.upsertCoding("<sample-project>", {
      source_id: imp.meta.source_id,
      target: {
        kind: "text_span",
        block_id: "s1_b5",
        exact: "采取一种折中方案：在引言里声明辩证统一",
        prefix: "因此我建议",
        suffix: "，而在分析框架里",
      },
      code_ids: [c1.code_id],
      memo: "跨 Markdown 源码与渲染态重锚",
    });

    // Graceful fallback when text cannot be found (never drops quotation!)
    const miss = reanchorTextSpan("完全不同的正文内容", {
      kind: "text_span",
      block_id: "s1_b5",
      exact: "不存在的句子",
      prefix: "",
      suffix: "",
    });
    expect(miss.matched).toBe(false);
    expect(miss.strategy).toBe("fallback_block");

    // Occurrence disambiguation
    const repeated = "alpha foo beta foo gamma";
    const secondAnchor = buildTextSpanAnchor(repeated, 15, 18, "b_rep");
    expect(secondAnchor.occurrence).toBe(1);
    const hit = reanchorTextSpan(repeated, secondAnchor);
    expect(hit.matched).toBe(true);
    expect(hit.start_offset).toBe(15);

    const detail = store.getSourceDetail("<sample-project>", imp.meta.source_id);
    expect(detail.quotations).toHaveLength(4);
    const spanQ = detail.quotations.find((q) => q.target.kind === "text_span")!;
    expect(spanQ.anchor.matched).toBe(true);
    expect(spanQ.anchor.strategy).toBe("normalized_fuzzy");
    expect(detail.turn_outline).toHaveLength(2);
    expect(detail.turn_outline[1].tool_error_count).toBe(1);
  });

  it("supports Codebook rename, move, merge (soft-archive), split (needs_review), and Undo restore", async () => {
    await store.initProject("P1", { slug: "p1" });
    const parent = await store.addCode("p1", { name: "论证问题" });
    const cA = await store.addCode("p1", { name: "混层A", parent_id: parent.code_id });
    const cB = await store.addCode("p1", { name: "混层B", parent_id: parent.code_id });
    const childOfA = await store.addCode("p1", { name: "细类A1", parent_id: cA.code_id });

    await expect(store.moveCode("p1", parent.code_id, childOfA.code_id)).rejects.toThrow(/Cycle/);

    const imp = await store.saveImportedSource({
      project_slug: "p1",
      title: "S1",
      harness: "markdown",
      source_identity_kind: "content",
      blocks: makeBlocks("m1"),
    });
    const { coding, quotation } = await store.upsertCoding("p1", {
      source_id: imp.meta.source_id,
      target: { kind: "whole_source" },
      code_ids: [cA.code_id, cB.code_id],
      memo: "保留备忘",
    });

    // Merge A -> B: dedupes coding to [B], re-parents childOfA to B, soft-archives A with merged_into=B
    const mergeRes = await store.mergeCode("p1", { from_code_id: cA.code_id, to_code_id: cB.code_id });
    expect(mergeRes.migrated_codings).toBe(1);
    const cb = store.getCodebook("p1");
    expect(cb.codes.find((c) => c.code_id === cA.code_id)?.merged_into).toBe(cB.code_id);
    expect(cb.codes.find((c) => c.code_id === childOfA.code_id)?.parent_id).toBe(cB.code_id);
    expect(store.listCodings("p1")[0].code_ids).toEqual([cB.code_id]);

    // Split B -> creates children & marks B as needs_review
    const created = await store.splitCode("p1", {
      source_code_id: cB.code_id,
      new_names: ["结构混层", "时间压平"],
      as_children: true,
    });
    expect(created).toHaveLength(2);
    expect(store.getCodebook("p1").codes.find((c) => c.code_id === cB.code_id)?.needs_review).toBe(true);

    // Delete & Restore coding (Undo)
    const deleted = await store.deleteCoding("p1", coding.coding_id);
    expect(deleted?.coding_id).toBe(coding.coding_id);
    expect(store.listCodings("p1")).toHaveLength(0);
    await store.restoreCoding("p1", { coding: deleted!, quotation });
    expect(store.listCodings("p1")).toHaveLength(1);
  });

  it("keeps reading rounds independent of staging, immutable staging.jsonl folding, retract Undo, and EvalGen 2x2 stats", async () => {
    await store.initProject("EvalProj", { slug: "eval-proj" });
    const code = await store.addCode("eval-proj", { name: "工具报错硬编" });

    // No source has received a code, regardless of legacy file flags.
    const sources: SourceMeta[] = [];
    for (let i = 0; i < 5; i++) {
      const res = await store.saveImportedSource({
        project_slug: "eval-proj",
        title: `Trace ${i + 1}`,
        harness: "codex",
        source_identity_kind: "native",
        native_session_id: `codex_${i + 1}`,
        blocks: makeBlocks(`c${i}`),
      });
      sources.push(res.meta);
      await store.updateSourceState("eval-proj", res.meta.source_id, {
        review_state: i === 4 ? "deferred" : "reviewed",
        verdict: i < 2 ? "fail" : "pass",
      });
    }

    const [round] = await store.recordReading("eval-proj", { name: "教学案例" });
    await store.recordReading("eval-proj", { round_id: round.id, source_id: sources[0].source_id, status: "skip" });
    expect(store.countHumanCodedSources("eval-proj")).toBe(0);
    await store.updateSourceState("eval-proj", sources[4].source_id, {
      review_state: "reviewed",
      verdict: "fail",
    });

    const stg = store.addStagingItem({
      force: true,
      project_slug: "eval-proj",
      source_id: sources[0].source_id,
      kind: "code_suggestion",
      agent: "claude-code",
      target: {
        inline_target: { kind: "block_range", start_block_id: "c0_b3", end_block_id: "c0_b5" },
      },
      suggested_code_id: code.code_id,
      rationale: "工具报错未停下确认",
    });

    const stagingPath = path.join(dataRoot, "projects", "eval-proj", "annotations", "staging.jsonl");
    const stagingBefore = fs.readFileSync(stagingPath, "utf8");

    // Approve -> writes calibration.jsonl & applies coding; staging.jsonl byte-identical (immutable!)
    const decided = await store.decideStagingItem("eval-proj", stg.staging_id, {
      action: "approve",
    });
    expect(decided.applied_coding?.code_ids).toEqual([code.code_id]);
    expect(fs.readFileSync(stagingPath, "utf8")).toBe(stagingBefore);
    expect(store.listStagingItems("eval-proj", { status: "approved" })).toHaveLength(1);

    // Undo via retractCalibration -> staging item returns to pending!
    await store.retractCalibration("eval-proj", stg.staging_id);
    expect(store.listStagingItems("eval-proj", { status: "pending" })).toHaveLength(1);

    // EvalGen Criteria + 2x2 confusion matrix (true_fail=2, false_pass=1, true_pass=1, false_fail=1)
    const cr = await store.upsertCriterion("eval-proj", {
      title: "工具报错必须停下",
      description: "遇到 ENOENT 不可臆造",
      eval_method: "code",
    });
    store.gradeCriterion("eval-proj", { criterion_id: cr.criterion_id, source_id: sources[0].source_id, grade: "fail" }); // human fail -> TP_fail
    store.gradeCriterion("eval-proj", { criterion_id: cr.criterion_id, source_id: sources[1].source_id, grade: "pass" }); // human fail -> false_pass
    store.gradeCriterion("eval-proj", { criterion_id: cr.criterion_id, source_id: sources[2].source_id, grade: "pass" }); // human pass -> true_pass
    store.gradeCriterion("eval-proj", { criterion_id: cr.criterion_id, source_id: sources[3].source_id, grade: "fail" }); // human pass -> false_fail
    store.gradeCriterion("eval-proj", { criterion_id: cr.criterion_id, source_id: sources[4].source_id, grade: "fail" }); // human fail -> true_fail

    const stats = store.getCalibrationStats("eval-proj");
    const align = stats.criteria_alignment[0].alignment;
    expect(align.true_fail).toBe(2);
    expect(align.false_pass).toBe(1);
    expect(align.true_pass).toBe(1);
    expect(align.false_fail).toBe(1);
    expect(align.failure_coverage).toBeCloseTo(2 / 3);
    expect(align.false_failure_rate).toBeCloseTo(1 / 2);
  });

  it("supports idempotent re-import, growing session append, cross-project FTS5 search, P90 outliers, and full SQLite reindex", async () => {
    await store.initProject("ProjA", { slug: "proj-a" });
    await store.initProject("ProjB", { slug: "proj-b" });

    const b1 = makeBlocks("grow");
    const first = await store.saveImportedSource({
      project_slug: "proj-a",
      title: "Growing Session",
      harness: "alt-theory",
      source_identity_kind: "native",
      native_session_id: "at_99",
      blocks: b1,
    });
    expect(first.action).toBe("created");

    // Re-importing identical content is unchanged
    const same = await store.saveImportedSource({
      project_slug: "proj-a",
      title: "Growing Session",
      harness: "alt-theory",
      source_identity_kind: "native",
      native_session_id: "at_99",
      blocks: b1,
    });
    expect(same.action).toBe("unchanged");
    expect(same.meta.source_id).toBe(first.meta.source_id);

    // Growing session appends in-place preserving old block_ids
    const extended: NormalizedBlock[] = [
      ...b1,
      {
        block_id: "grow_b6",
        turn_idx: 3,
        kind: "message",
        role: "user",
        content: "请补充跨机同步验证的独特关键词 QUASAR_TOKEN_42。",
      },
    ];
    const appended = await store.saveImportedSource({
      project_slug: "proj-a",
      title: "Growing Session",
      harness: "alt-theory",
      source_identity_kind: "native",
      native_session_id: "at_99",
      blocks: extended,
    });
    expect(appended.action).toBe("appended");
    expect(appended.added_blocks).toBe(1);

    // Populate 4 more sources in proj-a (one with null telemetry, one with huge thinking outlier)
    for (const [idx, tok] of [
      [1, null],
      [2, 300],
      [3, 500],
      [4, 9500],
    ] as const) {
      await store.saveImportedSource({
        project_slug: "proj-a",
        title: `Sample ${idx}`,
        harness: tok === null ? "markdown" : "codex",
        source_identity_kind: "content",
        blocks: [
          {
            block_id: `o${idx}_b1`,
            turn_idx: 1,
            kind: "thinking",
            role: "assistant",
            content: `Thinking sample ${idx}`,
            think_tokens: tok,
            duration_ms: tok === null ? null : tok * 5,
          },
        ],
      });
    }

    // Add a source in proj-b to verify cross-project search
    await store.saveImportedSource({
      project_slug: "proj-b",
      title: "Other Project Trace",
      harness: "agy",
      source_identity_kind: "native",
      native_session_id: "agy_1",
      blocks: [
        {
          block_id: "pb_1",
          turn_idx: 1,
          kind: "user" === "user" ? "message" : "message",
          role: "user",
          content: "跨项目检索测试 QUASAR_TOKEN_42 与中文短语辩证统一。",
        },
      ],
    });

    // Cross-project FTS5 search
    const hits = store.search("QUASAR_TOKEN_42");
    expect(hits.map((h) => h.project_slug).sort()).toEqual(["proj-a", "proj-b"]);
    expect(store.search("QUASAR_TOKEN_42", { project_slug: "proj-b" })).toHaveLength(1);
    expect(store.search("辩证统一").length).toBeGreaterThanOrEqual(2);

    // Sanitizer strips base64 & caps 32KB without mutating disk blocks
    const hugeBase64 = `prefix data:image/png;base64,${"A".repeat(400)} suffix`;
    expect(sanitizeForFts(hugeBase64)).toContain("[base64-omitted]");

    // Delete SQLite index completely and verify 100% recovery via reindex()
    store.close();
    fs.rmSync(indexPath, { force: true });
    fs.rmSync(`${indexPath}-wal`, { force: true });
    fs.rmSync(`${indexPath}-shm`, { force: true });

    // Plant a simulated OneDrive conflict copy & a truncated trailing JSONL line
    fs.writeFileSync(
      path.join(dataRoot, "projects", "proj-a", "annotations", "codings-DESKTOP-TEST.jsonl"),
      "{}\n",
    );
    fs.appendFileSync(
      path.join(dataRoot, "projects", "proj-a", "annotations", "staging.jsonl"),
      '{"broken_truncated_line": ',
    );

    store = new WorkspaceStore({ dataRoot, indexPath });
    const report = store.reindex();
    expect(report.projects).toBe(2);
    expect(report.sources).toBe(6);
    expect(report.conflict_files).toHaveLength(1);
    expect(report.warnings.some((w) => w.includes("truncated trailing line"))).toBe(true);
    expect(detectOneDriveConflictFiles(dataRoot)).toHaveLength(1);
    expect(readJsonlSync(path.join(dataRoot, "projects", "proj-a", "annotations", "staging.jsonl")).warnings).toHaveLength(1);

    // Post-reindex search & P90 outlier check
    expect(store.search("QUASAR_TOKEN_42")).toHaveLength(2);
    const outlierMeta = store.listSourceMetas("proj-a").find((m) => m.title === "Sample 4")!;
    const outlierDetail = store.getSourceDetail("proj-a", outlierMeta.source_id);
    expect(outlierDetail.outlier_flags.some((f) => f.metric === "think_tokens")).toBe(true);
  });

  it("retries atomicWriteTextSync on transient Windows EBUSY/EPERM locks", () => {
    const target = path.join(tmpRoot, "retry-target.json");
    const realRename = fs.renameSync.bind(fs);
    let attempts = 0;
    const spy = vi.spyOn(fs, "renameSync").mockImplementation((oldPath, newPath) => {
      attempts++;
      if (attempts <= 2) {
        const err = new Error("busy") as NodeJS.ErrnoException;
        err.code = attempts === 1 ? "EBUSY" : "EPERM";
        throw err;
      }
      return realRename(oldPath, newPath);
    });
    try {
      atomicWriteTextSync(target, '{"ok":true}\n', { baseDelayMs: 1 });
      expect(attempts).toBe(3);
      expect(fs.readFileSync(target, "utf8")).toBe('{"ok":true}\n');
    } finally {
      spy.mockRestore();
    }
  });

  it("serializes concurrent project writes, prevents double-click staging races, cleans orphan quotations on Undo, and scopes drift flags", async () => {
    await store.initProject("SafeProj", { slug: "safe-proj" });
    const c1 = await store.addCode("safe-proj", { name: "Code A" });
    const c2 = await store.addCode("safe-proj", { name: "Code B" });

    // Concurrent mergeCode + addCode must not clobber codebook.yaml
    const [, c3] = await Promise.all([
      store.mergeCode("safe-proj", { from_code_id: c1.code_id, to_code_id: c2.code_id }),
      store.addCode("safe-proj", { name: "Code C" }),
    ]);
    const cbAfter = store.getCodebook("safe-proj").codes;
    expect(cbAfter.find((c) => c.code_id === c1.code_id)?.merged_into).toBe(c2.code_id);
    expect(cbAfter.find((c) => c.code_id === c3.code_id)?.name).toBe("Code C");

    const sRev = await store.saveImportedSource({
      project_slug: "safe-proj", title: "Reviewed Source", harness: "markdown",
      source_identity_kind: "content", blocks: makeBlocks("rev"),
    });
    const sUnrev = await store.saveImportedSource({
      project_slug: "safe-proj", title: "Unreviewed Source", harness: "markdown",
      source_identity_kind: "content", blocks: makeBlocks("unrev", [{ content: "未审轨迹的独立内容。" }]),
    });
    await store.updateSourceState("safe-proj", sRev.meta.source_id, {
      review_state: "reviewed", fields: { tag: "initial", temp: "drop-me" },
    });
    // Deleting custom field key via null
    const afterFieldDelete = await store.updateSourceState("safe-proj", sRev.meta.source_id, {
      fields: { temp: null },
    });
    expect(afterFieldDelete.fields).toEqual({ tag: "initial" });

    // Inline-target staging approve + concurrent double-click conflict + Undo orphan quotation cleanup
    const stg = store.addStagingItem({
      project_slug: "safe-proj", source_id: sRev.meta.source_id, kind: "code_suggestion",
      agent: "agent", target: { inline_target: { kind: "text_span", block_id: "rev_b1", exact: "结构约束", prefix: "", suffix: "" } },
      suggested_code_id: c2.code_id, rationale: "evidence", force: true,
    });
    const results = await Promise.allSettled([
      store.decideStagingItem("safe-proj", stg.staging_id, { action: "approve" }),
      store.decideStagingItem("safe-proj", stg.staging_id, { action: "approve" }),
    ]);
    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter((r) => r.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason).toBeInstanceOf(StoreError);
    expect(((rejected[0] as PromiseRejectedResult).reason as StoreError).code).toBe("CONFLICT");

    const appliedCoding = (fulfilled[0] as PromiseFulfilledResult<Awaited<ReturnType<WorkspaceStore["decideStagingItem"]>>>).value.applied_coding!;
    await store.deleteCoding("safe-proj", appliedCoding.coding_id);
    await store.retractCalibration("safe-proj", stg.staging_id);
    // Orphan quotation without origin_mark_id is cleaned up
    expect(store.listQuotations("safe-proj", sRev.meta.source_id)).toHaveLength(0);

    // Split c2 -> reviewed source with coding on c2 is flagged, unreviewed source is NOT flagged
    await store.upsertCoding("safe-proj", {
      source_id: sRev.meta.source_id, target: { kind: "whole_source" }, code_ids: [c2.code_id], memo: "keep",
    });
    await store.splitCode("safe-proj", { source_code_id: c2.code_id, new_names: ["B1", "B2"], as_children: true });
    const sumBeforeClear = store.getProjectSummary("safe-proj").sources;
    expect(sumBeforeClear.find((s) => s.source_id === sRev.meta.source_id)?.needs_drift_rereview).toBe(true);
    expect(sumBeforeClear.find((s) => s.source_id === sUnrev.meta.source_id)?.needs_drift_rereview).toBe(false);

    // Clearing needs_review + re-marking reviewed clears the drift flag
    await store.renameCode("safe-proj", c2.code_id, { needs_review: false });
    await store.updateSourceState("safe-proj", sRev.meta.source_id, { review_state: "reviewed" });
    const sumAfterClear = store.getProjectSummary("safe-proj").sources;
    expect(sumAfterClear.find((s) => s.source_id === sRev.meta.source_id)?.needs_drift_rereview).toBe(false);
  });

  it("supports lightweight QDA snapshots (save, semantic diff, safe auto-backup restore, and cherry-pick import with merge_conflict staging)", async () => {
    await store.initProject("QdaSnap", { slug: "qda-snap" });
    const s1 = await store.saveImportedSource({
      project_slug: "qda-snap", title: "Session 1", harness: "markdown",
      source_identity_kind: "content", blocks: makeBlocks("sn1"),
    });
    const s2 = await store.saveImportedSource({
      project_slug: "qda-snap", title: "Session 2", harness: "markdown",
      source_identity_kind: "content", blocks: makeBlocks("sn2", [{ content: "第二条快照测试轨迹的独立内容。" }]),
    });

    const cTheory = await store.addCode("qda-snap", { name: "理论张力" });
    const cTool = await store.addCode("qda-snap", { name: "工具误用" });
    const q1 = await store.upsertCoding("qda-snap", {
      source_id: s1.meta.source_id, target: { kind: "whole_source" },
      code_ids: [cTheory.code_id], memo: "V1 理论分析",
    });
    await store.upsertCoding("qda-snap", {
      source_id: s2.meta.source_id, target: { kind: "whole_source" },
      code_ids: [cTool.code_id], memo: "V1 工具问题",
    });

    // Save snapshot v1
    const snapV1 = await store.saveSnapshot("qda-snap", { name: "v1-initial", note: "First coding pass" });
    expect(snapV1.coding_count).toBe(2);
    expect(store.listSnapshots("qda-snap")).toHaveLength(1);

    // Diverge live workspace (v2): modify s1 coding, delete s2 coding, add new code
    const cCollab = await store.addCode("qda-snap", { name: "协作节奏" });
    await store.upsertCoding("qda-snap", {
      source_id: s1.meta.source_id, quotation_id: q1.quotation.quotation_id,
      code_ids: [cCollab.code_id], memo: "V2 改按协作视角标",
    });
    const s2Cod = store.listCodings("qda-snap", s2.meta.source_id)[0];
    await store.deleteCoding("qda-snap", s2Cod.coding_id);

    // Semantic diff from v1 -> current
    const diff = store.diffSnapshots("qda-snap", snapV1.snapshot_id, "current");
    expect(diff.codes.added.map((c) => c.name)).toEqual(["协作节奏"]);
    expect(diff.codings.modified).toBe(1);
    expect(diff.codings.removed).toBe(1);

    // Cherry-pick from v1 into live v2:
    // - s2 coding (no conflict) imports directly
    // - s1 coding (different code & memo on same quotation) stages as merge_conflict without overwriting v2!
    const imported = await store.importFromSnapshot("qda-snap", {
      snapshot_id: snapV1.snapshot_id,
      conflict_policy: "stage",
    });
    expect(imported.backup.auto).toBe(true);
    expect(imported.imported_codings).toBe(1);
    expect(imported.staged_conflicts).toBe(1);
    expect(store.listCodings("qda-snap", s2.meta.source_id)).toHaveLength(1);
    expect(store.listCodings("qda-snap", s1.meta.source_id)[0].memo).toBe("V2 改按协作视角标");
    const conflicts = store.listStagingItems("qda-snap", { source_id: s1.meta.source_id, status: "pending" });
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0].kind).toBe("merge_conflict");
    expect(conflicts[0].fields).toMatchObject({ incoming_memo: "V1 理论分析", existing_memo: "V2 改按协作视角标" });

    // Restore v1 -> automatically backs up current state and restores v1 cleanly
    const restored = await store.restoreSnapshot("qda-snap", snapV1.snapshot_id);
    expect(restored.backup.auto).toBe(true);
    expect(store.listCodings("qda-snap", s1.meta.source_id)[0].memo).toBe("V1 理论分析");
    expect(store.listStagingItems("qda-snap")).toHaveLength(0);
  });

  it("handles Chinese snapshot names, full merge_conflict adoption, scoped --codes import, and duplicate text spans", async () => {
    await store.initProject("QdaSnapEdge", { slug: "qda-snap-edge" });
    const src = await store.saveImportedSource({
      project_slug: "qda-snap-edge",
      title: "Dup Span Session",
      harness: "markdown",
      source_identity_kind: "content",
      blocks: makeBlocks("edge1", [
        {
          block_id: "edge1-b2",
          content: "第一处强调结构约束带来的限制，第二处反思结构约束在协作中的作用。",
        },
      ]),
    });

    const cA = await store.addCode("qda-snap-edge", { name: "Code A" });
    const cB = await store.addCode("qda-snap-edge", { name: "Code B" });
    const cC = await store.addCode("qda-snap-edge", { name: "Code C" });

    // Two duplicate phrases in the same block with different prefix/suffix
    const first = await store.upsertCoding("qda-snap-edge", {
      source_id: src.meta.source_id,
      target: {
        kind: "text_span",
        block_id: "edge1-b2",
        exact: "结构约束",
        prefix: "第一处强调",
        suffix: "带来的限制",
        occurrence: 0,
      },
      code_ids: [cA.code_id, cB.code_id],
      memo: "旧备忘",
    });
    const second = await store.upsertCoding("qda-snap-edge", {
      source_id: src.meta.source_id,
      target: {
        kind: "text_span",
        block_id: "edge1-b2",
        exact: "结构约束",
        prefix: "第二处反思",
        suffix: "在协作中的作用",
        occurrence: 1,
      },
      code_ids: [cA.code_id, cB.code_id],
      memo: "第二处原备忘",
    });

    // 1. Chinese snapshot name produces ASCII-safe snapshot_id while keeping Chinese display name
    const zhSnap = await store.saveSnapshot("qda-snap-edge", { name: "初步编码" });
    expect(zhSnap.name).toBe("初步编码");
    expect(zhSnap.snapshot_id).toMatch(/^[a-zA-Z0-9_-]+$/);
    expect(store.listSnapshots("qda-snap-edge").some((s) => s.snapshot_id === zhSnap.snapshot_id)).toBe(true);

    // 2. Scoped --codes import when both snapshot and live have [A, B] -> no false conflict & out-of-scope B preserved
    const scopedSame = await store.importFromSnapshot("qda-snap-edge", {
      snapshot_id: zhSnap.snapshot_id,
      code_ids: [cA.code_id],
      conflict_policy: "stage",
    });
    expect(scopedSame.skipped_identical).toBe(2);
    expect(scopedSame.staged_conflicts).toBe(0);

    // Modify second quotation to drop A (keep only B), then scoped overwrite for A -> B must stay intact!
    await store.upsertCoding("qda-snap-edge", {
      source_id: src.meta.source_id,
      quotation_id: second.quotation.quotation_id,
      code_ids: [cB.code_id],
      memo: "第二处新备忘",
    });
    const scopedOverwrite = await store.importFromSnapshot("qda-snap-edge", {
      snapshot_id: zhSnap.snapshot_id,
      code_ids: [cA.code_id],
      conflict_policy: "overwrite",
    });
    expect(scopedOverwrite.overwritten_codings).toBe(1);
    const secondAfterScoped = store
      .listCodings("qda-snap-edge", src.meta.source_id)
      .find((c) => c.quotation_id === second.quotation.quotation_id)!;
    expect(new Set(secondAfterScoped.code_ids)).toEqual(new Set([cA.code_id, cB.code_id]));
    expect(secondAfterScoped.memo).toBe("第二处新备忘");

    // 3. Duplicate text spans with different prefix/suffix: delete first quotation, import snapshot -> restores first without touching second
    await store.deleteCoding("qda-snap-edge", first.coding.coding_id);
    expect(store.listQuotations("qda-snap-edge", src.meta.source_id)).toHaveLength(1);
    const restoredDup = await store.importFromSnapshot("qda-snap-edge", {
      snapshot_id: zhSnap.snapshot_id,
      conflict_policy: "skip",
    });
    expect(restoredDup.imported_codings).toBe(1);
    expect(store.listQuotations("qda-snap-edge", src.meta.source_id)).toHaveLength(2);
    const secondAfterDupImport = store
      .listCodings("qda-snap-edge", src.meta.source_id)
      .find((c) => c.quotation_id === second.quotation.quotation_id)!;
    expect(secondAfterDupImport.memo).toBe("第二处新备忘");

    // 4. Full merge_conflict adoption: snapshot has [A, B] + "旧备忘", live has [C] + "新备忘"
    await store.upsertCoding("qda-snap-edge", {
      source_id: src.meta.source_id,
      quotation_id: first.quotation.quotation_id,
      code_ids: [cC.code_id],
      memo: "新备忘",
    });
    const staged = await store.importFromSnapshot("qda-snap-edge", {
      snapshot_id: zhSnap.snapshot_id,
      conflict_policy: "stage",
    });
    expect(staged.staged_conflicts).toBeGreaterThanOrEqual(1);
    const conflictForFirst = store
      .listStagingItems("qda-snap-edge", { source_id: src.meta.source_id, status: "pending" })
      .find((item) => item.kind === "merge_conflict" && item.target && "quotation_id" in item.target && item.target.quotation_id === first.quotation.quotation_id)!;
    expect(conflictForFirst).toBeDefined();

    const approved = await store.decideStagingItem("qda-snap-edge", conflictForFirst.staging_id, {
      action: "approve",
    });
    expect(new Set(approved.applied_coding?.code_ids)).toEqual(new Set([cA.code_id, cB.code_id]));
    expect(approved.applied_coding?.memo).toBe("旧备忘");
    expect(approved.previous_coding?.code_ids).toEqual([cC.code_id]);
    expect(approved.previous_coding?.memo).toBe("新备忘");
  });

  it("reanchors cross-paragraph, cross-heading, and cross-list-item Markdown selections without fallback warnings", () => {
    const raw = "## 第一节\n\n第一段结尾。\n\n- 列表一\n    - 缩进子列表二\n- 列表三\n";
    const crossList = reanchorTextSpan(raw, {
      kind: "text_span",
      block_id: "b1",
      exact: "第一段结尾。列表一缩进子列表二列表三",
      prefix: "第一节",
      suffix: "",
      occurrence: 0,
    });
    expect(crossList.matched).toBe(true);
    expect(raw.slice(crossList.start_offset, crossList.end_offset)).toContain("列表三");

    const crossHeading = reanchorTextSpan(raw, {
      kind: "text_span",
      block_id: "b1",
      exact: "第一节第一段结尾。",
      prefix: "",
      suffix: "列表一",
      occurrence: 0,
    });
    expect(crossHeading.matched).toBe(true);
    expect(raw.slice(crossHeading.start_offset, crossHeading.end_offset)).toContain("第一段结尾");

    const withFence = "前文说明。\n\n```ts\nconst x = 1;\n```\n\n后文结论。\n";
    const crossFence = reanchorTextSpan(withFence, {
      kind: "text_span",
      block_id: "b1",
      exact: "前文说明。const x = 1;后文结论。",
      prefix: "",
      suffix: "",
      occurrence: 0,
    });
    expect(crossFence.matched).toBe(true);
    expect(withFence.slice(crossFence.start_offset, crossFence.end_offset)).toContain("后文结论");
  });

  it("supports Zotero-style multi_span cross-block coding, outline projection, split/undo, and HTML export", async () => {
    await store.initProject("MultiSpan Proj", { slug: "ms-proj" });
    const blocks = makeBlocks("ms");
    const saved = await store.saveImportedSource({
      project_slug: "ms-proj",
      title: "Cross-block Conversation",
      harness: "codex",
      source_identity_kind: "native",
      native_session_id: "ms_sess_1",
      blocks,
    });
    const code = await store.addCode("ms-proj", { name: "跨块论证", color: "#466a94" });

    // Reject < 2 segments or non-ascending block order
    await expect(
      store.upsertCoding("ms-proj", {
        source_id: saved.meta.source_id,
        target: {
          kind: "multi_span",
          segments: [buildTextSpanAnchor(blocks[0].content, 0, 5, blocks[0].block_id)],
        },
        code_ids: [code.code_id],
      }),
    ).rejects.toThrow();
    await expect(
      store.upsertCoding("ms-proj", {
        source_id: saved.meta.source_id,
        target: {
          kind: "multi_span",
          segments: [
            buildTextSpanAnchor(blocks[4].content, 0, 6, blocks[4].block_id),
            buildTextSpanAnchor(blocks[0].content, 0, 6, blocks[0].block_id),
          ],
        },
        code_ids: [code.code_id],
      }),
    ).rejects.toThrow();

    // Valid 2-segment cross-block multi_span (turn 1 -> turn 2 message)
    const seg1 = buildTextSpanAnchor(blocks[0].content, 3, 12, blocks[0].block_id);
    const seg2 = buildTextSpanAnchor(blocks[4].content, 0, 10, blocks[4].block_id);
    const created = await store.upsertCoding("ms-proj", {
      source_id: saved.meta.source_id,
      target: { kind: "multi_span", segments: [seg1, seg2] },
      code_ids: [code.code_id],
      memo: "跨越两轮的完整论证",
    });

    const detail = store.getSourceDetail("ms-proj", saved.meta.source_id);
    expect(detail.quotations).toHaveLength(1);
    expect(detail.quotations[0].anchor.matched).toBe(true);
    expect(detail.quotations[0].segment_anchors).toHaveLength(2);
    expect(detail.quotations[0].segment_anchors!.every((a) => a.matched)).toBe(true);
    // Outline projects color onto BOTH touched turns
    expect(detail.turn_outline.find((t) => t.turn_idx === 1)?.code_colors).toContain("#466a94");
    expect(detail.turn_outline.find((t) => t.turn_idx === 2)?.code_colors).toContain("#466a94");

    // HTML export highlights both segments with a single note card (no duplicate memo)
    const html = exportProjectHtml(store, "ms-proj");
    expect(html.match(/跨越两轮的完整论证/g)?.length).toBe(1);
    expect(html).toContain(seg1.exact);
    expect(html).toContain(seg2.exact);

    // Split multi_span at second segment boundary -> auto-downgrades both halves to text_span
    const split = await store.splitQuotation("ms-proj", created.quotation.quotation_id, {
      split_before_block_id: blocks[4].block_id,
      coding_policy: "duplicate",
    });
    expect(split.left.target.kind).toBe("text_span");
    expect(split.right.target.kind).toBe("text_span");
    expect(store.listQuotations("ms-proj", saved.meta.source_id)).toHaveLength(2);

    // Undo split restores original multi_span cleanly
    await store.undoSplitQuotation("ms-proj", split.undo_record);
    const afterUndo = store.listQuotations("ms-proj", saved.meta.source_id);
    expect(afterUndo).toHaveLength(1);
    expect(afterUndo[0].target.kind).toBe("multi_span");
  });

  it("performs snapshot-safe Fork & Migrate across chunk boundaries, rewrites Memo links, and supports lossless rollback", async () => {
    await store.initProject("Migrate Proj", { slug: "mig-proj" });
    const partA = "第一段开头讨论了结构性约束的形成机制，并且引出了跨段的关键论点前半句。";
    const partB = "关键论点后半句在这里继续展开，最后总结了田野观察中的核心反例。";
    const fullText = `${partA}\n\n${partB}\n`;
    const oldSrc = await store.saveImportedSource({
      project_slug: "mig-proj",
      title: "单块旧笔记",
      harness: "markdown",
      content_kind: "document",
      source_identity_kind: "content",
      raw_ref: { path: "note.md" },
      blocks: [
        {
          block_id: "line-1",
          turn_idx: 1,
          kind: "message",
          role: "user",
          content: fullText,
        },
      ],
    });
    const oldBlocksPath = path.join(dataRoot, "projects", "mig-proj", "sources", oldSrc.meta.source_id, "blocks.jsonl");
    const oldBlocksSnapshotBytes = fs.readFileSync(oldBlocksPath, "utf8");

    const code = await store.addCode("mig-proj", { name: "跨段切分检验", color: "#3f7d52" });
    // Quote 1 intentionally crosses the future cut between partA and partB!
    const crossStart = fullText.indexOf("关键论点前半句");
    const crossEnd = fullText.indexOf("在这里继续展开") + "在这里继续展开".length;
    const q1 = await store.upsertCoding("mig-proj", {
      source_id: oldSrc.meta.source_id,
      target: buildTextSpanAnchor(fullText, crossStart, crossEnd, "line-1"),
      code_ids: [code.code_id],
      memo: "跨新边界的片段",
    });
    // Quote 2 stays strictly inside partB
    const q2Start = fullText.indexOf("核心反例");
    const q2 = await store.upsertCoding("mig-proj", {
      source_id: oldSrc.meta.source_id,
      target: buildTextSpanAnchor(fullText, q2Start, q2Start + 4, "line-1"),
      code_ids: [code.code_id],
      memo: "段内片段",
    });
    await store.upsertExemplar("mig-proj", {
      code_id: code.code_id,
      quotation_id: q1.quotation.quotation_id,
      role: "typical",
      rationale: "典型跨段案例",
    });
    const memo = await store.createMemo("mig-proj", {
      scope: "code",
      code_id: code.code_id,
      title: "边界演进 Memo",
      markdown: `核心证据见 [[quote:${q1.quotation.quotation_id}]] 与 [[quote:${q2.quotation.quotation_id}]]。`,
    });

    // Fork & Migrate into 2 blocks with the cut right through Quote 1
    const migrated = await store.forkMigrateSourceBlocks("mig-proj", oldSrc.meta.source_id, {
      blocks: [
        { block_id: "line-1", turn_idx: 1, kind: "message", role: "user", content: `${partA}\n\n` },
        { block_id: "line-3", turn_idx: 2, kind: "message", role: "user", content: `${partB}\n` },
      ],
    });
    expect(migrated.migration).toBeDefined();
    expect(migrated.migration!.old_source_id).toBe(oldSrc.meta.source_id);
    expect(migrated.migration!.new_block_count).toBe(2);
    expect(migrated.migration!.migrated_quotations).toBe(2);
    expect(migrated.migration!.migrated_multi_span).toBe(1);
    expect(migrated.migration!.unmatched_quotations).toBe(0);
    expect(migrated.migration!.migrated_codings).toBe(2);
    expect(migrated.migration!.migrated_exemplars).toBe(1);
    expect(migrated.migration!.updated_memos).toBe(1);
    expect(migrated.migration!.trashed_old_source).toBe(true);

    // Snapshot immutability invariant: old source blocks.jsonl was NEVER mutated!
    expect(fs.readFileSync(oldBlocksPath, "utf8")).toBe(oldBlocksSnapshotBytes);
    expect(store.getSourceMeta("mig-proj", oldSrc.meta.source_id).trashed_at).toBeTruthy();

    // New source has 1 multi_span (both segments matched) + 1 text_span (matched)
    const newDetail = store.getSourceDetail("mig-proj", migrated.meta.source_id);
    const msQuote = newDetail.quotations.find((q) => q.target.kind === "multi_span")!;
    expect(msQuote).toBeDefined();
    expect(msQuote.anchor.matched).toBe(true);
    expect(msQuote.segment_anchors?.every((a) => a.matched)).toBe(true);

    // Memo links were rewritten to new quotation IDs and resolve as active
    const updatedMemo = store.getMemo("mig-proj", memo.memo_id);
    expect(updatedMemo.markdown).not.toContain(q1.quotation.quotation_id);
    const links = store.resolveMemoLinks("mig-proj", updatedMemo.markdown);
    expect(links).toHaveLength(2);
    expect(links.every((l) => l.status === "active" && l.source_id === migrated.meta.source_id)).toBe(true);

    // Exemplar migrated to new source
    const activeEx = store.listExemplars("mig-proj", { code_id: code.code_id });
    expect(activeEx).toHaveLength(1);
    expect(activeEx[0].source_id).toBe(migrated.meta.source_id);

    // Roll back via the auto-created backup snapshot -> old source revives, new source trashes, Memo links restore!
    const rollbackRes = await store.restoreSnapshot("mig-proj", migrated.migration!.backup_snapshot_id);
    expect(rollbackRes.trashed_referenced_sources).toHaveLength(0);
    expect(store.getSourceMeta("mig-proj", oldSrc.meta.source_id).trashed_at ?? null).toBeNull();
    expect(store.getSourceMeta("mig-proj", migrated.meta.source_id).trashed_at).toBeTruthy();
    expect(store.listSourceMetas("mig-proj").map((s) => s.source_id)).toEqual([oldSrc.meta.source_id]);
    expect(store.listCodings("mig-proj", oldSrc.meta.source_id)).toHaveLength(2);
    const restoredMemo = store.getMemo("mig-proj", memo.memo_id);
    expect(restoredMemo.markdown).toContain(q1.quotation.quotation_id);

    // Also test saveImportedSource with update_policy: "fork_migrate" when text was deleted -> unmatched graceful fallback
    const diverged = await store.saveImportedSource({
      project_slug: "mig-proj",
      title: "单块旧笔记",
      harness: "markdown",
      content_kind: "document",
      source_identity_kind: "content",
      target_source_id: oldSrc.meta.source_id,
      update_policy: "fork_migrate",
      raw_ref: { path: "note.md" },
      blocks: [
        { block_id: "line-1", turn_idx: 1, kind: "message", role: "user", content: "完全重写的新内容，只保留了核心反例四个字。\n" },
      ],
    });
    expect(diverged.migration!.migrated_quotations).toBe(2);
    expect(diverged.migration!.unmatched_quotations).toBe(1);
    const divDetail = store.getSourceDetail("mig-proj", diverged.meta.source_id);
    expect(divDetail.quotations.filter((q) => !q.anchor.matched)).toHaveLength(1);
    expect(divDetail.quotations.filter((q) => q.anchor.matched)).toHaveLength(1);
  });

  it("handles Codex review regressions: duplicate split spans, partial multi_span unmatch, block_range edges, mark tombstones, snapshot target diff, fenced # comments, and stale split undo", async () => {
    // P2-4: fenced code block with `# comment` is NOT stripped as a Markdown heading
    const pyMd = "Intro text.\n\n```python\n# comment\nx = 1\n```\n\nOutro text.\n";
    const pyAnchor = reanchorTextSpan(pyMd, {
      kind: "text_span",
      block_id: "b1",
      exact: "Intro text.# commentx = 1Outro text.",
      prefix: "",
      suffix: "",
      occurrence: 0,
    });
    expect(pyAnchor.matched).toBe(true);
    expect(pyMd.slice(pyAnchor.start_offset, pyAnchor.end_offset)).toContain("# comment");

    await store.initProject("Codex Regressions", { slug: "codex-reg" });
    const code = await store.addCode("codex-reg", { name: "回归验证", color: "#556e8c" });

    // P1-2: Duplicate sentence where occurrence #1 is split across new blocks and occurrence #2 stays intact in one block
    const dupSentence = "重复的论点前半段加上重复的论点后半段";
    const dupRaw = `甲段上下文：${dupSentence}。甲段收尾。\n\n乙段上下文：${dupSentence}。乙段收尾。\n`;
    const dupSrc = await store.saveImportedSource({
      project_slug: "codex-reg",
      title: "重复句测试",
      harness: "markdown",
      content_kind: "document",
      source_identity_kind: "content",
      raw_ref: { path: "/tmp/dup-note.md", original_path: "/tmp/dup-note.md" },
      blocks: [{ block_id: "b1", turn_idx: 1, kind: "message", role: "user", content: dupRaw }],
    });
    const firstPos = dupRaw.indexOf(dupSentence);
    await store.upsertCoding("codex-reg", {
      source_id: dupSrc.meta.source_id,
      target: buildTextSpanAnchor(dupRaw, firstPos, firstPos + dupSentence.length, "b1"),
      code_ids: [code.code_id],
      memo: "标的是第一处",
    });
    // Cut right inside occurrence #1 (pure re-segmentation)
    const cutAt = dupRaw.indexOf("加上");
    const dupMig = await store.forkMigrateSourceBlocks("codex-reg", dupSrc.meta.source_id, {
      blocks: [
        { block_id: "b1", turn_idx: 1, kind: "message", role: "user", content: dupRaw.slice(0, cutAt) },
        { block_id: "b2", turn_idx: 2, kind: "message", role: "user", content: dupRaw.slice(cutAt) },
      ],
    });
    expect(dupMig.migration!.unmatched_quotations).toBe(0);
    const dupDetail = store.getSourceDetail("codex-reg", dupMig.meta.source_id);
    expect(dupDetail.quotations[0].target.kind).toBe("multi_span");
    if (dupDetail.quotations[0].target.kind === "multi_span") {
      expect(dupDetail.quotations[0].target.segments.map((s) => s.block_id)).toEqual(["b1", "b2"]);
    }
    // Also verify edited text (not pure re-seg): context still prefers split occurrence #1 over intact occurrence #2
    const editedDup = await store.saveImportedSource({
      project_slug: "codex-reg",
      title: "重复句测试",
      harness: "markdown",
      content_kind: "document",
      source_identity_kind: "content",
      raw_ref: { path: "/tmp/dup-note.md", original_path: "/tmp/dup-note.md" },
      update_policy: "fork_migrate", // P2-3: no target_source_id -> resolves via original_path!
      blocks: [
        { block_id: "b1", turn_idx: 1, kind: "message", role: "user", content: dupRaw.slice(0, cutAt) },
        { block_id: "b2", turn_idx: 2, kind: "message", role: "user", content: dupRaw.slice(cutAt) + "\n追加编辑。" },
      ],
    });
    expect(editedDup.migration).toBeDefined();
    expect(editedDup.migration!.unmatched_quotations).toBe(0);
    const editedDetail = store.getSourceDetail("codex-reg", editedDup.meta.source_id);
    expect(editedDetail.quotations[0].target.kind).toBe("multi_span");

    // P2-3: explicit fork_migrate with no matching source throws NOT_FOUND instead of silent blank create
    await expect(
      store.saveImportedSource({
        project_slug: "codex-reg",
        title: "未知文件",
        harness: "markdown",
        content_kind: "document",
        source_identity_kind: "content",
        raw_ref: { path: "/tmp/never-imported.md" },
        update_policy: "fork_migrate",
        blocks: [{ block_id: "b1", turn_idx: 1, kind: "message", role: "user", content: "全新文件" }],
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });

    // P1-3: multi_span partial unmatch (deleted A + live B into 1 block) keeps B intact and flags unmatched;
    // AND non-contiguous matched segments with newly inserted text between them do NOT swallow the inserted text
    const msSrc = await store.saveImportedSource({
      project_slug: "codex-reg",
      title: "多段碰撞测试",
      harness: "markdown",
      content_kind: "document",
      source_identity_kind: "content",
      blocks: [
        { block_id: "b1", turn_idx: 1, kind: "message", role: "user", content: "证据A内容在这里。" },
        { block_id: "b2", turn_idx: 2, kind: "message", role: "user", content: "证据B内容在这里。" },
      ],
    });
    await store.upsertCoding("codex-reg", {
      source_id: msSrc.meta.source_id,
      target: {
        kind: "multi_span",
        segments: [
          buildTextSpanAnchor("证据A内容在这里。", 0, 5, "b1"),
          buildTextSpanAnchor("证据B内容在这里。", 0, 5, "b2"),
        ],
      },
      code_ids: [code.code_id],
    });
    const partialMig = await store.forkMigrateSourceBlocks("codex-reg", msSrc.meta.source_id, {
      blocks: [{ block_id: "b1", turn_idx: 1, kind: "message", role: "user", content: "只剩下证据B内容在这里。" }],
      trash_old_source: false,
    });
    expect(partialMig.migration!.unmatched_quotations).toBe(1);
    const partialDetail = store.getSourceDetail("codex-reg", partialMig.meta.source_id);
    expect(partialDetail.quotations[0].target.kind).toBe("text_span");
    if (partialDetail.quotations[0].target.kind === "text_span") {
      expect(partialDetail.quotations[0].target.exact).toBe("证据B内容");
    }
    expect(partialDetail.quotations[0].anchor.matched).toBe(false);
    const evidence = partialDetail.quotations[0].evidence;
    expect(evidence).toMatchObject({
      matched: false, missing_excerpts: ["证据A内容"], located_segments: [{ block_id: "b1" }],
    });
    const html = exportProjectHtml(store, "codex-reg", { source_ids: [partialMig.meta.source_id] });
    const exported = JSON.parse(/<script type="application\/json" id="tracecraft-data">([^<]+)<\/script>/.exec(html)![1]).sources[0];
    expect(exported.quotations[0].evidence).toEqual(evidence);
    expect(exported.quotations[0].anchor.matched).toBe(false);
    expect(exported.blocks[0].label).toBe("§1");
    expect(html).toContain("Partially located — needs review");


    const insertedMig = await store.forkMigrateSourceBlocks("codex-reg", msSrc.meta.source_id, {
      blocks: [
        {
          block_id: "b1",
          turn_idx: 1,
          kind: "message",
          role: "user",
          content: "证据A内容在这里。中间插入了一整段全新无关文字。证据B内容在这里。",
        },
      ],
    });
    expect(insertedMig.migration!.unmatched_quotations).toBe(0);
    const insertedDetail = store.getSourceDetail("codex-reg", insertedMig.meta.source_id);
    expect(insertedDetail.quotations[0].target).toMatchObject({
      kind: "multi_span", segments: [{ block_id: "b1", exact: "证据A内容" }, { block_id: "b1", exact: "证据B内容" }],
    });
    const located = insertedDetail.quotations[0].evidence!;
    expect(located.completeness).toBe("complete");
    expect(located.located_segments.map(seg => insertedDetail.blocks[0].content.slice(seg.start_offset, seg.end_offset)))
      .toEqual(["证据A内容", "证据B内容"]);

    // P1-4: block_range spans full split range [b2..b3] and never upgrades unmatched block_range to whole_source
    const brSrc = await store.saveImportedSource({
      project_slug: "codex-reg",
      title: "块范围迁移测试",
      harness: "markdown",
      content_kind: "document",
      source_identity_kind: "content",
      blocks: [
        { block_id: "b1", turn_idx: 1, kind: "message", role: "user", content: "首段引导。" },
        {
          block_id: "b2",
          turn_idx: 2,
          kind: "message",
          role: "user",
          content: "中段开头" + "甲".repeat(140) + "中段后半" + "乙".repeat(140) + "中段结尾。",
        },
        { block_id: "b3", turn_idx: 3, kind: "message", role: "user", content: "尾段总结。" },
      ],
    });
    await store.upsertCoding("codex-reg", {
      source_id: brSrc.meta.source_id,
      target: { kind: "block_range", start_block_id: "b2", end_block_id: "b2" },
      code_ids: [code.code_id],
    });
    const brMig = await store.forkMigrateSourceBlocks("codex-reg", brSrc.meta.source_id, {
      blocks: [
        { block_id: "b1", turn_idx: 1, kind: "message", role: "user", content: "首段引导。" },
        { block_id: "b2a", turn_idx: 2, kind: "message", role: "user", content: "中段开头" + "甲".repeat(140) },
        { block_id: "b2b", turn_idx: 3, kind: "message", role: "user", content: "中段后半" + "乙".repeat(140) + "中段结尾。" },
        { block_id: "b3", turn_idx: 4, kind: "message", role: "user", content: "尾段总结。" },
      ],
      trash_old_source: false,
    });
    expect(brMig.migration!.unmatched_quotations).toBe(0);
    const brDetail = store.getSourceDetail("codex-reg", brMig.meta.source_id);
    expect(brDetail.quotations[0].target).toEqual({ kind: "block_range", start_block_id: "b2a", end_block_id: "b2b" });

    const brLost = await store.forkMigrateSourceBlocks("codex-reg", brSrc.meta.source_id, {
      blocks: [{ block_id: "x1", turn_idx: 1, kind: "message", role: "user", content: "全部改写毫无保留。" }],
    });
    expect(brLost.migration!.unmatched_quotations).toBe(1);
    const brLostDetail = store.getSourceDetail("codex-reg", brLost.meta.source_id);
    expect(brLostDetail.quotations[0].target.kind).toBe("block_range");
    expect(brLostDetail.quotations[0].anchor.matched).toBe(false);

    // P2-1: snapshot cherry-pick import detects target-only diff on multi_span (overwrite + stage/approve)
    const snapSrc = await store.saveImportedSource({
      project_slug: "codex-reg",
      title: "快照目标差异",
      harness: "codex",
      source_identity_kind: "native",
      native_session_id: "snap-target-1",
      blocks: [
        { block_id: "s1", turn_idx: 1, kind: "message", role: "user", content: "第一段话。" },
        { block_id: "s2", turn_idx: 2, kind: "message", role: "assistant", content: "第二段话。" },
        { block_id: "s3", turn_idx: 3, kind: "message", role: "user", content: "第三段话。" },
      ],
    });
    const threeSegTarget = {
      kind: "multi_span" as const,
      segments: [
        buildTextSpanAnchor("第一段话。", 0, 4, "s1"),
        buildTextSpanAnchor("第二段话。", 0, 4, "s2"),
        buildTextSpanAnchor("第三段话。", 0, 4, "s3"),
      ],
    };
    const twoSegTarget = {
      kind: "multi_span" as const,
      segments: threeSegTarget.segments.slice(0, 2),
    };
    const snapCod = await store.upsertCoding("codex-reg", {
      source_id: snapSrc.meta.source_id,
      target: threeSegTarget,
      code_ids: [code.code_id],
      memo: "原三段",
    });
    const snap3 = await store.saveSnapshot("codex-reg", { name: "three-segs" });
    await store.updateQuotationTarget("codex-reg", snapCod.quotation.quotation_id, twoSegTarget);

    // Stage conflict surfaces incoming_target and approval restores 3 segments
    const stagedImp = await store.importFromSnapshot("codex-reg", {
      snapshot_id: snap3.snapshot_id,
      source_ids: [snapSrc.meta.source_id],
      conflict_policy: "stage",
    });
    expect(stagedImp.staged_conflicts).toBe(1);
    expect(stagedImp.skipped_identical).toBe(0);
    const pendingStg = store.listStagingItems("codex-reg", { source_id: snapSrc.meta.source_id, status: "pending" });
    await store.decideStagingItem("codex-reg", pendingStg[0].staging_id, { action: "approve" });
    expect(store.listQuotations("codex-reg", snapSrc.meta.source_id)[0].target).toEqual(threeSegTarget);

    // Trim again and verify overwrite also restores 3 segments
    await store.updateQuotationTarget("codex-reg", snapCod.quotation.quotation_id, twoSegTarget);
    const overwriteImp = await store.importFromSnapshot("codex-reg", {
      snapshot_id: snap3.snapshot_id,
      source_ids: [snapSrc.meta.source_id],
      conflict_policy: "overwrite",
    });
    expect(overwriteImp.overwritten_codings).toBe(1);
    expect(overwriteImp.skipped_identical).toBe(0);
    expect(store.listQuotations("codex-reg", snapSrc.meta.source_id)[0].target).toEqual(threeSegTarget);

    // P2-2: Fork & Migrate carries imported-marks ledger tombstones so excluded Alt Theory marks never resurrect
    const snapBeforeMarks = await store.saveSnapshot("codex-reg", { name: "before-marks" });
    const impMarks1 = await store.importMarksBatch("codex-reg", snapSrc.meta.source_id, [
      {
        origin_mark_id: "mark_excluded_1",
        target: buildTextSpanAnchor("第一段话。", 0, 4, "s1"),
        tags: [],
        memo: "外部书签",
      },
    ]);
    expect(impMarks1).toBe(1);
    await store.restoreSnapshot("codex-reg", snapBeforeMarks.snapshot_id);
    // Re-importing on old source is blocked by ledger (0 imported)
    const impMarks2 = await store.importMarksBatch("codex-reg", snapSrc.meta.source_id, [
      {
        origin_mark_id: "mark_excluded_1",
        target: buildTextSpanAnchor("第一段话。", 0, 4, "s1"),
        tags: [],
        memo: "外部书签",
      },
    ]);
    expect(impMarks2).toBe(0);
    const markMig = await store.forkMigrateSourceBlocks("codex-reg", snapSrc.meta.source_id, {
      blocks: [
        { block_id: "s1", turn_idx: 1, kind: "message", role: "user", content: "第一段话。修订版。" },
        { block_id: "s2", turn_idx: 2, kind: "message", role: "assistant", content: "第二段话。" },
      ],
    });
    const impMarksAfterMig = await store.importMarksBatch("codex-reg", markMig.meta.source_id, [
      {
        origin_mark_id: "mark_excluded_1",
        target: buildTextSpanAnchor("第一段话。修订版。", 0, 4, "s1"),
        tags: [],
        memo: "外部书签",
      },
    ]);
    expect(impMarksAfterMig).toBe(0);

    // P2-5: undoSplitQuotation rejects stale undo with CONFLICT when right half got a Key Case or new Coding
    const spQuot = await store.upsertCoding("codex-reg", {
      source_id: markMig.meta.source_id,
      target: buildTextSpanAnchor("第一段话。修订版。", 0, 9, "s1"),
      code_ids: [code.code_id],
    });
    const spRes = await store.splitQuotation("codex-reg", spQuot.quotation.quotation_id, {
      split_offset: 5,
      coding_policy: "keep_left",
    });
    await store.upsertExemplar("codex-reg", {
      code_id: code.code_id,
      quotation_id: spRes.right.quotation_id,
      role: "typical",
      rationale: "后续标记为典型案例",
    });
    await expect(store.undoSplitQuotation("codex-reg", spRes.undo_record)).rejects.toMatchObject({
      code: "CONFLICT",
    });

    // Round-2 Codex fixes regression checks:
    // 1) Restoring the safety backup of a migration rollback revives the migrated new source & re-trashes old source
    const rbSrc = await store.saveImportedSource({
      project_slug: "codex-reg",
      title: "回滚往返测试",
      harness: "markdown",
      content_kind: "document",
      source_identity_kind: "content",
      blocks: [
        { block_id: "r1", turn_idx: 1, kind: "message", role: "user", content: "导言部分内容。" },
        { block_id: "r2", turn_idx: 2, kind: "message", role: "user", content: "第二段独立论点。" },
      ],
    });
    // 2) Pure re-seg merging r1+r2 into one block narrows block_range(r2..r2) to text_span instead of absorbing r1!
    await store.upsertCoding("codex-reg", {
      source_id: rbSrc.meta.source_id,
      target: { kind: "block_range", start_block_id: "r2", end_block_id: "r2" },
      code_ids: [code.code_id],
    });
    const mergedRes = await store.forkMigrateSourceBlocks("codex-reg", rbSrc.meta.source_id, {
      blocks: [{ block_id: "r1", turn_idx: 1, kind: "message", role: "user", content: "导言部分内容。第二段独立论点。" }],
    });
    const mergedDetail = store.getSourceDetail("codex-reg", mergedRes.meta.source_id);
    expect(mergedDetail.quotations[0].target.kind).toBe("text_span");
    if (mergedDetail.quotations[0].target.kind === "text_span") {
      expect(mergedDetail.quotations[0].target.exact).toBe("第二段独立论点。");
    }
    const rb1 = await store.restoreSnapshot("codex-reg", mergedRes.migration!.backup_snapshot_id);
    expect(store.getSourceMeta("codex-reg", rbSrc.meta.source_id).trashed_at ?? null).toBeNull();
    expect(store.getSourceMeta("codex-reg", mergedRes.meta.source_id).trashed_at).toBeTruthy();
    // Now restore the safety backup created by rb1 -> switches cleanly back to mergedRes!
    await store.restoreSnapshot("codex-reg", rb1.backup.snapshot_id);
    expect(store.getSourceMeta("codex-reg", mergedRes.meta.source_id).trashed_at ?? null).toBeNull();
    expect(store.getSourceMeta("codex-reg", rbSrc.meta.source_id).trashed_at).toBeTruthy();

    // 3) Second migration preserves unresolved migration_unmatched_segments from first migration
    const secondMig = await store.forkMigrateSourceBlocks("codex-reg", partialMig.meta.source_id, {
      blocks: [{ block_id: "b1", turn_idx: 1, kind: "message", role: "user", content: "只剩下证据B内容在这里。再次补充。" }],
    });
    expect(secondMig.migration!.unmatched_quotations).toBe(1);
    const secondDetail = store.getSourceDetail("codex-reg", secondMig.meta.source_id);
    expect(secondDetail.quotations[0].anchor.matched).toBe(false);
    expect(secondDetail.quotations[0].fields.migration_unmatched_segments).toContain("证据A内容");

    // 4) Blank-line edit + split across blocks on occurrence #1 still beats verbatim duplicate in appendix
    const appSentence = "核心命题第一句。核心命题第二句。";
    const appRaw = `正文前导：${appSentence}正文收束。\n\n附录重复：${appSentence}附录收束。\n`;
    const appSrc = await store.saveImportedSource({
      project_slug: "codex-reg",
      title: "空行跨块重复句",
      harness: "markdown",
      content_kind: "document",
      source_identity_kind: "content",
      blocks: [{ block_id: "a1", turn_idx: 1, kind: "message", role: "user", content: appRaw }],
    });
    const appStart = appRaw.indexOf(appSentence);
    await store.upsertCoding("codex-reg", {
      source_id: appSrc.meta.source_id,
      target: buildTextSpanAnchor(appRaw, appStart, appStart + appSentence.length, "a1"),
      code_ids: [code.code_id],
    });
    const appMig = await store.forkMigrateSourceBlocks("codex-reg", appSrc.meta.source_id, {
      blocks: [
        { block_id: "a1", turn_idx: 1, kind: "message", role: "user", content: "正文前导：核心命题第一句。\n\n" },
        { block_id: "a2", turn_idx: 2, kind: "message", role: "user", content: "核心命题第二句。正文收束。\n\n" },
        { block_id: "a3", turn_idx: 3, kind: "message", role: "user", content: `附录重复：${appSentence}附录收束。\n` },
      ],
    });
    const appDetail = store.getSourceDetail("codex-reg", appMig.meta.source_id);
    expect(appDetail.quotations[0].target.kind).toBe("multi_span");
    if (appDetail.quotations[0].target.kind === "multi_span") {
      expect(appDetail.quotations[0].target.segments.map((s) => s.block_id)).toEqual(["a1", "a2"]);
    }

    // 5) Editing left half coding after split causes undoSplitQuotation to throw CONFLICT
    const leftSp = await store.upsertCoding("codex-reg", {
      source_id: appMig.meta.source_id,
      target: buildTextSpanAnchor("核心命题第二句。正文收束。\n\n", 0, 12, "a2"),
      code_ids: [code.code_id],
      memo: "原始备注",
    });
    const leftSplitRes = await store.splitQuotation("codex-reg", leftSp.quotation.quotation_id, {
      split_offset: 6,
      coding_policy: "keep_left",
    });
    await store.upsertCoding("codex-reg", {
      source_id: appMig.meta.source_id,
      quotation_id: leftSplitRes.left.quotation_id,
      code_ids: [code.code_id],
      memo: "后来改过的左半段备注",
    });
    await expect(store.undoSplitQuotation("codex-reg", leftSplitRes.undo_record)).rejects.toMatchObject({
      code: "CONFLICT",
    });
  });
});
