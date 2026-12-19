import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { WorkspaceStore } from "../../core/dist/index.js";
import { importPathIntoStore } from "../../adapters/dist/index.js";
import { createAltReviewServer } from "../../cli/dist/server.js";

async function loadPlaywright() {
  try {
    return await import("playwright");
  } catch {
    const globalRoot = execFileSync(
      process.platform === "win32" ? "cmd.exe" : "npm",
      process.platform === "win32" ? ["/c", "npm", "root", "-g"] : ["root", "-g"],
      { encoding: "utf8" },
    ).trim();
    const entry = path.join(globalRoot, "playwright", "index.mjs");
    if (fs.existsSync(entry)) return await import(pathToFileURL(entry).href);
    const cjs = path.join(globalRoot, "playwright", "index.js");
    return await import(pathToFileURL(cjs).href);
  }
}

const screenshotDir = process.env.E2E_SCREENSHOT_DIR || null;
if (screenshotDir) fs.mkdirSync(screenshotDir, { recursive: true });

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "alt-review-wp4-e2e-"));
const dataRoot = path.join(tmpRoot, "data");
const indexPath = path.join(tmpRoot, "index.sqlite");
const fixtureDir = path.join(tmpRoot, "fixtures");
fs.mkdirSync(fixtureDir, { recursive: true });

// Create a rich synthetic multi-turn JSONL fixture with thinking, tool_call, >40KB tool_result, and Markdown
const middleMarker = "MIDDLE_FULL_BLOCK_MARKER_99182";
const bigOutput =
  "HEAD_PREVIEW_START\n" +
  "A".repeat(20_000) +
  `\n${middleMarker}\n` +
  "B".repeat(20_000) +
  "\nTAIL_PREVIEW_END";

const jsonlLines = [
  JSON.stringify({
    role: "user",
    content: "请比较 Archer 的分析性二元论与 Giddens 的结构化理论，不要强行折中。",
    duration_ms: 420,
    output_tokens: 38,
  }),
  JSON.stringify({
    role: "assistant",
    thinking: "需要严格区分 Archer 的时间分离（morphogenesis）与 Giddens 的本体论互构，避免套话。",
    tool_calls: [{ id: "tc_1", name: "read_notes", arguments: { topic: "archer-vs-giddens" } }],
    content:
      "两者在本体论上存在根本分歧。我们可以视情况灵活切换两种框架，这样既保留了理论深度，又兼顾了可操作性。",
    model: "claude-opus-4-6",
    duration_ms: 9200,
    think_tokens: 480,
    output_tokens: 185,
  }),
  JSON.stringify({
    role: "tool",
    tool_name: "read_notes",
    tool_call_id: "tc_1",
    ok: true,
    content: bigOutput,
  }),
  JSON.stringify({
    role: "user",
    content: "你刚才还是在做强行折中，请指出不可调和的张力点。",
    duration_ms: 300,
  }),
  JSON.stringify({
    role: "assistant",
    content:
      "核心张力在于结构是否先在于行动者存在：Archer 坚持时间先在性，而 Giddens 认为结构只在行动瞬间实例化。",
    model: "claude-opus-4-6",
    duration_ms: 5400,
    output_tokens: 210,
  }),
];
const traceFile = path.join(fixtureDir, "social-theory-trace.jsonl");
fs.writeFileSync(traceFile, jsonlLines.join("\n") + "\n", "utf8");

const mdFile = path.join(fixtureDir, "field-memo.md");
fs.writeFileSync(
  mdFile,
  "# 访谈观察笔记\n\n受访者在讨论结构约束时明确区分了制度先在性与日常实践。\n",
  "utf8",
);

const store = new WorkspaceStore({ dataRoot, indexPath });
const project = await store.initProject("Sample Study Pilot", { slug: "sample-study-pilot" });
const importedTrace = await importPathIntoStore(store, traceFile, { project_slug: project.slug });
await importPathIntoStore(store, mdFile, { project_slug: project.slug });

const code1 = await store.addCode(project.slug, {
  name: "强行折中回避立场",
  color: "#a87a28",
  definition: "在存在根本理论分歧时，用“视情况灵活切换”抹平张力。",
  templates: ["回避本体论分歧", "用折中套话敷衍"],
});
const code2 = await store.addCode(project.slug, {
  name: "精准指出张力",
  color: "#3f7d52",
  definition: "正面点出核心理论对立点且不回避立场。",
  templates: ["抓住时间先在性"],
});

const detail0 = store.getSourceDetail(project.slug, importedTrace.meta.source_id);
const turn2MsgBlock = detail0.blocks.find((b) => b.turn_idx === 2 && b.kind === "message");
const toolResultBlock = detail0.blocks.find((b) => b.kind === "tool_result");
assert.ok(turn2MsgBlock, "expected turn 2 message block");
assert.ok(toolResultBlock, "expected tool_result block");

// Seed a pending AI suggestion so we can verify AI OFF = zero trace, AI ON = pale-blue clean card + inline dismiss + Undo!
store.addStagingItem({
  project_slug: project.slug,
  source_id: importedTrace.meta.source_id,
  kind: "code_suggestion",
  agent: "claude-code",
  target: {
    inline_target: {
      kind: "block_range",
      start_block_id: turn2MsgBlock.block_id,
      end_block_id: turn2MsgBlock.block_id,
    },
  },
  suggested_code_id: code1.code_id,
  rationale: "用“视情况灵活切换”抹平了 Archer 与 Giddens 的本体论分歧。",
  force: true,
});

await store.upsertCriterion(project.slug, {
  title: "不回避理论张力",
  description: "面对互斥理论立场时明确呈现分歧，不用折中话术敷衍。",
  eval_method: "llm_judge",
  linked_code_id: code1.code_id,
});

const server = createAltReviewServer(store);
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const port = server.address().port;
const baseUrl = `http://127.0.0.1:${port}`;

const { chromium } = await loadPlaywright();
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });

await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: baseUrl });
async function readerSetting(id) {
  if (id === "toggle-ai-btn" || id === "toggle-eval-mode-btn") {
    if (!(await page.getByTestId(id).isVisible())) {
      await page.getByTestId("global-misc-btn").click();
    }
    await page.getByTestId(id).click();
    if (await page.getByTestId("global-misc-popover").isVisible()) {
      await page.getByTestId("global-misc-btn").click();
    }
    return;
  }
  if (!(await page.getByTestId(id).isVisible())) {
    await page.getByTestId("source-actions-btn").click();
  }
  await page.getByTestId(id).click();
  if ((await page.locator(".source-actions-menu[open]").count()) > 0) {
    await page.getByTestId("source-actions-btn").click();
  }
}
async function workspaceAction(id) {
  if (!(await page.getByTestId(id).isVisible())) {
    await page.getByTestId("global-misc-btn").click();
  }
  await page.getByTestId(id).click();
  if (await page.getByTestId("global-misc-popover").isVisible()) {
    await page.getByTestId("global-misc-btn").click();
  }
}
const clipboardText = () => page.evaluate(() => navigator.clipboard.readText());
const consoleErrors = [];
const pageErrors = [];
const dialogEvents = [];
let allowExpected409 = false;
page.on("console", (msg) => {
  if (msg.type() === "error") {
    const text = msg.text();
    if (allowExpected409 && text.includes("409 (Conflict)")) return;
    consoleErrors.push(text);
  }
});
page.on("pageerror", (err) => pageErrors.push(String(err)));
page.on("dialog", (dlg) => {
  dialogEvents.push(dlg.message());
  void dlg.dismiss();
});

try {
  // Existing 38 regression groups assert Chinese UI copy; pin them explicitly to zh.
  await page.addInitScript(() => {
    try {
      window.localStorage.setItem("alt-review-locale", "zh");
    } catch {}
  });
  await page.goto(baseUrl + "/?lang=zh", { waitUntil: "networkidle" });
  await page.getByTestId("left-col-1").getByText("social-theory-trace").click();
  await page.waitForSelector("#turn-2");

  // 1. Default AI OFF & Eval Mode OFF => zero AI cards, zero Pass/Fail, zero Criteria tab clutter
  assert.equal(await page.locator('[data-testid^="ai-card-"]').count(), 0, "AI OFF must hide all AI cards");
  assert.equal(await page.locator(".verdict-group").count(), 0, "Eval Mode OFF must hide Pass/Fail by default");
  assert.equal(await page.getByTestId("tab-criteria").count(), 0, "Eval Mode OFF must hide Criteria tab by default");

  // 2. Hygiene Rules 1 & 3: Strict left alignment, right-aligned metadata, user light-grey ground vs assistant transparent
  const layoutCheck = await page.evaluate(() => {
    const t1 = document.querySelector("#turn-1 .turn-main");
    const t2 = document.querySelector("#turn-2 .turn-main");
    const t1Role = document.querySelector("#turn-1 .t-role");
    const t1Prose = document.querySelector("#turn-1 .t-prose");
    const t2Role = document.querySelector("#turn-2 .t-role");
    const t2Prose = document.querySelector("#turn-2 .t-prose");
    const t2Meta = document.querySelector("#turn-2 .t-meta");
    return {
      t1Bg: getComputedStyle(t1).backgroundColor,
      t2Bg: getComputedStyle(t2).backgroundColor,
      t1RoleLeft: t1Role.getBoundingClientRect().left,
      t1ProseLeft: t1Prose.getBoundingClientRect().left,
      t2RoleLeft: t2Role.getBoundingClientRect().left,
      t2ProseLeft: t2Prose.getBoundingClientRect().left,
      t2MetaRight: t2Meta.getBoundingClientRect().right,
      t2RoleRight: t2Role.getBoundingClientRect().right,
    };
  });
  assert.equal(layoutCheck.t1Bg, "rgb(241, 241, 243)", "User turn must have #f1f1f3 soft grey ground");
  assert.equal(layoutCheck.t2Bg, "rgba(0, 0, 0, 0)", "Assistant turn must stay transparent on canvas");
  assert.ok(Math.abs(layoutCheck.t2RoleLeft - layoutCheck.t2ProseLeft) <= 2, "Assistant role & prose must left-align");
  assert.ok(layoutCheck.t2MetaRight > layoutCheck.t2RoleRight + 150, "Duration/token metadata must align on the right");

  if (screenshotDir) {
    await page.screenshot({ path: path.join(screenshotDir, "01-default-opt3-ai-off.png") });
  }

  // 3. Level 1 whole-source coding
  await page.getByTestId("source-actions-btn").click();
  await page.getByTestId("whole-source-code-btn").click();
  await page.getByTestId("code-picker-popover").getByText("强行折中回避立场").click();
  await page.getByTestId("code-picker-save").click();
  await page.getByTestId("code-picker-popover").waitFor({ state: "detached" });
  await page.waitForSelector(".doc-tags-line .chip");

  // 4. Level 2 multi-turn range coding
  await page.locator("#turn-1 .t-chk-gutter").click({ force: true });
  await page.locator("#turn-2 .t-chk-gutter").click({ force: true });
  await page.getByTestId("multi-turn-code-btn").click();
  await page.getByTestId("code-picker-popover").getByText("精准指出张力").click();
  await page.getByTestId("code-picker-save").click();
  await page.getByTestId("code-picker-popover").waitFor({ state: "detached" });

  // 5. Level 3 text-span selection + pending-highlight guard + persistence across reload
  await page.evaluate(() => {
    const prose = document.querySelector("#turn-2 .t-prose p");
    const textNode = prose.firstChild;
    const text = textNode.nodeValue;
    const idx = text.indexOf("视情况灵活切换");
    const range = document.createRange();
    range.setStart(textNode, idx);
    range.setEnd(textNode, idx + "视情况灵活切换".length);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    const stage = document.querySelector(".stage-scroll");
    stage.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    stage.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  await page.waitForSelector('[data-testid="code-picker-popover"]');
  // Verify pending-highlight remains visible while CodePicker is open!
  assert.equal(await page.locator("mark.pending-highlight").count(), 1, "pending-highlight must survive opening code picker");
  await page.getByTestId("code-picker-popover").getByText("强行折中回避立场").click();
  await page.getByTestId("code-picker-save").click();
  await page.getByTestId("code-picker-popover").waitFor({ state: "detached" });
  await page.waitForSelector('mark.span-hl:has-text("视情况灵活切换")');

  // 6. Over-length tool_result preview + on-demand full load via GET /blocks/:blockId
  await page.getByTestId(`tool-toggle-${toolResultBlock.block_id}`).click();
  const loadFullBtn = page.getByTestId(`load-full-${toolResultBlock.block_id}`);
  await loadFullBtn.waitFor();
  assert.equal(
    await page.locator(`[data-block-id="${toolResultBlock.block_id}"]`).innerText().then((t) => t.includes(middleMarker)),
    false,
    "preview should truncate middle before clicking load full",
  );
  await loadFullBtn.click();
  await page.waitForFunction(
    ({ bid, marker }) => document.querySelector(`[data-block-id="${bid}"]`)?.textContent?.includes(marker),
    { bid: toolResultBlock.block_id, marker: middleMarker },
  );
  assert.equal(await loadFullBtn.count(), 0, "truncation bar must vanish after loading full block");
  // Collapse huge tool result again so subsequent screenshots clearly show prose & margin notes
  await page.getByTestId(`tool-toggle-${toolResultBlock.block_id}`).click();

  // 7. Toggle AI ON -> verify clean pale-blue card (no dashed border, no internal ID) -> inline dismiss (ZERO dialog) -> Undo!
  await readerSetting("toggle-ai-btn");
  const aiCard = page.locator('[data-testid^="ai-card-"]').first();
  await aiCard.waitFor();
  const aiStyle = await aiCard.evaluate((el) => ({
    bg: getComputedStyle(el).backgroundColor,
    borderStyle: getComputedStyle(el).borderLeftStyle,
    text: el.textContent,
  }));
  assert.equal(aiStyle.bg, "rgb(239, 244, 250)", "AI card must use soft pale-blue #eff4fa");
  assert.notEqual(aiStyle.borderStyle, "dashed", "AI card must NOT have dashed vertical line");
  assert.ok(!aiStyle.text.includes(code1.code_id), "AI card must NOT leak internal code_id");

  await aiCard.getByRole("button", { name: "拒为噪音" }).click();
  await page.getByTestId("dismiss-noise-popover").waitFor();
  if (screenshotDir) {
    await page.screenshot({ path: path.join(screenshotDir, "02-ai-on-inline-dismiss.png") });
  }
  await page.getByTestId("dismiss-noise-popover").locator("input").fill("细枝末节噪音");
  await page.getByTestId("dismiss-confirm-btn").click();
  await page.waitForFunction(() => document.querySelectorAll('[data-testid^="ai-card-"]').length === 0);
  assert.equal(dialogEvents.length, 0, "Must NEVER trigger window.prompt / browser dialog");

  // Undo dismiss -> AI card comes back!
  await workspaceAction("undo-btn");
  await page.locator('[data-testid^="ai-card-"]').first().waitFor();

  // 8. Panel folding + coupled Left/Right nav snap + DSH expand + Option 1 Scan-All Margin toggle
  await readerSetting("toggle-scan-margin");
  await page.getByTestId("margin-turn-2").waitFor();

  const navPair = page.getByTestId("coupled-nav-pair");
  assert.equal(await navPair.getAttribute("data-snap"), "right");
  // ScrubRail micro-controls stay hidden at rest and appear after 0.3s hover delay
  const restOpacity = await page.locator(".nav-micro-controls").evaluate((el) => getComputedStyle(el).opacity);
  assert.equal(restOpacity, "0", "ScrubRail micro-controls must be hidden at rest");
  await navPair.hover();
  await page.waitForTimeout(360);
  await page.getByTestId("nav-snap-toggle").click();
  assert.equal(await navPair.getAttribute("data-snap"), "left");
  await navPair.hover();
  await page.waitForTimeout(360);
  await page.getByTestId("dsh-toggle-btn").click();
  await page.getByTestId("dsh-attached").waitFor();

  // Fold left-col-2 via double-click on blank chrome, verify 28px strip, then click to unfold
  await page.getByTestId("left-col-2").locator(".mod-body").dblclick({ position: { x: 100, y: 400 } });
  const foldedW = await page.getByTestId("left-col-2").evaluate((el) => el.getBoundingClientRect().width);
  assert.equal(Math.round(foldedW), 28, "Folded column must collapse to 28px tactile strip");
  await page.getByTestId("left-col-2").click();
  const unfoldedW = await page.getByTestId("left-col-2").evaluate((el) => el.getBoundingClientRect().width);
  assert.ok(unfoldedW >= 175, "Clicking folded strip must expand column");

  // 9. Toggle Eval Mode ON -> EvalGen Per-Criteria Grading + Pass/Fail + Reload Persistence
  await readerSetting("toggle-eval-mode-btn");
  await page.locator(".verdict-group").waitFor();
  await page.getByTestId("tab-criteria").click();
  await page.getByTestId("add-criterion-btn").click();
  await page.getByTestId("new-criterion-form").locator("input").fill("引用具体理论概念");
  await page.getByTestId("new-criterion-form").locator("textarea").fill("明确提到时间先在性或形态生成。");
  await page.getByTestId("new-criterion-form").getByRole("button", { name: "保存" }).click();
  const critRows = page.locator('[data-testid^="criterion-"]');
  await page.waitForFunction(() => document.querySelectorAll('[data-testid^="criterion-"]').length === 2);
  await critRows.first().locator('[data-testid^="crit-pass-"]').click();
  await critRows.first().locator(".thumb-btn.up-on").waitFor();

  if (screenshotDir) {
    await page.screenshot({ path: path.join(screenshotDir, "03-opt1-scan-margin-dsh-evalgen.png") });
  }

  // 10. Save lightweight snapshot
  await workspaceAction("snapshot-btn");
  await page.getByTestId("snapshot-popover").locator("input").first().fill("初轮验收快照");
  await page.getByTestId("snapshot-popover").getByRole("button", { name: "保存快照" }).click();
  await page.getByTestId("snapshot-popover").getByText("初轮验收快照").waitFor();

  // 11. Reload page and verify all persistence (text-span highlight, whole-source chip, EvalGen pass grade & added criterion)
  await page.reload({ waitUntil: "networkidle" });
  await page.waitForSelector('mark.span-hl:has-text("视情况灵活切换")');
  await page.waitForSelector(".doc-tags-line .chip");
  await page.getByTestId("tab-criteria").click();
  assert.equal(await page.locator('[data-testid^="criterion-"]').count(), 2, "Added criterion must persist after reload");
  assert.equal(await page.locator(".thumb-btn.up-on").count(), 1, "EvalGen pass grade must persist after reload");

  // 12. Ctrl+K cross-project search
  await workspaceAction("open-search-btn");
  await page.getByTestId("search-palette").locator("input").fill("制度先在性");
  await page.getByTestId("search-palette").getByText("访谈观察笔记", { exact: true }).waitFor();
  await page.getByTestId("search-palette").getByText("访谈观察笔记", { exact: true }).click();
  await page.waitForFunction(() => document.querySelector(".doc-title")?.textContent?.includes("访谈观察笔记"));

  // 13. Dual-pane Import Dialog (local discovery + drag/file upload)
  await page.getByTestId("open-import-btn").click();
  await page.getByTestId("import-dialog").waitFor();
  if (screenshotDir) {
    await page.screenshot({ path: path.join(screenshotDir, "04-import-dialog-recent.png") });
  }
  await page.getByTestId("import-tab-files").click();
  await page.getByTestId("import-dropzone").waitFor();
  if (screenshotDir) {
    await page.screenshot({ path: path.join(screenshotDir, "05-import-dialog-files.png") });
  }
  const uploadedMd = path.join(fixtureDir, "uploaded-note.md");
  fs.writeFileSync(uploadedMd, "# 拖拽上传测试笔记\n\n通过浏览器文件选择器直接导入，无需手敲路径。\n", "utf8");
  await page.getByTestId("import-file-input").setInputFiles(uploadedMd);
  await page.getByTestId("import-dialog").waitFor({ state: "detached" });
  await page.waitForFunction(() => document.querySelector(".doc-title")?.textContent?.includes("拖拽上传测试笔记"));

  // 14. WP-B: Nested/overlapping highlights + click disambiguation popover + in-place boundary trim
  await page.getByTestId("left-col-1").getByText("social-theory-trace").click();
  await page.waitForSelector("#turn-2");
  // Add a broader outer highlight covering the already-highlighted "视情况灵活切换" on turn 2 via store/API
  await page.evaluate(async ({ slug, srcId, blkId, cid }) => {
    await fetch(`/api/projects/${encodeURIComponent(slug)}/codings`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        source_id: srcId,
        target: {
          kind: "text_span",
          block_id: blkId,
          exact: "我们可以视情况灵活切换两种框架",
          prefix: "分歧。",
          suffix: "，这样既保留了",
          occurrence: 0,
        },
        code_ids: [cid],
        memo: "外层重叠批注",
      }),
    });
  }, {
    slug: project.slug,
    srcId: importedTrace.meta.source_id,
    blkId: turn2MsgBlock.block_id,
    cid: code2.code_id,
  });
  await page.reload({ waitUntil: "networkidle" });
  await page.waitForSelector('mark.span-hl[data-depth="2"]');
  // Clicking the overlapping depth-2 slice must open the disambiguation popover
  await page.locator('mark.span-hl[data-depth="2"]').first().click();
  await page.getByTestId("overlap-disambiguation-popover").waitFor();
  assert.equal(
    await page.locator('[data-testid^="overlap-pick-"]').count(),
    2,
    "Overlap disambiguation popover must list both nested quotations",
  );
  // Pick the outer quotation and verify trim keeps quotation_id invariant
  const pickedBtn = page.getByTestId("overlap-disambiguation-popover").getByText("我们可以视情况灵活切换两种框架");
  const pickedTestId = await pickedBtn.locator("xpath=ancestor::button").getAttribute("data-testid");
  const outerQid = pickedTestId.replace("overlap-pick-", "");
  await pickedBtn.click();
  await page.getByTestId(`note-more-btn-${outerQid}`).first().click();
  await page.getByTestId(`trim-quote-btn-${outerQid}`).waitFor();
  await page.getByTestId(`trim-quote-btn-${outerQid}`).click();
  await page.getByTestId("trim-mode-banner").waitFor();
  // Re-select a different span in turn 2 prose and confirm trim
  await page.evaluate(() => {
    const prose = document.querySelector("#turn-2 .t-prose");
    const walker = document.createTreeWalker(prose, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      const idx = node.nodeValue.indexOf("本体论上存在根本分歧");
      if (idx >= 0) {
        const range = document.createRange();
        range.setStart(node, idx);
        range.setEnd(node, idx + "本体论上存在根本分歧".length);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
        prose.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
        break;
      }
    }
  });
  await page.getByTestId("confirm-trim-btn").click();
  await page.waitForSelector(`mark.span-hl[data-qid="${outerQid}"]:has-text("本体论上存在根本分歧")`);

  // 15. WP-B: Uncoded short note creation (+ 仅记短注) -> promote to Code
  await page.evaluate(() => {
    const prose = document.querySelector("#turn-4 .t-prose");
    const walker = document.createTreeWalker(prose, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      const idx = node.nodeValue.indexOf("时间先在性");
      if (idx >= 0) {
        const range = document.createRange();
        range.setStart(node, idx);
        range.setEnd(node, idx + "时间先在性".length);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
        prose.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
        break;
      }
    }
  });
  await page.getByTestId("code-picker-save").click();
  await page.locator('[data-testid^="uncoded-note-badge-"]').first().waitFor();
  await page.locator('[data-testid^="promote-code-"]').first().click();
  await page.getByTestId("code-picker-popover").getByText("精准指出张力").click();
  await page.getByTestId("code-picker-save").click();
  await page.waitForFunction(() => document.querySelectorAll('[data-testid^="uncoded-note-badge-"]').length === 0);

  // 16. WP-B: Local-only Dual Reading Position pill survives jump and reload
  await page.locator("#turn-1 .turn-main").click();
  await page.locator('[data-testid="left-col-1"] .f-row').filter({ hasText: "#4" }).first().click();
  await page.getByTestId("return-reading-pos-pill").waitFor();
  await page.reload({ waitUntil: "networkidle" });
  await page.getByTestId("return-reading-pos-pill").waitFor();
  await page.getByTestId("return-reading-pos-pill").locator(".back-btn").click();
  await page.waitForSelector("#turn-1 .turn-main.focused");

  // 17. A reading round survives a separate, explicitly confirmed source update.
  await page.getByTestId("source-actions-btn").click();
  await page.getByPlaceholder("这轮看什么？").fill("课堂案例");
  await page.getByPlaceholder("这轮看什么？").press("Enter");
  await page.getByLabel("课堂案例", {exact:true}).selectOption("read");
  await page.keyboard.press("Escape");
  // Append a new user/assistant exchange to the source JSONL on disk
  fs.appendFileSync(
    traceFile,
    JSON.stringify({ role: "user", content: "续聊追问：请举一个经验研究例子。" }) + "\n",
    "utf8",
  );
  await readerSetting("check-source-update-btn");
  await page.getByTestId("left-col-1").getByText("有更新", {exact:true}).click();
  await page.locator('[data-testid^="append-divider-turn-"]').waitFor();
  // Reload to confirm append_markers divider persists on disk!
  await page.reload({ waitUntil: "networkidle" });
  await page.locator('[data-testid^="append-divider-turn-"]').waitFor();

  // 18. WP-C: Multi-view Analysis Sheet (Codings / Triage / Single-Code Focus with Close-but-no + Side-Peek & Split-Screen)
  // Seed a close_but_no exemplar so View 3's boundary section is populated
  await page.evaluate(async ({ slug, codeId, qid }) => {
    await fetch(`/api/projects/${encodeURIComponent(slug)}/exemplars`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        code_id: codeId,
        quotation_id: qid,
        role: "close_but_no",
        rationale: "看似在讲分歧，其实没有真正点出时间先在性。",
      }),
    });
  }, { slug: project.slug, codeId: code2.code_id, qid: outerQid });

  await workspaceAction("mode-sheet-btn");
  await page.getByTestId("analysis-sheet").waitFor();
  await page.getByTestId("sheet-codings-table").waitFor();
  const firstRow = page.locator('[data-testid^="sheet-coding-row-"]').first();
  await firstRow.locator('input[type=checkbox]').check();
  await page.getByTestId("sheet-layout-split").click();
  await page.getByTestId("sheet-detail-split").waitFor();
  assert.ok(await firstRow.locator('input[type=checkbox]').isChecked());
  await page.getByTestId("sheet-layout-peek").click();
  assert.ok(await firstRow.locator('input[type=checkbox]').isChecked());
  // Switch to View 2: Triage table
  await page.getByTestId("sheet-view-triage").click();
  await page.getByTestId("sheet-triage-table").waitFor();
  // Switch to View 3: Single-Code Focus and verify Close-but-no section renders
  await page.getByTestId("sheet-view-code-focus").click();
  await page.getByTestId("sheet-focus-code-select").selectOption(code2.code_id);
  await page.getByTestId("sheet-close-but-no-table").getByText("看似在讲分歧").waitFor();
  // Jump back to Reader from Analysis Sheet
  await page.getByTestId("sheet-open-in-reader-btn").click();
  await page.waitForSelector("#turn-2");

  // 19. WP-C: Graded Trash (Move to trash -> Purge 2nd-confirmation preview -> Snapshot restore prompt -> Restore)
  await workspaceAction("snapshot-btn");
  await page.getByTestId("snapshot-popover").locator("input").first().fill("回收站测试快照");
  await page.getByTestId("snapshot-popover").getByRole("button", { name: "保存快照" }).click();
  await page.getByTestId("snapshot-popover").getByText("回收站测试快照").waitFor();
  await page.keyboard.press("Escape");

  // Move social-theory-trace to trash via Triage table
  await workspaceAction("mode-sheet-btn");
  await page.getByTestId("sheet-view-triage").click();
  await page.getByTestId(`triage-trash-${importedTrace.meta.source_id}`).click();
  await page.waitForFunction((sid) => !document.querySelector(`[data-testid="sheet-triage-row-${sid}"]`), importedTrace.meta.source_id);

  // Open Trash drawer via project menu (left nav is hidden in full-width sheet mode) -> verify 2nd-confirmation purge preview -> cancel
  await workspaceAction("mode-reader-btn");
  await page.getByTestId("project-menu-btn").click();
  await page.getByTestId("open-trash-btn").click();
  await page.getByTestId("trash-drawer").waitFor();
  await page.getByTestId(`trash-purge-init-${importedTrace.meta.source_id}`).click();
  await page.getByTestId(`trash-purge-confirm-box-${importedTrace.meta.source_id}`).waitFor();
  await page.keyboard.press("Escape");

  // Restore snapshot -> verify SnapshotRestoreReportModal surfaces trashed referenced source -> restore it in 1 click!
  await workspaceAction("snapshot-btn");
  await page.getByTestId("snapshot-popover").getByRole("button", { name: "恢复", exact: true }).first().click();
  await page.getByTestId("snapshot-popover").getByRole("button", { name: "确认恢复", exact: true }).click();
  await page.getByTestId("snapshot-restore-report-modal").waitFor();
  await page.getByTestId("snapshot-report-restore-trashed").click();
  await page.getByTestId("snapshot-restore-report-modal").waitFor({ state: "detached" });
  await workspaceAction("mode-sheet-btn");
  await page.getByTestId("sheet-view-triage").click();
  await page.getByTestId(`sheet-triage-row-${importedTrace.meta.source_id}`).waitFor();

  // 20. WP-D: CodeTree project-wide counts, Code cleanup check via overflow menu, Merge Preview (|A ∪ B|) + Merge + Undo
  await workspaceAction("mode-reader-btn");
  await page.getByTestId("code-tree-menu-btn").click();
  await page.getByTestId("code-health-btn").click();
  await page.getByTestId("code-health-panel").waitFor();
  await page.getByTestId("code-health-panel").getByRole("button", { name: "关闭" }).click();
  // Create a temporary code, open merge preview, merge into code1, then Undo to restore it!
  await page.getByTestId("new-code-btn").click();
  await page.getByTestId("new-code-form").locator("input").first().fill("待合并临时码");
  await page.getByTestId("new-code-form").getByRole("button", { name: "保存" }).click();
  await page.getByTestId("left-col-2").getByText("待合并临时码").waitFor();
  const tempCodeRow = page.locator('[data-testid^="code-row-"]', { hasText: "待合并临时码" });
  const tempCodeId = (await tempCodeRow.getAttribute("data-testid")).replace("code-row-", "");
  await tempCodeRow.hover();
  await page.getByTestId(`code-edit-btn-${tempCodeId}`).click();
  await page.getByTestId("left-col-2").getByRole("button", { name: "合并", exact: true }).click();
  await page.getByTestId("merge-preview-box").waitFor();
  await page.getByTestId("left-col-2").getByRole("button", { name: "确定", exact: true }).click();
  await page.waitForFunction((id) => !document.querySelector(`[data-testid="code-row-${id}"]`), tempCodeId);
  // Undo merge -> temp code must come right back!
  await workspaceAction("undo-btn");
  await page.getByTestId(`code-row-${tempCodeId}`).waitFor();

  // 21. WP-D: TipTap Rich Markdown Memo Workspace (WYSIWYG + Raw Source + [[quote]] Evidence Chip jump)
  await workspaceAction("mode-memo-btn");
  await page.getByTestId("memo-workspace").waitFor();
  await page.getByTestId("memo-new-btn").click();
  await page.getByTestId("memo-new-form").locator("input").first().fill("理论张力综合备忘");
  await page.getByTestId("memo-new-form").getByRole("button", { name: "创建" }).click();
  await page.getByTestId("memo-tiptap-editor").waitFor();
  // Type rich Markdown in WYSIWYG, insert a [[quote]] via evidence picker, toggle to raw Markdown mode
  await page.locator(".tiptap-host .ProseMirror").click();
  await page.keyboard.type("核心发现：模型在面对对立框架时容易滑向折中。 ");
  await page.getByTestId("memo-insert-quote-btn").click();
  await page.getByTestId("memo-quote-picker").waitFor();
  await page.getByTestId(`memo-pick-quote-${outerQid}`).click();
  await page.getByTestId(`memo-evidence-chip-${outerQid}`).waitFor();
  await page.getByTestId("memo-mode-source").click();
  await page.waitForFunction((qid) =>
    document.querySelector('[data-testid="memo-raw-textarea"]')?.value?.includes(`[[quote:${qid}]]`),
    outerQid,
  );
  // Save with Ctrl+S and click evidence chip to jump straight to Reader!
  await page.keyboard.press("Control+s");
  await page.waitForTimeout(300);
  await page.getByTestId(`memo-evidence-chip-${outerQid}`).locator("button").first().click();
  await page.waitForSelector("#turn-2");

  // 22. WP-D: Single-Code Detail Panel (Key Cases + Judge Slice Export with Imbalance Warning)
  const code1Row = page.getByTestId(`code-row-${code1.code_id}`);
  await code1Row.hover();
  await page.getByTestId(`code-detail-btn-${code1.code_id}`).click();
  await page.getByTestId("code-detail-panel").waitFor();
  await page.getByTestId("export-judge-slice-btn").click();
  await page.getByTestId("judge-slice-preview").waitFor();
  await page.getByTestId("judge-imbalance-warning").waitFor();

  // 23. WP-G: Independent Dual-Trace Side-by-Side Reader (swap + independent right-pane undo)
  await workspaceAction("mode-dual-btn");
  await page.getByTestId("dual-trace-reader").waitFor();
  await page.getByTestId("dual-pane-left").waitFor();
  await page.getByTestId("dual-pane-right").waitFor();
  const initialLeftVal = await page.getByTestId("dual-select-left").inputValue();
  const initialRightVal = await page.getByTestId("dual-select-right").inputValue();
  await page.getByTestId("dual-swap-btn").click();
  assert.equal(await page.getByTestId("dual-select-left").inputValue(), initialRightVal, "Dual swap must swap left source");
  assert.equal(await page.getByTestId("dual-select-right").inputValue(), initialLeftVal, "Dual swap must swap right source");
  // Code turn #1 inside right pane and verify right-pane-only Undo works cleanly
  const rightPane = page.getByTestId("dual-pane-right");
  await rightPane.locator(".turn-row").first().hover();
  await rightPane.locator(".turn-row").first().locator(".t-op", { hasText: "+ 编码" }).click({ force: true });
  await page.getByTestId("code-picker-popover").getByText("强行折中回避立场").click();
  await page.getByTestId("code-picker-save").click();
  await page.getByTestId("code-picker-popover").waitFor({ state: "detached" });
  await page.getByTestId("dual-undo-right").waitFor();
  assert.equal(await page.getByTestId("dual-undo-left").count(), 0, "Left pane undo stack must remain independent");
  await page.getByTestId("dual-undo-right").click();
  await page.waitForFunction(() => !document.querySelector('[data-testid="dual-undo-right"]'));

  // 24. WP-G: Per-Item Snapshot Diff & Cherry-Pick Modal
  await workspaceAction("mode-reader-btn");
  await workspaceAction("snapshot-btn");
  await page.getByTestId("snapshot-popover").locator('[data-testid^="snapshot-diff-btn-"]').first().click();
  await page.getByTestId("snapshot-diff-modal").waitFor();
  await page.getByTestId("snapshot-diff-tab-codes").click();
  await page.getByTestId("snapshot-diff-tab-memos").click();
  await page.getByTestId("snapshot-diff-tab-codings").click();
  await page.getByTestId("snapshot-cherry-pick-btn").click();
  await page.getByTestId("snapshot-diff-modal").waitFor({ state: "detached" });

  // 25. WP-F Frontend: In-place Split Quotation + Undo (via note overflow menu), and Export Offline HTML Modal
  await page.getByTestId("tab-focus").click();
  await page.locator("#turn-2").click();
  const beforeQuots = store.listQuotations(project.slug).length;
  await page.getByTestId(`note-more-btn-${outerQid}`).first().click();
  const splitBtn = page.getByTestId(`split-btn-${outerQid}`);
  assert.ok((await splitBtn.count()) > 0, "Split button must render for text_span quotation");
  await splitBtn.first().click();
  await page.getByTestId(`split-form-${outerQid}`).waitFor();
  await page.getByTestId(`split-confirm-${outerQid}`).click();
  await page.waitForFunction(
    async ({ slug, expected }) => {
      const res = await fetch(`/api/projects/${slug}/annotations`);
      const data = await res.json();
      return Array.isArray(data.quotations) && data.quotations.length >= expected;
    },
    { slug: project.slug, expected: beforeQuots + 1 },
  );
  await workspaceAction("undo-btn");
  await page.waitForFunction(
    async ({ slug, expected }) => {
      const res = await fetch(`/api/projects/${slug}/annotations`);
      const data = await res.json();
      return Array.isArray(data.quotations) && data.quotations.length === expected;
    },
    { slug: project.slug, expected: beforeQuots },
  );
  await page.getByTestId("project-menu-btn").click();
  await page.getByTestId("export-html-btn").click();
  await page.getByTestId("export-html-modal").waitFor();
  await page.getByTestId("export-html-preview-btn").waitFor();
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByTestId("export-html-download-btn").click(),
  ]);
  assert.ok(download.suggestedFilename().endsWith(".html"), "Offline HTML export must download .html");

  // 26. Track F5 Right-Rail Local Agent Tab (Alt Theory-style auto-grow Composer) & WP-E Batch Check Updates via gear menu
  await page.getByTestId("tab-agent").click();
  await page.getByTestId("agent-sidebar-tab").waitFor();
  await page.getByTestId("agent-provider-alt-theory").waitFor();
  await page.getByTestId("agent-provider-codex").waitFor();
  await page.getByTestId("agent-config-toggle").click();
  await page.getByTestId("agent-visibility-select").waitFor();
  await page.getByTestId("agent-attach-context-btn").click();
  await page.locator(".agent-ref-chip").first().waitFor();
  // Verify multi-line Shift+Enter grows the composer textarea height automatically
  const composerInput = page.getByTestId("agent-composer-input");
  const initialHeight = await composerInput.evaluate((el) => el.getBoundingClientRect().height);
  await composerInput.click();
  await page.keyboard.type("第一行");
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.type("第二行");
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.type("第三行");
  const grownHeight = await composerInput.evaluate((el) => el.getBoundingClientRect().height);
  assert.ok(grownHeight > initialHeight + 12, "Agent composer textarea must auto-grow on multi-line input");

  await page.getByTestId("project-menu-btn").click();
  await page.getByTestId("check-updates-btn").click();
  await page.waitForTimeout(250);

  // 27. Activity spine stays mounted and reader source actions stay reachable after mode changes.
  await page.getByTestId("activity-spine").waitFor();
  assert.equal(
    Math.round(await page.getByTestId("activity-spine").evaluate((el) => el.getBoundingClientRect().width)),
    44,
    "Activity spine must stay 44px wide",
  );
  await page.getByTestId("source-actions-btn").waitFor();

  // 28. v0.2.1: Direct Save-creates-code in CodePicker + Click-on-Highlight floating bar + Inline Code Badges
  await page.locator("#turn-4 .turn-main").click();
  await page.locator("#turn-4 .turn-main").hover();
  await page.locator("#turn-4 .turn-main").locator(".t-op", { hasText: "+ 编码" }).click({ force: true });
  await page.getByTestId("code-picker-popover").locator("input").first().fill("即时新建直存码");
  await page.getByTestId("code-picker-save").click();
  await page.getByTestId("code-picker-popover").waitFor({ state: "detached" });
  await page.getByTestId("left-col-2").getByText("即时新建直存码").waitFor();

  await page.locator(".code-inline-badge").first().waitFor(); // default short
  await readerSetting("code-label-mode-btn"); // short -> full
  await page.locator(".code-inline-badge").first().waitFor();
  await readerSetting("code-label-mode-btn"); // full -> none
  await readerSetting("code-label-mode-btn"); // none -> short
  await page.locator(".code-inline-badge").first().waitFor();

  await page.locator(`mark.span-hl[data-qid="${outerQid}"]`).first().click();
  await page.getByTestId("code-picker-popover").waitFor();
  // Verify direct drag-resize handles appear on active highlight and dragging end handle expands span + Undo restores it
  const endHandle = page.getByTestId(`hl-handle-end-${outerQid}`);
  await page.getByTestId(`hl-handle-start-${outerQid}`).waitFor();
  await endHandle.waitFor();
  const handleBox = await endHandle.boundingBox();
  assert.ok(handleBox, "End drag handle must have a bounding box");
  const beforeResizeText = await page.locator(`mark.span-hl[data-qid="${outerQid}"]`).first().innerText();
  await page.mouse.move(handleBox.x + handleBox.width / 2, handleBox.y + handleBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(handleBox.x + handleBox.width / 2 + 65, handleBox.y + handleBox.height / 2, { steps: 6 });
  await page.mouse.up();
  await page.waitForFunction(
    ({ qid, prev }) => {
      const el = document.querySelector(`mark.span-hl[data-qid="${qid}"]`);
      return Boolean(el && el.textContent && el.textContent.length > prev.length);
    },
    { qid: outerQid, prev: beforeResizeText },
  );
  await page.keyboard.press("Escape");
  await workspaceAction("undo-btn");
  await page.waitForFunction(
    ({ qid, prev }) => {
      const el = document.querySelector(`mark.span-hl[data-qid="${qid}"]`);
      return Boolean(el && el.textContent === prev);
    },
    { qid: outerQid, prev: beforeResizeText },
  );

  // 29. v0.2.1: CodeTree right-click context menu & minimal new-code form (advanced collapsed by default)
  await page.getByTestId("new-code-btn").click();
  assert.equal(
    await page.getByTestId("new-code-form").locator("select").count(),
    0,
    "Parent select must be collapsed by default in minimal new-code form",
  );
  await page.getByTestId("new-code-advanced-toggle").click();
  assert.equal(
    await page.getByTestId("new-code-form").locator("select").count(),
    1,
    "Parent select must appear after expanding advanced options",
  );
  await page.getByTestId("new-code-form").getByRole("button", { name: "取消" }).click();
  await page.getByTestId(`code-row-${code1.code_id}`).click({ button: "right" });
  await page.getByTestId("code-context-menu").waitFor();
  await page.keyboard.press("Escape");

  // 30. v0.2.1: Reader x Memo coexistence (RightRail Memo tab + Dual-Pane Memo side-by-side)
  await page.getByTestId("tab-memo").click();
  await page.getByTestId("right-rail-memo-workspace").waitFor();
  await workspaceAction("mode-dual-btn");
  await page.getByTestId("dual-mode-memo").click();
  await page.getByTestId("dual-memo-workspace").waitFor();
  await workspaceAction("mode-reader-btn");

  // 31. v0.2.1: Toggle Eval Mode OFF + Document mode hides Pass/Fail & 用户 role + global narrow Alt Theory scrollbars
  await readerSetting("toggle-eval-mode-btn");
  await page.getByTestId("left-col-1").getByText("访谈观察笔记").click();
  await page.waitForFunction(() => document.querySelector(".doc-title")?.textContent?.includes("访谈观察笔记"));
  assert.equal(await page.locator(".verdict-group").count(), 0, "Eval Mode OFF must hide Pass/Fail verdict buttons");
  assert.equal(await page.getByTestId("tab-criteria").count(), 0, "Eval Mode OFF must hide Criteria tab");
  const docRoleText = await page.locator(".t-role").first().innerText();
  assert.ok(!docRoleText.includes("用户"), `Document mode must not show 用户 role (got ${docRoleText})`);
  const scrollbarWidth = await page.evaluate(() => getComputedStyle(document.querySelector(".stage-scroll")).scrollbarWidth);
  assert.equal(scrollbarWidth, "thin", "Global Alt Theory narrow scrollbar-width: thin must apply everywhere");

  // 32. Memo sizing, code menus, cross-block selections and resegmentation.
  // (b) CodeTree right-click -> "写 Code Memo" opens Code Memo right in RightRail without leaving Reader
  await page.getByTestId(`code-row-${code1.code_id}`).click({ button: "right" });
  await page.getByTestId("ctx-open-code-memo").click();
  await page.getByTestId("right-rail-memo-workspace").waitFor();

  // (c) Empty Memo card compact height + auto-grow on focus & typing
  await page.getByTestId("left-col-1").getByText(importedTrace.meta.title).first().click();
  await page.waitForFunction(
    (t) => document.querySelector(".doc-title")?.textContent?.includes(t),
    importedTrace.meta.title,
  );
  await page.getByTestId("tab-focus").click();
  const firstTraceBlockId = store.getSourceBlocks(project.slug, importedTrace.meta.source_id)[0].block_id;
  const emptyCardRes = await page.evaluate(async ({ slug, sid, bid, cid }) => {
    const r = await fetch(`/api/projects/${slug}/codings`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        source_id: sid,
        target: { kind: "block_range", start_block_id: bid, end_block_id: bid },
        code_ids: [cid],
        memo: "",
      }),
    });
    return r.json();
  }, { slug: project.slug, sid: importedTrace.meta.source_id, bid: firstTraceBlockId, cid: code1.code_id });
  assert.ok(emptyCardRes.coding?.coding_id, "Empty memo coding should be created");
  await page.reload();
  await page.getByTestId("left-col-1").getByText(importedTrace.meta.title).first().click();
  await page.waitForFunction(
    (t) => document.querySelector(".doc-title")?.textContent?.includes(t),
    importedTrace.meta.title,
  );
  await page.locator("#turn-1 .turn-main").click();
  const emptyMemoArea = page.locator('[data-testid="right-col"] textarea.wc-memo.is-empty').first();
  await emptyMemoArea.waitFor();
  const emptyMemoH = await emptyMemoArea.evaluate((el) => el.getBoundingClientRect().height);
  assert.ok(emptyMemoH <= 28, `Empty Memo textarea must be compact 1-line (got ${emptyMemoH}px)`);
  await emptyMemoArea.click();
  await page.keyboard.type("第一行思考");
  await page.keyboard.press("Enter");
  await page.keyboard.type("第二行展开");
  await page.keyboard.press("Enter");
  await page.keyboard.type("第三行总结");
  const focusedMemoArea = page.locator('[data-testid="right-col"] textarea.wc-memo:focus').first();
  const grownMemoH = await focusedMemoArea.evaluate((el) => el.getBoundingClientRect().height);
  assert.ok(grownMemoH > emptyMemoH + 20, `Memo textarea must auto-grow on multi-line input (${emptyMemoH} -> ${grownMemoH})`);
  await focusedMemoArea.blur();

  // (d) Cross-block Zotero-style multi_span selection across Turn 1 prose -> Turn 2 prose
  await page.evaluate(() => {
    const p1 = document.querySelector("#turn-1 .t-prose");
    const p2 = document.querySelector("#turn-2 .t-prose");
    const walkFirstText = (root) => {
      const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      let n;
      while ((n = w.nextNode())) {
        if (n.textContent && n.textContent.trim().length > 3) return n;
      }
      return null;
    };
    const t1 = walkFirstText(p1);
    const t2 = walkFirstText(p2);
    const range = document.createRange();
    range.setStart(t1, 1);
    range.setEnd(t2, Math.min(8, t2.textContent.length));
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    p2.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
  });
  await page.getByTestId("code-picker-popover").waitFor();
  await page.getByTestId("code-picker-popover").waitFor();
  await page.getByTestId("code-picker-popover").getByText(code1.name).first().click();
  await page.getByTestId("code-picker-save").click();
  await page.getByTestId("code-picker-popover").waitFor({ state: "detached" });
  // Wait for reload & verify multi_span highlights appear in BOTH turn 1 and turn 2
  const multiQid = await page.waitForFunction(() => {
    const m1 = Array.from(document.querySelectorAll("#turn-1 mark.span-hl")).map((el) => el.getAttribute("data-qid"));
    const m2 = new Set(Array.from(document.querySelectorAll("#turn-2 mark.span-hl")).map((el) => el.getAttribute("data-qid")));
    return m1.find((id) => id && m2.has(id)) || null;
  });
  const sharedQid = await multiQid.jsonValue();
  assert.ok(sharedQid, "Cross-block multi_span must render highlights in BOTH Turn 1 and Turn 2");

  // (e) Fork & Migrate re-segmentation of a single-block long Markdown doc via DocHeader button
  const longParaA = "第一段深入分析了一个复杂工作流中的上下文切换损耗问题。".repeat(20);
  const longParaB = "第二段总结了跨段编码与无损迁移如何避免历史标注损坏。".repeat(20);
  const oldSingleMd = await store.saveImportedSource({
    project_slug: project.slug,
    title: "旧版单块长笔记",
    harness: "markdown",
    content_kind: "document",
    source_identity_kind: "content",
    blocks: [{ block_id: "line-1", turn_idx: 1, kind: "message", role: "user", content: `${longParaA}\n\n${longParaB}\n` }],
  });
  await store.upsertCoding(project.slug, {
    source_id: oldSingleMd.meta.source_id,
    target: { kind: "text_span", block_id: "line-1", exact: "上下文切换损耗问题", prefix: "", suffix: "", occurrence: 0 },
    code_ids: [code1.code_id],
    memo: "旧单块笔记上的重要编码",
  });
  const cells = await store.upsertCoding(project.slug, {
    source_id: oldSingleMd.meta.source_id,
    target: { kind: "multi_span", segments: [0, 2].map(occurrence => ({
      kind: "text_span", block_id: "line-1", exact: "复杂工作流", prefix: "", suffix: "", occurrence,
    })) },
    code_ids: [code1.code_id],
  });
  await page.reload();
  await page.getByTestId("left-col-1").getByText("旧版单块长笔记").click();
  const hits = page.locator(`mark.span-hl[data-qid="${cells.quotation.quotation_id}"]`);
  await hits.nth(1).waitFor();
  assert.equal(await hits.count(), 2, "Both disjoint spans in one block must render");
  await store.deleteCoding(project.slug, cells.coding.coding_id);
  if (!(await page.getByTestId("resegment-doc-btn").isVisible())) {
    await page.getByTestId("source-actions-btn").click();
  }
  await page.getByTestId("resegment-doc-btn").waitFor();
  await page.getByTestId("resegment-doc-btn").click();
  await page.waitForFunction(() => document.querySelectorAll(".turn-row").length >= 2);
  await page.getByTestId("tab-all").click();
  await page.getByTestId("right-col").getByText("旧单块笔记上的重要编码").waitFor();

  // 33. v0.2.3: Document 段落大纲 (§), unified editable 全文 cards, Source Groups, Alt+[ fold, CodeTree icon ops
  const outlineHeadText = await page.getByTestId("left-col-1").locator(".mod-head-l").nth(1).innerText();
  assert.ok(outlineHeadText.includes("段落大纲"), `Document outline heading must be 段落大纲 (got ${outlineHeadText})`);
  const firstOutlineRowText = await page.getByTestId("left-col-1").locator("section.mod").nth(1).locator(".f-row").first().innerText();
  assert.ok(firstOutlineRowText.includes("§1") && !firstOutlineRowText.includes("用"), `Document outline must use §1 without 用 (got ${firstOutlineRowText})`);

  // Unified editable MarginNoteCard in 全文 tab
  const allTabMemo = page.locator('[data-testid="right-col"] textarea.wc-memo').first();
  await allTabMemo.waitFor();
  assert.equal(await page.locator('[data-testid="right-col"] .wc-chips-compact').count() > 0, true, "全文 tab must render unified compact MarginNoteCard");

  // Lightweight collapsible Source Groups via right-click context menu
  await page.getByTestId("left-col-1").getByText("旧版单块长笔记").click({ button: "right" });
  await page.getByTestId("source-ctx-menu").waitFor();
  await page.getByTestId("ctx-new-source-group").click();
  const grpForm = page.getByTestId("new-source-group-form");
  await grpForm.waitFor();
  await grpForm.locator("input").fill("方法笔记");
  await grpForm.getByRole("button", { name: "确定" }).click();
  await page.getByTestId("source-group-g:方法笔记").waitFor();

  // Alt+[ folds & unfolds left-col-1 even when rail is full
  await page.keyboard.press("Alt+[");
  await page.waitForFunction(() => document.querySelector('[data-testid="left-col-1"]')?.classList.contains("folded"));
  await page.keyboard.press("Alt+[");
  await page.waitForFunction(() => !document.querySelector('[data-testid="left-col-1"]')?.classList.contains("folded"));

  // CodeTree icon ops (+ / ↗ / ✎) and zero idle-dim on CodeTree
  await page.getByTestId(`code-row-${code1.code_id}`).hover();
  const addBtnText = await page.getByTestId(`code-apply-btn-${code1.code_id}`).innerText();
  assert.equal(addBtnText.trim(), "+", `CodeTree apply button must be symbol + (got ${addBtnText})`);
  assert.equal(
    await page.evaluate(() => document.querySelector('[data-testid="left-col-2"]')?.classList.contains("is-idle-dim")),
    false,
    "CodeTree must never dim on idle",
  );

  // Collapsible pinned Source filter panel (collapsed by default, expands pinned above list, shows active pill when collapsed)
  assert.equal(await page.getByTestId("source-filter-panel").count(), 0, "Source filter panel must be collapsed by default");
  await page.getByTestId("toggle-source-filter-btn").click();
  await page.getByTestId("source-filter-panel").waitFor();
  await page.getByTestId("source-filter-panel").locator("input").fill("Test");
  await page.getByTestId("source-filter-fold-bar").click();
  await page.getByTestId("source-filter-active-pill").waitFor();
  await page.getByTestId("source-filter-active-pill").getByRole("button", { name: "清空筛选" }).click();
  assert.equal(await page.getByTestId("source-filter-active-pill").count(), 0, "Clearing active filter pill must remove it");

  // Drag code from CodeTree onto freshly selected text (pending-highlight) to code immediately
  await page.evaluate(() => {
    const p = document.querySelector("#turn-2 .t-prose");
    const w = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
    let n;
    while ((n = w.nextNode())) {
      if (n.textContent && n.textContent.includes("无损迁移")) {
        const idx = n.textContent.indexOf("无损迁移");
        const range = document.createRange();
        range.setStart(n, idx);
        range.setEnd(n, idx + 4);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
        p.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
        break;
      }
    }
  });
  await page.locator("#turn-2 mark.pending-highlight").waitFor();
  await page.evaluate(({ cid }) => {
    const target = document.querySelector("#turn-2 mark.pending-highlight");
    const dt = new DataTransfer();
    dt.setData("application/x-alt-review-code", cid);
    dt.setData("text/plain", cid);
    target.dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer: dt }));
    target.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: dt }));
  }, { cid: code1.code_id });
  await page.waitForFunction(() => document.querySelectorAll("#turn-2 mark.span-hl").length >= 1);

  // 34. Phase 2 REFI-QDA UI: .qdc dry-run import + category guard + conflict overwrite preview + .qdpx export report modal
  await page.getByTestId("code-tree-menu-btn").click();
  await page.getByTestId("import-qdc-btn").click();
  await page.getByTestId("import-qdc-modal").waitFor();
  const sampleQdc = `<?xml version="1.0" encoding="UTF-8"?>
<CodeBook xmlns="urn:QDA-XML:codebook:1.0" origin="E2E">
  <Codes>
    <Code guid="11111111-1111-4111-8111-111111111111" name="分析主题分类" isCodable="false" color="#6c7a89">
      <Description>仅用于组织子编码</Description>
      <Code guid="22222222-2222-4222-8222-222222222222" name="细粒度子码" isCodable="true" color="#3b7a57">
        <Description>初始定义</Description>
      </Code>
    </Code>
  </Codes>
</CodeBook>`;
  await page.getByTestId("import-qdc-xml-input").fill(sampleQdc);
  await page.getByTestId("import-qdc-preview").waitFor();
  const qdcPreviewText = await page.getByTestId("import-qdc-preview").innerText();
  assert.ok(qdcPreviewText.includes("新增 2"), `QDC dry-run preview must show 新增 2 (got ${qdcPreviewText})`);
  await page.getByTestId("import-qdc-confirm-btn").click();
  await page.getByTestId("import-qdc-modal").waitFor({ state: "detached" });

  // Verify imported non-codable category shows 分类 badge and hides + direct apply button
  const importedCb = store.getCodebook(project.slug).codes;
  const catNode = importedCb.find((c) => c.name === "分析主题分类");
  const leafNode = importedCb.find((c) => c.name === "细粒度子码");
  assert.ok(catNode && catNode.is_codable === false, "Imported category must persist is_codable=false");
  assert.ok(leafNode && leafNode.is_codable !== false, "Imported child code must be codable");
  await page.getByTestId(`code-category-badge-${catNode.code_id}`).waitFor();
  assert.equal(
    await page.getByTestId(`code-apply-btn-${catNode.code_id}`).count(),
    0,
    "Non-codable category must hide + apply button",
  );
  assert.equal(
    await page.getByTestId(`code-apply-btn-${leafNode.code_id}`).count(),
    1,
    "Codable child code must keep + apply button",
  );

  // Re-import with modified definition -> verify conflict preview preserves local by default & toggles to overwrite
  await page.getByTestId("code-tree-menu-btn").click();
  await page.getByTestId("import-qdc-btn").click();
  await page.getByTestId("import-qdc-xml-input").fill(sampleQdc.replace("初始定义", "修订后的新定义"));
  await page.getByTestId("import-qdc-conflicts").waitFor();
  assert.ok(
    (await page.getByTestId("import-qdc-conflicts").innerText()).includes("保留本地"),
    "Re-import conflict must preserve local non-empty field by default",
  );
  await page.getByTestId("import-qdc-overwrite-definition").check();
  await page.waitForFunction(() =>
    document.querySelector('[data-testid="import-qdc-conflicts"]')?.textContent?.includes("将覆写"),
  );
  await page.keyboard.press("Escape");
  await page.getByTestId("import-qdc-modal").waitFor({ state: "detached" });

  // Open Project Gear Menu -> Export REFI-QDA (.qdpx) modal -> verify preflight report renders cleanly
  await page.getByTestId("project-menu-btn").click();
  await page.getByTestId("export-qdpx-btn").click();
  await page.getByTestId("export-qdpx-modal").waitFor();
  await page.getByTestId("export-qdpx-report").waitFor();
  const qdpxReportText = await page.getByTestId("export-qdpx-report").innerText();
  assert.ok(
    qdpxReportText.includes("导出报告") && qdpxReportText.includes("Selection"),
    `QDPX modal must show structured export report (got ${qdpxReportText})`,
  );
  assert.equal(await page.getByTestId("export-qdpx-download-btn").isEnabled(), true, "QDPX download button must be enabled");
  await page.keyboard.press("Escape");
  await page.getByTestId("export-qdpx-modal").waitFor({ state: "detached" });

  // 35. Line A usability pass: Code Memo primary + collapsed Definition/is_codable, Esc clears code filter, typing right after selection = Segment Memo, real mouse drag from CodeTree to highlight, direct forward-slash path import
  // (a) Code inline edit shows Code Memo as primary and collapses Definition / is_codable by default
  await page.getByTestId(`code-row-${code1.code_id}`).hover();
  await page.getByTestId(`code-edit-btn-${code1.code_id}`).click();
  await page.getByTestId("edit-code-memo").waitFor();
  await page.getByTestId("edit-code-memo").fill("过程疑惑：边界待定");
  await page.getByTestId(`code-row-${code1.code_id}`).locator("..").getByRole("button", { name: "确定" }).click();
  await page.waitForFunction(() => !document.querySelector('[data-testid="edit-code-memo"]'));
  assert.equal(
    store.getCodebook(project.slug).codes.find((c) => c.code_id === code1.code_id)?.memo,
    "过程疑惑：边界待定",
    "Inline code edit must persist Code Memo into code.memo",
  );

  // (b) Clicking a code filters reader, pressing Escape clears the code filter
  await page.getByTestId(`code-row-${code1.code_id}`).click();
  await page.waitForFunction((cid) => document.querySelector(`[data-testid="code-row-${cid}"]`)?.classList.contains("active"), code1.code_id);
  await page.keyboard.press("Escape");
  await page.waitForFunction((cid) => !document.querySelector(`[data-testid="code-row-${cid}"]`)?.classList.contains("active"), code1.code_id);

  // (c) Selecting text immediately focuses code-picker-segment-memo -> typing + Enter saves Segment Memo with zero mouse clicks
  await page.evaluate(() => {
    const p = document.querySelector("#turn-1 .t-prose");
    const w = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
    let n;
    while ((n = w.nextNode())) {
      if (n.textContent && n.textContent.includes("上下文切换")) {
        const idx = n.textContent.indexOf("上下文切换");
        const range = document.createRange();
        range.setStart(n, idx);
        range.setEnd(n, idx + 5);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
        p.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
        break;
      }
    }
  });
  await page.getByTestId("code-picker-segment-memo").waitFor();
  await page.keyboard.type("直接打字写批注");
  await page.keyboard.press("Enter");
  await page.getByTestId("code-picker-popover").waitFor({ state: "detached" });
  await page.getByTestId("right-col").getByText("直接打字写批注").waitFor();

  // (d) Real mouse dragTo from LeftCodeTree row onto existing highlight mark + sequential + clicks stay on active segment
  const targetMark = page.locator("#turn-1 mark.span-hl").first();
  await targetMark.waitFor();
  await page.getByTestId(`code-row-${leafNode.code_id}`).dragTo(targetMark);
  await page.waitForFunction(
    (codeName) => document.querySelector('[data-testid="right-col"]')?.textContent?.includes(codeName),
    leafNode.name,
  );
  // Clicking + on another code right after stays on the active segment (does NOT create a whole-turn block_range coding)
  const beforeBlockRangeCount = store
    .listQuotations(project.slug)
    .filter((q) => q.target.kind === "block_range").length;
  await page.getByTestId(`code-row-${code1.code_id}`).hover();
  await page.getByTestId(`code-apply-btn-${code1.code_id}`).click();
  await page.waitForFunction(
    (codeName) => document.querySelector('[data-testid="right-col"]')?.textContent?.includes(codeName),
    code1.name,
  );
  const afterBlockRangeCount = store
    .listQuotations(project.slug)
    .filter((q) => q.target.kind === "block_range").length;
  assert.equal(
    afterBlockRangeCount,
    beforeBlockRangeCount,
    "Sequential + click on CodeTree must append to active segment, not create a whole-turn block_range coding",
  );

  // (e) ImportDialog direct path input accepts forward-slash quoted path without switching tabs
  const quickMd = path.join(tmpRoot, "quick-path-note.md");
  fs.writeFileSync(quickMd, "# Quick Note\n\nImported via pasted forward-slash path.\n", "utf8");
  await page.getByTestId("open-import-btn").click();
  await page.getByTestId("import-direct-path-input").waitFor();
  await page.getByTestId("import-direct-path-input").fill(`"${quickMd.replace(/\\/g, "/")}"`);
  await page.getByTestId("import-direct-path-btn").click();
  await page.getByTestId("import-dialog").waitFor({ state: "detached" });
  await page.waitForFunction(() => document.querySelector(".doc-title")?.textContent?.includes("Quick Note"));

  // 36. Paragraph-level chip click/delete, badge drag-to-replace, and Dual-Mode Creative Coding Workbench
  // (a) Paragraph-level (.inline-footer) chip opens CodePicker on click & removes cleanly via x
  const quickSrcId = store.listSources(project.slug).find((s) => s.title.includes("Quick Note"))?.source_id;
  assert.ok(quickSrcId, "Quick Note source should exist");
  await page.locator("#turn-1").hover();
  await page.locator("#turn-1 .t-op", { hasText: "编码" }).click();
  await page.getByTestId("code-picker-popover").waitFor();
  await page.getByTestId("code-picker-popover").getByText(code1.name).first().click();
  await page.getByTestId("code-picker-save").click();
  await page.getByTestId("code-picker-popover").waitFor({ state: "detached" });
  const inlineChip = page.locator("#turn-1 .inline-footer .chip").first();
  await inlineChip.waitFor();
  await inlineChip.click();
  await page.getByTestId("code-picker-popover").waitFor();
  await page.keyboard.press("Escape");
  await page.getByTestId("code-picker-popover").waitFor({ state: "detached" });
  await page.locator("#turn-1 .inline-footer .chip .rm").first().click();
  await page.waitForFunction(() => document.querySelectorAll("#turn-1 .inline-footer .chip").length === 0);

  // (b) Dragging a code directly onto an existing inline code badge REPLACES that code (does NOT append)
  await page.evaluate(() => {
    const p = document.querySelector("#turn-1 .t-prose");
    if (!p) throw new Error("Missing .t-prose in Quick Note");
    const w = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
    let n;
    while ((n = w.nextNode())) {
      if (n.textContent && n.textContent.includes("Imported via")) {
        const idx = n.textContent.indexOf("Imported via");
        const range = document.createRange();
        range.setStart(n, idx);
        range.setEnd(n, idx + 12);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
        p.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
        return;
      }
    }
    throw new Error("Missing 'Imported via' text in Quick Note");
  });
  await page.getByTestId("code-picker-popover").waitFor();
  await page.getByTestId("evidence-raw").click();
  await page.getByText("已复制片段", {exact:true}).waitFor();
  assert.equal(await clipboardText(), "Imported via");
  await page.getByTestId("code-row-" + code1.code_id).hover();
  await page.getByTestId("code-apply-btn-" + code1.code_id).click();
  const badgeOnQuick = page.locator(`#turn-1 .code-inline-badge[data-code-id="${code1.code_id}"]`).first();
  await badgeOnQuick.waitFor();
  await page.getByTestId(`code-row-${leafNode.code_id}`).dragTo(badgeOnQuick);
  await page.waitForFunction(
    ({ oldId, newId }) => {
      const hasOld = document.querySelector(`#turn-1 .code-inline-badge[data-code-id="${oldId}"]`);
      const hasNew = document.querySelector(`#turn-1 .code-inline-badge[data-code-id="${newId}"]`);
      return !hasOld && Boolean(hasNew);
    },
    { oldId: code1.code_id, newId: leafNode.code_id },
  );

  // (c) Open Dual-Mode Creative Coding Workbench (Free Canvas + Side-by-Side Multi-Select Tree)
  await workspaceAction("mode-organize-btn");
  await page.getByTestId("code-organize-workbench").waitFor();
  await page.getByTestId("org-canvas-view").waitFor();

  // Canvas drag overlap shows drop action popover (Set child / Merge / Place beside)
  const cardA = page.getByTestId(`org-card-${leafNode.code_id}`);
  const cardB = page.getByTestId(`org-card-${catNode.code_id}`);
  await cardA.waitFor();
  await cardB.waitFor();
  await cardA.scrollIntoViewIfNeeded();
  await cardB.scrollIntoViewIfNeeded();
  const boxA = await cardA.boundingBox();
  const boxB = await cardB.boundingBox();
  assert.ok(boxA && boxB, "Canvas cards must have bounding boxes");
  await page.mouse.move(boxA.x + boxA.width / 2, boxA.y + boxA.height / 2);
  await page.mouse.down();
  await page.mouse.move(boxB.x + boxB.width / 2, boxB.y + boxB.height / 2, { steps: 10 });
  await page.mouse.up();
  await page.getByTestId("canvas-drop-popover").waitFor();
  await page.getByTestId("canvas-drop-beside").click();
  await page.getByTestId("canvas-drop-popover").waitFor({ state: "detached" });

  // Switch to Mode 2: Multi-Select Tree + Side-by-Side Comparison
  await page.getByTestId("organize-mode-split").click();
  await page.getByTestId("org-split-view").waitFor();
  const chk1 = page.getByTestId(`org-tree-chk-${code1.code_id}`);
  const chk2 = page.getByTestId(`org-tree-chk-${leafNode.code_id}`);
  if (!(await chk1.isChecked())) await chk1.check();
  if (!(await chk2.isChecked())) await chk2.check();
  await page.getByTestId(`org-detail-${code1.code_id}`).waitFor();
  await page.getByTestId(`org-detail-${leafNode.code_id}`).waitFor();

  // Batch "Group under new parent" + Undo
  const prevParent1 = store.getCodebook(project.slug).codes.find((c) => c.code_id === code1.code_id)?.parent_id ?? null;
  const prevParent2 = store.getCodebook(project.slug).codes.find((c) => c.code_id === leafNode.code_id)?.parent_id ?? null;
  await page.getByTestId("org-group-parent-btn").click();
  await page.getByTestId("org-group-parent-input").fill("归纳主题组");
  await page.getByTestId("org-group-parent-submit").click();
  await page.waitForFunction(() => document.body.textContent?.includes("归纳主题组"));
  const groupedBook = store.getCodebook(project.slug).codes;
  const newParent = groupedBook.find((c) => c.name === "归纳主题组");
  assert.ok(newParent, "New parent code should be created");
  assert.equal(
    groupedBook.find((c) => c.code_id === code1.code_id)?.parent_id,
    newParent.code_id,
    "code1 should be reparented under new parent",
  );
  assert.equal(
    groupedBook.find((c) => c.code_id === leafNode.code_id)?.parent_id,
    newParent.code_id,
    "leafNode should be reparented under new parent",
  );
  // Global undo is reachable from the persistent spine misc menu while in Organize.
  await workspaceAction("undo-btn");
  await page.waitForFunction(
    () => !document.querySelector('[data-testid="org-toast"]')?.textContent?.includes("失败"),
  );
  // Wait briefly for undo API + refresh
  await page.waitForTimeout(300);
  const undoneBook = store.getCodebook(project.slug).codes;
  assert.equal(
    undoneBook.find((c) => c.code_id === code1.code_id)?.parent_id ?? null,
    prevParent1,
    "Undo should restore code1 previous parent",
  );
  assert.equal(
    undoneBook.find((c) => c.code_id === leafNode.code_id)?.parent_id ?? null,
    prevParent2,
    "Undo should restore leafNode previous parent",
  );

  // 37. Phase 3 Round 4A: Original-Page PDF.js Reader, Offline Assets, Bookmark Outline, Text Highlight, Region Box & Literal Text Fallback
  // Return to Reader mode via persistent spine so LeftSourceNav & Import button are visible
  await workspaceAction("mode-reader-btn");
  // Create a 2-page synthetic PDF (page 1 with text + '# Literal Heading' + Outline bookmark; page 2 scanned/blank)
  const pdfPath = path.join(tmpRoot, "phase3-sample.pdf");
  {
    const streamText = "BT /F1 12 Tf\n1 0 0 1 50 720 Tm (# Literal Heading) Tj\n1 0 0 1 50 690 Tm (Sample academic text on page one) Tj\n1 0 0 1 50 660 Tm (Repeated academic text here) Tj\nET\n/Figure <</MCID 0>> BDC\nBT /F1 12 Tf 1 0 0 1 50 560 Tm (Diagram) Tj ET\nEMC";
    const objs = [
      "<< /Type /Catalog /Pages 2 0 R /Outlines 6 0 R /StructTreeRoot 9 0 R /MarkInfo << /Marked true >> >>",
      "<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>",
      "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 8 0 R /StructParents 0 >>",
      "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>",
      "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
      "<< /Type /Outlines /First 7 0 R /Last 7 0 R /Count 1 >>",
      "<< /Title (Section 1 Intro) /Parent 6 0 R /Dest [3 0 R /XYZ 50 720 0] >>",
      `<< /Length ${streamText.length} >>\nstream\n${streamText}\nendstream`,
      "<< /Type /StructTreeRoot /K [10 0 R] /ParentTree 11 0 R >>",
      "<< /Type /StructElem /S /Figure /P 9 0 R /Pg 3 0 R /K 0 >>",
      "<< /Nums [0 [10 0 R]] >>",
    ];
    let body = "%PDF-1.4\n";
    const offs = objs.map((obj, idx) => {
      const start = body.length;
      body += `${idx + 1} 0 obj\n${obj}\nendobj\n`;
      return start;
    });
    const xref = body.length;
    body += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
    body += offs.map((o) => String(o).padStart(10, "0") + " 00000 n \n").join("");
    body += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
    fs.writeFileSync(pdfPath, Buffer.from(body, "ascii"));
  }

  await page.getByTestId("open-import-btn").click();
  await page.getByTestId("import-direct-path-input").waitFor();
  await page.getByTestId("import-direct-path-input").fill(pdfPath);
  await page.getByTestId("import-direct-path-btn").click();
  await page.getByTestId("import-dialog").waitFor({ state: "detached" });

  // (a) Original-Page PDF.js Reader opens by default with offline worker & renders TextLayer + Bookmark TOC
  await page.getByTestId("pdf-original-reader").waitFor();
  await page.getByTestId("pdf-page-1").waitFor();
  await page.waitForFunction(
    () => (document.querySelector('[data-testid="pdf-textlayer-1"]')?.textContent ?? "").includes("Sample academic text"),
    undefined,
    { timeout: 15_000 },
  );
  await page.getByTestId("pdf-outline-tree").waitFor();
  assert.ok(
    (await page.getByTestId("pdf-outline-tree").innerText()).includes("Section 1 Intro"),
    "PDF bookmark outline tree must display 'Section 1 Intro'",
  );

  // (b) Check the position AND stored occurrence. A substring search can paint the wrong line.
  const selectPdfText = (mode) => page.getByTestId("pdf-textlayer-1").evaluate((tl, mode) => {
    const nodes = Array.from(tl.querySelectorAll("span")).map(el => el.firstChild).filter(n => n?.nodeType === 3);
    const line = prefix => nodes.find(n => n.data.startsWith(prefix));
    const second = line("Repeated");
    const range = document.createRange();
    if (mode === "lines") {
      range.setStart(line("# Literal"), 2);
      range.setEnd(line("Sample"), 6);
    } else {
      const start = second.data.indexOf("academic text");
      range.setStart(second, start);
      range.setEnd(second, start + "academic text".length);
    }
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    const rect = range.getBoundingClientRect(), origin = tl.getBoundingClientRect();
    const expected = [rect.x - origin.x, rect.y - origin.y, rect.width, rect.height];
    // The visible item now disagrees with the stored one, while the selected phrase still matches.
    if (mode === "mismatch") second.replaceData(0, 1, "X");
    tl.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    if (mode === "mismatch") second.replaceData(0, 1, "R");
    return expected;
  }, mode);
  const expectedRect = await selectPdfText("repeat");
  await page.getByTestId("code-picker-segment-memo").waitFor();
  await page.keyboard.type("PDF原页划词批注");
  await page.keyboard.press("Enter");
  await page.getByTestId("code-picker-popover").waitFor({ state: "detached" });
  const savedHighlight = page.locator(".pdf-hl-rect[data-testid]").first();
  await savedHighlight.waitFor();
  const painted = await savedHighlight.evaluate(el => [el.offsetLeft, el.offsetTop, el.offsetWidth, el.offsetHeight]);
  assert.ok(painted.every((v, i) => Math.abs(v - expectedRect[i]) < 2), "Highlight must coincide with the selected occurrence");
  const pdfId = store.listSources(project.slug).find(s => s.harness === "pdf" && s.title.includes("phase3-sample")).source_id;
  const pdfDetail = () => store.getSourceDetail(project.slug, pdfId);
  const saved = pdfDetail();
  assert.equal(saved.quotations[0].anchor.start_offset, saved.blocks[0].content.lastIndexOf("academic text"));

  const applyPdfCode = async () => {
    await page.getByTestId(`code-row-${code1.code_id}`).hover();
    await page.getByTestId(`code-apply-btn-${code1.code_id}`).click();
  };
  await selectPdfText("lines");
  await page.getByTestId("code-picker-popover").waitFor();
  // Previews only accept events after dragstart. Move the mouse before hit-testing the drop target.
  const dragPdfCode = async (row, target) => {
    await row.hover();
    const box = await target.boundingBox();
    assert.ok(box);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 12 });
    await page.mouse.move(box.x + box.width / 2 + 1, box.y + box.height / 2);
    await page.mouse.up();
  };
  // Drop on just the second line. The whole selection must be coded, not the line or page.
  await dragPdfCode(code1Row, page.locator(".pdf-hl-rect.pending").nth(1));
  await page.getByTestId("code-picker-popover").waitFor({ state: "detached" });
  await page.locator(".pdf-hl-rect[data-testid]").nth(2).waitFor();
  const coded = pdfDetail();
  assert.equal(coded.quotations.length, 2);
  const quote = coded.quotations.find(q => q.quotation_id !== saved.quotations[0].quotation_id);
  const selectedText = quote.evidence.located_segments.map(r => coded.blocks[0].content.slice(r.start_offset, r.end_offset));
  assert.equal(selectedText.join("\n"), "Literal Heading\nSample");
  assert.deepEqual(coded.codings.find(c => c.quotation_id === quote.quotation_id).code_ids, [code1.code_id]);

  await selectPdfText("mismatch");
  await page.getByText(/无法准确定位这段文字/).waitFor();
  assert.equal(await page.getByTestId("code-picker-popover").count(), 0);
  await applyPdfCode();
  await page.getByText(/请先划选文字/).waitFor();
  assert.deepEqual(pdfDetail().codings, coded.codings, "Failed mapping must not update the prior quotation or code the page");
  await page.evaluate(() => window.getSelection()?.removeAllRanges());

  // (c) Box-select region on Page 1 -> saves pdf_region & renders region overlay
  await page.getByTestId("pdf-tool-region").click();
  const cap1 = page.getByTestId("pdf-region-capture-1");
  await cap1.waitFor();
  const capBox = await cap1.boundingBox();
  assert.ok(capBox, "Page 1 region capture layer must have bounding box");
  await page.mouse.move(capBox.x + 60, capBox.y + 120);
  await page.mouse.down();
  await page.mouse.move(capBox.x + 220, capBox.y + 200, { steps: 6 });
  await page.mouse.up();
  await page.getByTestId("code-picker-segment-memo").waitFor();
  const expectPng = async () => page.waitForFunction(async () =>
    (await navigator.clipboard.read()).some(item => item.types.includes("image/png")));
  await page.keyboard.press("Control+c");
  await expectPng();
  await page.getByTestId("evidence-region_text").click();
  await page.waitForFunction(async () => (await navigator.clipboard.readText()).includes("academic text"));
  await page.keyboard.type("PDF图表框选批注");
  await page.keyboard.press("Enter");
  await page.getByTestId("code-picker-popover").waitFor({ state: "detached" });
  await page.locator('[data-testid^="pdf-region-"]').first().waitFor();
  const pdfRegionsSaved = store
    .listQuotations(project.slug)
    .filter((q) => q.target.kind === "pdf_region");
  assert.ok(pdfRegionsSaved.length >= 1, "Box-select must persist a pdf_region quotation");

  await page.getByTestId("right-col").locator(".region-image img").first().click();
  await page.getByRole("dialog", {name:"区域预览"}).getByTestId("evidence-image").click();
  await expectPng();

  // Stay in box mode. The drawing layer must yield to code drags, then accept gestures again.
  await page.mouse.move(capBox.x + 60, capBox.y + 235);
  await page.mouse.down();
  await page.mouse.move(capBox.x + 220, capBox.y + 290, { steps: 6 });
  await page.mouse.up();
  await dragPdfCode(code1Row, page.locator(".pdf-region-box.pending"));
  await page.getByTestId("code-picker-popover").waitFor({ state: "detached" });
  const region = pdfDetail().quotations.find(q => q.target.kind === "pdf_region" &&
    !pdfRegionsSaved.some(old => old.quotation_id === q.quotation_id));
  assert.ok(region, "Dropping on the preview must create a new region");
  const regionBox = page.getByTestId(`pdf-region-${region.quotation_id}`);
  await dragPdfCode(page.getByTestId(`code-row-${leafNode.code_id}`), regionBox);
  await page.getByText(/已为片段追加编码/).waitFor();
  assert.deepEqual(pdfDetail().codings.find(c => c.quotation_id === region.quotation_id).code_ids,
    [code1.code_id, leafNode.code_id]);
  assert.equal(await cap1.evaluate(el => getComputedStyle(el).pointerEvents), "auto");

  // (d) Switch to Text View -> verifies literal verbatim rendering (preserves '# Literal Heading' without Markdown stripping) & switch back
  await readerSetting("pdf-switch-text-btn");
  await page.getByTestId("pdf-literal-block-page-1").waitFor();
  const literalInfo = await page.getByTestId("pdf-literal-block-page-1").evaluate((el) => ({
    textContent: el.textContent ?? "",
    innerText: el.innerText ?? "",
    html: el.innerHTML,
  }));
  assert.ok(
    literalInfo.textContent.includes("# Literal Heading"),
    `PDF text view must preserve '#' verbatim without Markdown stripping (got: ${JSON.stringify(literalInfo)})`,
  );
  await page.getByTestId("pdf-view-mode-btn").click();
  await page.getByTestId("pdf-original-reader").waitFor();

  await page.getByTestId("pdf-switch-reflow").click();
  const flow = page.getByTestId("pdf-reflow-reader");
  await flow.locator(".reflow-figure img").waitFor();
  assert.equal(await flow.locator('mark[data-qid="'+saved.quotations[0].quotation_id+'"]').innerText(),"academic text");
  await flow.evaluate(el=>{
    const span = [...el.querySelectorAll("[data-start]")].find(s=>s.textContent.includes("on page one"));
    const start = span.textContent.indexOf("on page one");
    const selection = window.getSelection();
    selection.setBaseAndExtent(span.firstChild,start,span.firstChild,start+11);
    span.dispatchEvent(new MouseEvent("mouseup",{bubbles:true}));
  });
  await page.getByTestId("code-picker-segment-memo").waitFor();
  await page.getByTestId("copy-options").click();
  await page.getByTestId("evidence-clean").click();
  await page.waitForFunction(async ()=>(await navigator.clipboard.readText())==="on page one");
  await code1Row.dragTo(flow.locator("mark.pending-highlight").first());
  await page.getByTestId("code-picker-popover").waitFor({state:"detached"});
  const fromFlow = pdfDetail().quotations.find(q=>q.target.exact==="on page one");
  assert.ok(fromFlow);
  await page.getByTestId("pdf-view-mode-btn").click();
  await page.getByTestId("pdf-hl-"+fromFlow.quotation_id).first().waitFor();
  // 38. LeftCodeTree source-group filter: group bar scopes visible codes & counts cleanly
  const pdfOnlyCode = await store.addCode(project.slug, { name: "仅PDF分组测试码" });
  const otherOnlyCode = await store.addCode(project.slug, { name: "未入PDF分组码" });
  await store.updateSourceState(project.slug, pdfId, { fields: { group: "PDF论文组" } });
  await store.upsertCoding(project.slug, {
    source_id: pdfId,
    target: { kind: "whole_source" },
    code_ids: [pdfOnlyCode.code_id],
    memo: "PDF分组过滤验证",
  });
  await page.reload({ waitUntil: "networkidle" });
  await page.getByTestId("code-tree-group-bar").waitFor();
  await page.getByTestId(`code-row-${pdfOnlyCode.code_id}`).waitFor();
  await page.getByTestId(`code-row-${otherOnlyCode.code_id}`).waitFor();
  await page.getByTestId("code-tree-group-PDF论文组").click();
  await page.getByTestId(`code-row-${pdfOnlyCode.code_id}`).waitFor();
  await page.waitForFunction(
    (cid) => !document.querySelector(`[data-testid="code-row-${cid}"]`),
    otherOnlyCode.code_id,
  );
  await page.getByTestId("code-tree-group-all").click();
  await page.getByTestId(`code-row-${otherOnlyCode.code_id}`).waitFor();

  // 39. WP-2 bilingual i18n: English mode traverses core views with zero Han residue,
  // and the language switcher switches en <-> zh instantly with localStorage/URL persistence.
  const enTraceFile = path.join(fixtureDir, "global-theory-session.jsonl");
  fs.writeFileSync(
    enTraceFile,
    [
      JSON.stringify({
        role: "user",
        content: "Compare Archer's analytical dualism with Giddens's structuration theory.",
        duration_ms: 300,
      }),
      JSON.stringify({
        role: "assistant",
        content:
          "Analytical dualism separates structure and agency over time, while structuration theory treats structure as instantiated in practice.",
        model: "example-model",
        duration_ms: 1200,
        output_tokens: 42,
      }),
    ].join("\n") + "\n",
    "utf8",
  );
  const enProject = await store.initProject("Global Theory Review", { slug: "global-theory-review" });
  const enImported = await importPathIntoStore(store, enTraceFile, { project_slug: enProject.slug });
  const enCode = await store.addCode(enProject.slug, {
    name: "Overclaim",
    color: "#3f7d52",
    definition: "Claims more than the evidence supports.",
  });
  await store.addCode(enProject.slug, {
    name: "Nuanced Tension",
    color: "#a87a28",
    definition: "Names the irreducible tension.",
  });
  await store.upsertCoding(enProject.slug, {
    source_id: enImported.meta.source_id,
    target: { kind: "whole_source" },
    code_ids: [enCode.code_id],
    memo: "Boundary case marker.",
  });

  const enPage = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const enConsoleErrors = [];
  const enPageErrors = [];
  const enDialogEvents = [];
  enPage.on("console", (msg) => {
    if (msg.type() === "error") enConsoleErrors.push(msg.text());
  });
  enPage.on("pageerror", (err) => enPageErrors.push(String(err)));
  enPage.on("dialog", (dlg) => {
    enDialogEvents.push(dlg.message());
    void dlg.dismiss();
  });

  async function enWorkspaceAction(id) {
    if (!(await enPage.getByTestId(id).isVisible())) {
      await enPage.getByTestId("global-misc-btn").click();
    }
    await enPage.getByTestId(id).click();
    if (await enPage.getByTestId("global-misc-popover").isVisible()) {
      await enPage.getByTestId("global-misc-btn").click();
    }
  }

  async function enVisibleUiText() {
    return await enPage.evaluate(() => {
      const skipSelectors = [
        "script", "style", "noscript", "textarea",
        ".t-prose", ".seg-text", ".sheet-excerpt", ".org-ev-excerpt", ".org-ev-src",
        ".memo-content", "[data-testid='memo-tiptap-editor']", "[data-testid='memo-raw-textarea']",
        ".reader-content", ".pdf-page", ".markdown-body", ".agent-md",
        ".import-row-body", ".import-preview-title", ".import-preview-meta", ".import-prev-turn-text",
      ];
      const skipped = (el) => skipSelectors.some((sel) => el.closest(sel));
      const chunks = [];
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        const node = walker.currentNode;
        const el = node.parentElement;
        if (!el || skipped(el)) continue;
        const text = node.textContent || "";
        if (!text.trim()) continue;
        const cs = getComputedStyle(el);
        if (cs.display === "none" || cs.visibility === "hidden" || cs.opacity === "0") continue;
        chunks.push(text);
      }
      for (const el of document.querySelectorAll("input[placeholder], textarea[placeholder], [title], [aria-label]")) {
        if (skipped(el)) continue;
        const cs = getComputedStyle(el);
        if (cs.display === "none" || cs.visibility === "hidden") continue;
        for (const attr of ["placeholder", "title", "aria-label"]) {
          const v = el.getAttribute(attr);
          if (v) chunks.push(v);
        }
      }
      return chunks.join("\n");
    });
  }

  async function assertEnglishNoHan(step) {
    const text = await enVisibleUiText();
    const found = text.match(/[\u4e00-\u9fff]+/g);
    assert.equal(found, null, step + ": English UI must contain no Han characters (found: " + (found ? found.slice(0, 12).join(" | ") : "") + ")");
    return text;
  }

  await enPage.goto(baseUrl + "/?lang=en&project=global-theory-review", { waitUntil: "networkidle" });
  await enPage.getByTestId("left-col-1").waitFor();
  await enPage.waitForSelector("#turn-1");
  await enPage.getByTestId("right-col").waitFor();
  assert.equal(await enPage.evaluate(() => document.documentElement.lang), "en", "?lang=en must set <html lang=en>");
  await assertEnglishNoHan("left nav / reader / right rail");

  // Project menu + language switcher: English mode, then instant switch to Chinese.
  await enPage.getByTestId("project-menu-btn").click();
  await enPage.getByTestId("project-menu-popover").waitFor();
  await assertEnglishNoHan("project menu");
  const enSwitcherText = await enPage.getByTestId("language-switcher").innerText();
  assert.ok(enSwitcherText.includes("Language"), "English switcher label must be English: " + enSwitcherText);

  await enPage.getByTestId("lang-zh-btn").click();
  assert.equal(await enPage.evaluate(() => document.documentElement.lang), "zh-CN", "Switch to zh must update <html lang=zh-CN>");
  assert.equal(await enPage.evaluate(() => window.localStorage.getItem("alt-review-locale")), "zh", "Switch to zh must persist in localStorage");
  await enPage.getByTestId("language-switcher").filter({ hasText: "语言" }).waitFor();
  const zhSwitcherText = await enPage.getByTestId("language-switcher").innerText();
  assert.ok(zhSwitcherText.includes("语言") && zhSwitcherText.includes("中文"), "Chinese switcher label must switch instantly: " + zhSwitcherText);
  const projectMenuItemZh = await enPage.getByTestId("new-project-menu-item").innerText();
  const projectMenuItemHan = projectMenuItemZh.match(/[\u4e00-\u9fff]/);
  assert.ok(projectMenuItemHan, "UI copy must switch to Chinese immediately: " + projectMenuItemZh);

  // Reload persists Chinese via URL param; navigating without ?lang persists via localStorage.
  await enPage.reload({ waitUntil: "networkidle" });
  await enPage.getByTestId("left-col-1").waitFor();
  assert.equal(await enPage.evaluate(() => document.documentElement.lang), "zh-CN", "Reload must keep Chinese locale");
  await enPage.goto(baseUrl + "/?project=global-theory-review", { waitUntil: "networkidle" });
  await enPage.getByTestId("left-col-1").waitFor();
  await enPage.waitForSelector("#turn-1");
  assert.equal(await enPage.evaluate(() => document.documentElement.lang), "zh-CN", "LocalStorage locale must survive navigation without ?lang");

  // Switch back to English -> persist across reload without ?lang.
  await enPage.getByTestId("project-menu-btn").click();
  await enPage.getByTestId("project-menu-popover").waitFor();
  await enPage.getByTestId("lang-en-btn").click();
  assert.equal(await enPage.evaluate(() => document.documentElement.lang), "en", "Switch back to en must update <html lang=en>");
  assert.equal(await enPage.evaluate(() => window.localStorage.getItem("alt-review-locale")), "en", "Switch back to en must persist in localStorage");
  await enPage.keyboard.press("Escape");
  await enPage.getByTestId("project-menu-popover").waitFor({ state: "detached" });
  await enPage.reload({ waitUntil: "networkidle" });
  await enPage.getByTestId("left-col-1").waitFor();
  await enPage.waitForSelector("#turn-1");
  assert.equal(await enPage.evaluate(() => document.documentElement.lang), "en", "Reload without ?lang must keep English from localStorage");
  await enPage.getByTestId("right-col").waitFor();
  await assertEnglishNoHan("left nav / reader / right rail (after switch back)");

  // Segments sheet views.
  await enWorkspaceAction("mode-sheet-btn");
  await enPage.getByTestId("sheet-view-codings").waitFor();
  await assertEnglishNoHan("segments sheet (codings)");
  await enPage.getByTestId("sheet-view-triage").click();
  await enPage.getByTestId("sheet-triage-table").waitFor();
  await assertEnglishNoHan("segments sheet (triage)");
  await enPage.getByTestId("sheet-view-code-focus").click();
  await enPage.getByTestId("sheet-code-focus-view").waitFor();
  await assertEnglishNoHan("segments sheet (code focus)");

  // Code organizer.
  await enWorkspaceAction("mode-organize-btn");
  await enPage.locator('[data-testid="org-canvas-view"], [data-testid="org-split-view"]').first().waitFor();
  await assertEnglishNoHan("code organizer");
  if (await enPage.getByTestId("organize-mode-split").isVisible()) {
    await enPage.getByTestId("organize-mode-split").click();
    await enPage.getByTestId("org-split-view").waitFor();
    await assertEnglishNoHan("code organizer (Side-by-Side)");
  }

  // Memo workspace.
  await enWorkspaceAction("mode-memo-btn");
  await enPage.getByTestId("memo-workspace").waitFor();
  await assertEnglishNoHan("memo workspace");

  // Import panel from left nav.
  await enWorkspaceAction("mode-reader-btn");
  await enPage.getByTestId("open-import-btn").waitFor();
  await enPage.getByTestId("open-import-btn").click();
  await enPage.getByTestId("import-dialog").waitFor();
  // Scan Recent tab UI chrome with user-data row/preview bodies stripped, then Files tab.
  await enPage.getByTestId("import-dialog").waitFor();
  await assertEnglishNoHan("import dialog (Recent)");
  await enPage.getByTestId("import-tab-files").click();
  await enPage.getByTestId("import-dropzone").waitFor();
  await assertEnglishNoHan("import dialog (Files)");
  await enPage.keyboard.press("Escape");
  await enPage.getByTestId("import-dialog").waitFor({ state: "detached" });

  // Export modals via project menu.
  await enPage.getByTestId("project-menu-btn").click();
  await enPage.getByTestId("export-html-btn").click();
  await enPage.getByTestId("export-html-modal").waitFor();
  await assertEnglishNoHan("export HTML modal");
  await enPage.keyboard.press("Escape");
  await enPage.getByTestId("export-html-modal").waitFor({ state: "detached" });

  await enPage.getByTestId("project-menu-btn").click();
  await enPage.getByTestId("export-qdpx-btn").click();
  await enPage.getByTestId("export-qdpx-modal").waitFor();
  await enPage.getByTestId("export-qdpx-report").waitFor();
  await assertEnglishNoHan("export QDPX modal");
  await enPage.keyboard.press("Escape");
  await enPage.getByTestId("export-qdpx-modal").waitFor({ state: "detached" });

  assert.equal(enConsoleErrors.length, 0, "English page console errors: " + enConsoleErrors.join("; "));
  assert.equal(enPageErrors.length, 0, "English page errors: " + enPageErrors.join("; "));
  assert.equal(enDialogEvents.length, 0, "English page browser dialogs: " + enDialogEvents.join("; "));
  console.log("WP-2 bilingual i18n E2E: EN zero-Han residue + switcher/persistence PASSED.");

  // 40. WP-4: 44px persistent ActivitySpine + Markdown 0px top bar + PDF 32px slim bar + unified SourceActionsMenu
  const wp4MdPath = path.join(fixtureDir, "wp4-markdown.md");
  fs.writeFileSync(
    wp4MdPath,
    "# WP4 Markdown Note\n\nPlain markdown paragraph for zero top bar verification.\n",
    "utf8",
  );
  const wp4Project = await store.initProject("WP4 Layout Check", { slug: "wp4-check" });
  await importPathIntoStore(store, wp4MdPath, { project_slug: wp4Project.slug });
  await importPathIntoStore(store, pdfPath, { project_slug: wp4Project.slug });
  const wp4Sources = store.listSources(wp4Project.slug);
  const wp4MdTitle = wp4Sources.find((s) => s.harness !== "pdf")?.title;
  const wp4PdfTitle = wp4Sources.find((s) => s.harness === "pdf")?.title;
  assert.ok(wp4MdTitle && wp4PdfTitle, "WP-4 fixture project must have one markdown and one PDF source");

  const wp4Page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const wp4ConsoleErrors = [];
  const wp4PageErrors = [];
  wp4Page.on("console", (msg) => {
    if (msg.type() === "error") wp4ConsoleErrors.push(msg.text());
  });
  wp4Page.on("pageerror", (err) => wp4PageErrors.push(String(err)));
  await wp4Page.goto(baseUrl + "/?lang=zh&project=wp4-check", { waitUntil: "networkidle" });
  await wp4Page.getByTestId("activity-spine").waitFor();

  // (a) Plan 01 iron rule: Markdown reader has strictly zero persistent top bar
  await wp4Page.getByTestId("left-col-1").locator(".f-row").filter({ hasText: wp4MdTitle }).first().click();
  await wp4Page.locator(".stage-inner .doc-head").waitFor();
  assert.equal(await wp4Page.locator(".pdf-slim-bar").count(), 0, "Markdown must render zero .pdf-slim-bar");
  assert.equal(await wp4Page.locator(".reader-tools").count(), 0, "Legacy .reader-tools must be fully removed");
  assert.equal(await wp4Page.locator(".whisper-corner").count(), 0, "Legacy .whisper-corner must be fully removed");
  assert.equal(await wp4Page.locator(".whisper-tray").count(), 0, "Legacy .whisper-tray must be fully removed");
  await wp4Page.getByTestId("source-actions-btn").waitFor();

  // (b) Persistent 44px ActivitySpine across all 5 workspace views; Sheet keeps project menu + 1-step language switch
  const wp4SpineWidth = async () =>
    Math.round(
      await wp4Page.getByTestId("activity-spine").evaluate((el) => el.getBoundingClientRect().width),
    );
  for (const [label, testid] of [
    ["Reader", "mode-reader-btn"],
    ["Dual", "mode-dual-btn"],
    ["Sheet", "mode-sheet-btn"],
    ["Organize", "mode-organize-btn"],
    ["Memo", "mode-memo-btn"],
  ]) {
    await wp4Page.getByTestId(testid).click();
    await wp4Page.getByTestId("activity-spine").waitFor();
    assert.equal(await wp4SpineWidth(), 44, `ActivitySpine must stay 44px wide in ${label}`);
    assert.equal(await wp4Page.getByTestId("activity-spine").isVisible(), true, `ActivitySpine must stay visible in ${label}`);
  }
  await wp4Page.getByTestId("mode-sheet-btn").click();
  await wp4Page.getByTestId("analysis-sheet").waitFor();
  await wp4Page.getByTestId("project-menu-btn").click();
  await wp4Page.getByTestId("project-menu-popover").waitFor();
  assert.equal(await wp4Page.locator(".sheet-nav").count(), 0, "Sheet must no longer render .sheet-nav");
  await wp4Page.getByTestId("spine-lang-btn").click();
  assert.equal(await wp4Page.evaluate(() => document.documentElement.lang), "en", "Sheet must switch to English in 1 step");
  await wp4Page.getByTestId("spine-lang-btn").click();
  assert.equal(await wp4Page.evaluate(() => document.documentElement.lang), "zh-CN", "Sheet must switch back to Chinese in 1 step");
  await wp4Page.keyboard.press("Escape");
  await wp4Page.getByTestId("project-menu-popover").waitFor({ state: "detached" });

  // (c) Organize header zero collision with navigation / zero header overflow
  await wp4Page.getByTestId("mode-organize-btn").click();
  await wp4Page.getByTestId("code-organize-workbench").waitFor();
  const orgCollisions = await wp4Page.evaluate(() => {
    const header = document.querySelector(".org-header");
    if (!header) return ["missing .org-header"];
    const rect = (el) => el.getBoundingClientRect();
    const overlaps = (a, b) =>
      a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;
    const navEls = [
      ...document.querySelectorAll(".activity-spine"),
      ...document.querySelectorAll(".activity-spine button"),
      ...document.querySelectorAll(".rail-col"),
    ];
    const hr = rect(header);
    const issues = [];
    for (const ctl of header.querySelectorAll("button, input, select")) {
      const cr = rect(ctl);
      if (cr.width === 0 || cr.height === 0) continue;
      if (cr.left < hr.left - 1 || cr.right > hr.right + 1) issues.push("header control overflows header");
      for (const nav of navEls) {
        const nr = rect(nav);
        if (nr.width === 0 || nr.height === 0) continue;
        if (overlaps(cr, nr)) issues.push("header control overlaps navigation: " + (ctl.getAttribute("data-testid") || ctl.className));
      }
    }
    return issues;
  });
  assert.deepEqual(orgCollisions, [], "Organize header must not collide with navigation: " + JSON.stringify(orgCollisions));

  // (d) PDF slim bar: present only on PDF, collapsible, unified SourceActionsMenu reaches whole-source/original/raw text
  await wp4Page.getByTestId("mode-reader-btn").click();
  await wp4Page.getByTestId("left-col-1").locator(".f-row").filter({ hasText: wp4PdfTitle }).first().click();
  await wp4Page.getByTestId("pdf-original-reader").waitFor();
  const wp4Slim = wp4Page.locator(".pdf-slim-bar");
  await wp4Slim.waitFor();
  const slimHeight = Math.round(await wp4Slim.evaluate((el) => el.getBoundingClientRect().height));
  assert.ok(slimHeight <= 34, `PDF slim bar must be a single thin 32px row at desktop width (got ${slimHeight}px)`);
  await wp4Page.getByTestId("pdf-bar-toggle-btn").click();
  assert.equal(await wp4Page.locator(".pdf-slim-bar").count(), 0, "Collapsed PDF bar must unmount");
  await wp4Page.getByTestId("pdf-collapsed-chip").waitFor();
  const chipText = await wp4Page.getByTestId("pdf-collapsed-chip").innerText();
  assert.ok(/p\.\d+\/\d+/.test(chipText), `Collapsed chip must show p.N/M page counter (got ${chipText})`);
  await wp4Page.getByTestId("pdf-collapsed-chip").click();
  await wp4Page.locator(".pdf-slim-bar").waitFor();
  await wp4Page.getByTestId("source-actions-btn").click();
  await wp4Page.getByTestId("whole-source-code-btn").waitFor();
  await wp4Page.getByTestId("open-original-file-btn").waitFor();
  await wp4Page.getByTestId("pdf-switch-text-btn").click();
  await wp4Page.locator(".pdf-text-chip").waitFor();
  assert.equal(await wp4Page.locator(".pdf-slim-bar").count(), 1, "PDF slim bar must stay mounted in raw-text fallback");
  await wp4Page.getByTestId("pdf-view-mode-btn").click();
  await wp4Page.getByTestId("pdf-original-reader").waitFor();
  await wp4Page.getByTestId("left-col-1").locator(".f-row").filter({ hasText: wp4MdTitle }).first().click();
  await wp4Page.getByTestId("pdf-original-reader").waitFor({ state: "detached" });
  await wp4Page.locator(".stage-inner .doc-head").waitFor();
  assert.equal(await wp4Page.locator(".pdf-slim-bar").count(), 0, "Switching back to Markdown must immediately unmount .pdf-slim-bar");

  // (e) Narrow 1120x800 English with all three columns open: zero horizontal clipping in PDF slim bar / ActivitySpine
  const wp4EnPage = await browser.newPage({ viewport: { width: 1120, height: 800 } });
  const wp4EnConsoleErrors = [];
  const wp4EnPageErrors = [];
  wp4EnPage.on("console", (msg) => {
    if (msg.type() === "error") wp4EnConsoleErrors.push(msg.text());
  });
  wp4EnPage.on("pageerror", (err) => wp4EnPageErrors.push(String(err)));
  await wp4EnPage.goto(baseUrl + "/?lang=en&project=wp4-check", { waitUntil: "networkidle" });
  await wp4EnPage.getByTestId("activity-spine").waitFor();
  for (const rail of ["left-col-1", "left-col-2", "right-col"]) {
    const folded = await wp4EnPage.getByTestId(rail).evaluate((el) => el.classList.contains("folded"));
    assert.equal(folded, false, `${rail} must be open for the narrow EN three-column check`);
  }
  await wp4EnPage.getByTestId("left-col-1").locator(".f-row").filter({ hasText: wp4PdfTitle }).first().click();
  await wp4EnPage.getByTestId("pdf-slim-bar").waitFor();
  await wp4EnPage.getByTestId("pdf-original-reader").waitFor();
  await wp4EnPage.waitForFunction(() => {
    const mid = document.querySelector(".pdf-slim-mid");
    return Boolean(mid && mid.querySelector(".pdf-toolbar"));
  });
  const narrow = await wp4EnPage.evaluate(() => {
    const vw = window.innerWidth;
    const issues = [];
    const checkRoot = (name, root) => {
      if (!root) {
        issues.push(name + " missing");
        return;
      }
      const rr = root.getBoundingClientRect();
      if (rr.left < -0.5 || rr.right > vw + 0.5) {
        issues.push(name + " container outside viewport");
      }
      if (root.scrollWidth > root.clientWidth + 1) {
        issues.push(name + " horizontal overflow " + root.scrollWidth + ">" + root.clientWidth);
      }
      for (const el of root.querySelectorAll("*")) {
        const cs = getComputedStyle(el);
        if (cs.display === "none" || cs.visibility === "hidden") continue;
        const r = el.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) continue;
        if (r.left < -0.5 || r.right > vw + 0.5) {
          issues.push(name + " child clipped: " + (el.getAttribute("data-testid") || el.className || el.tagName) + " " + Math.round(r.left) + ".." + Math.round(r.right));
        }
      }
    };
    const spine = document.querySelector('[data-testid="activity-spine"]');
    const bar = document.querySelector('[data-testid="pdf-slim-bar"]');
    checkRoot("spine", spine);
    checkRoot("pdf-slim-bar", bar);
    const mid = document.querySelector(".pdf-slim-mid");
    if (mid && mid.scrollWidth > mid.clientWidth + 1) {
      issues.push("pdf-slim-mid horizontal clipping " + mid.scrollWidth + ">" + mid.clientWidth);
    }
    const toolbar = document.querySelector(".pdf-toolbar");
    if (toolbar && toolbar.getBoundingClientRect().right > vw + 0.5) {
      issues.push("pdf-toolbar overflows viewport");
    }
    return {
      issues,
      spineWidth: spine ? Math.round(spine.getBoundingClientRect().width) : 0,
      barWidth: bar ? Math.round(bar.getBoundingClientRect().width) : 0,
      barHeight: bar ? Math.round(bar.getBoundingClientRect().height) : 0,
      centerWidth: Math.round((document.querySelector("main.center")?.getBoundingClientRect().width) ?? 0),
    };
  });
  assert.equal(narrow.spineWidth, 44, "Narrow EN ActivitySpine must remain 44px");
  assert.ok(narrow.centerWidth > 0 && narrow.barWidth <= narrow.centerWidth + 1, "PDF slim bar must fit inside the center column");
  assert.deepEqual(narrow.issues, [], "Narrow EN PDF slim bar / ActivitySpine must not clip horizontally: " + JSON.stringify(narrow));

  // (f) DualTraceReader toolbar wraps without horizontal clipping at 1120px English
  await wp4EnPage.getByTestId("mode-dual-btn").click();
  await wp4EnPage.getByTestId("dual-trace-reader").waitFor();
  const dualIssues = await wp4EnPage.evaluate(() => {
    const tb = document.querySelector(".dual-reader-toolbar");
    if (!tb) return ["missing .dual-reader-toolbar"];
    const issues = [];
    if (tb.scrollWidth > tb.clientWidth + 1) {
      issues.push("dual-reader-toolbar horizontal overflow " + tb.scrollWidth + ">" + tb.clientWidth);
    }
    const vw = window.innerWidth;
    for (const el of tb.querySelectorAll("button, span, div")) {
      const cs = getComputedStyle(el);
      if (cs.display === "none" || cs.visibility === "hidden") continue;
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      if (r.left < -0.5 || r.right > vw + 0.5) {
        issues.push("dual toolbar child clipped: " + (el.getAttribute("data-testid") || el.className || el.tagName));
      }
    }
    return issues;
  });
  assert.deepEqual(dualIssues, [], "Dual reader toolbar must wrap without horizontal clipping at 1120px EN: " + JSON.stringify(dualIssues));

  assert.equal(wp4ConsoleErrors.length, 0, "WP-4 page console errors: " + wp4ConsoleErrors.join("; "));
  assert.equal(wp4PageErrors.length, 0, "WP-4 page errors: " + wp4PageErrors.join("; "));
  assert.equal(wp4EnConsoleErrors.length, 0, "WP-4 narrow EN console errors: " + wp4EnConsoleErrors.join("; "));
  assert.equal(wp4EnPageErrors.length, 0, "WP-4 narrow EN page errors: " + wp4EnPageErrors.join("; "));
  console.log("WP-4 structural E2E: zero-topbar Markdown + persistent 44px spine + zero-collision Organize + PDF slim bar + narrow EN no overflow PASSED.");

  assert.equal(consoleErrors.length, 0, `Console errors: ${consoleErrors.join("; ")}`);
  assert.equal(pageErrors.length, 0, `Page errors: ${pageErrors.join("; ")}`);
  assert.equal(dialogEvents.length, 0, `Browser dialogs triggered: ${dialogEvents.join("; ")}`);

  console.log("WP4 + WP-B..G + Track F5 + v0.2.1..v0.3.2 + WP-2 + WP-4-IA Playwright E2E: ALL 40 ASSERTION GROUPS PASSED (0 console/page/dialog errors).");
} finally {
  await browser.close();
  server.close();
  if (typeof store.close === "function") store.close();
  try {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  } catch {
    // Windows SQLite WAL handle may linger briefly
  }
}
