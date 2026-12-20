import { resolveQuotationEvidence } from "./quotation-evidence.js";
import { quotedIds } from "./memos.js";
import type { WorkspaceStore } from "./store.js";
import type { CodeNode } from "./types.js";

export interface ExportProjectHtmlOptions {
  source_ids?: string[];
  code_ids?: string[];
  include_memos?: boolean;
  include_exemplars?: boolean;
  title?: string;
}

function descendants(codes: readonly CodeNode[], ids: readonly string[]): Set<string> {
  const result = new Set(ids);
  for (let size = -1; size !== result.size;) {
    size = result.size;
    for (const code of codes) {
      if (code.parent_id && result.has(code.parent_id)) result.add(code.code_id);
    }
  }
  return result;
}

function escapeHtml(text: string): string {
  const escapes: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
  return text.replace(/[&<>"']/g, (char) => escapes[char]);
}

export function exportProjectHtml(store: WorkspaceStore, projectSlug: string, opts: ExportProjectHtmlOptions = {}): string {
  const project = store.getProject(projectSlug);
  const title = opts.title?.trim() || project.name;
  const allCodes = store.getCodebook(projectSlug).codes.filter((code) => !code.merged_into);
  const selectedCodes = opts.code_ids === undefined ? null : descendants(allCodes, opts.code_ids);
  const codes = allCodes.filter((code) => !selectedCodes || selectedCodes.has(code.code_id));
  const codeIds = new Set(codes.map((code) => code.code_id));
  const requestedSources = opts.source_ids === undefined ? null : new Set(opts.source_ids);
  const activeSources = store.listSourceMetas(projectSlug).filter((source) =>
    !source.trashed_at && (!requestedSources || requestedSources.has(source.source_id)));
  const activeIds = new Set(activeSources.map((source) => source.source_id));
  const codings = store.listCodings(projectSlug).filter((coding) => activeIds.has(coding.source_id) &&
    (!selectedCodes || coding.code_ids.some((id) => codeIds.has(id))));
  const exemplars = opts.include_exemplars === false ? [] : store.listExemplars(projectSlug).filter((item) =>
    activeIds.has(item.source_id) && codeIds.has(item.code_id));
  const evidenceSources = new Set([...codings, ...exemplars].map((item) => item.source_id));
  const sources = activeSources.filter((source) => !selectedCodes || evidenceSources.has(source.source_id));
  const sourceIds = new Set(sources.map((source) => source.source_id));
  const quotations = store.listQuotations(projectSlug).filter((quote) => sourceIds.has(quote.source_id));
  const quotationIds = new Set(quotations.map((quote) => quote.quotation_id));
  const evidenceIds = new Set([...codings, ...exemplars].map((item) => item.quotation_id));
  const codingByQuote = new Map(codings.map((coding) => [coding.quotation_id, coding]));
  const memos = opts.include_memos === false ? [] : store.listMemos(projectSlug).filter((memo) => {
    const links = quotedIds(memo.markdown);
    if (requestedSources && !links.some((qid) => quotationIds.has(qid))) return false;
    if (!selectedCodes) return true;
    return memo.scope === "code" ? !!memo.code_id && codeIds.has(memo.code_id)
      : links.some((qid) => evidenceIds.has(qid));
  });

  const data = {
    codes: codes.map(({ code_id, parent_id, name, definition }) => ({
      code_id, parent_id: parent_id && codeIds.has(parent_id) ? parent_id : null, name, definition,
      descendants: [...descendants(codes, [code_id])],
    })),
    sources: sources.map(({ source_id, title, harness, content_kind }) => {
      const blocks = store.getSourceBlocks(projectSlug, source_id);
      const byId = new Map(blocks.map((block) => [block.block_id, block]));
      return {
        source_id, title, harness,
        blocks: blocks.map((block, index) => {
          const { block_id, kind, turn_idx, content, tool_name, meta_kind, role } = block;
          const page = block.fields?.page_number;
          const label = content_kind === "document"
            ? (typeof page === "number" ? "p." + page : "§" + (index + 1))
            : "Turn " + turn_idx + " · " + (kind === "message" ? role : kind) +
              (tool_name ? " · " + tool_name : "") + (kind === "meta" && meta_kind ? " · " + meta_kind : "");
          return { block_id, kind, content, label };
        }),
        quotations: quotations.filter((quote) => quote.source_id === source_id).map((quote) => {
          const coding = codingByQuote.get(quote.quotation_id);
          return {
            quotation_id: quote.quotation_id, target: quote.target,
            ...resolveQuotationEvidence(quote, byId),
            coding: coding ? { code_ids: coding.code_ids.filter((id) => codeIds.has(id)), memo: coding.memo } : null,
          };
        }),
      };
    }),
    memos: memos.map(({ title, code_id, markdown }) => ({ title, code_id, markdown })),
    exemplars: exemplars.filter((item) => quotationIds.has(item.quotation_id)).map(({ code_id, quotation_id, role, rationale }) =>
      ({ code_id, quotation_id, role, rationale })),
  };
  const jsonEscapes: Record<string, string> = {
    "<": "\\u003c", ">": "\\u003e", "&": "\\u0026", "\u2028": "\\u2028", "\u2029": "\\u2029",
  };
  const payload = JSON.stringify(data).replace(/[<>&\u2028\u2029]/g, (char) => jsonEscapes[char]);
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'">
<title>${escapeHtml(title)}</title>
<style>${styles}</style>
</head>
<body>
<header><h1>${escapeHtml(title)}</h1></header>
<div class="layout">
  <aside>
    <label for="code">Code</label><select id="code"></select>
    <label for="source">Source</label><select id="source"></select>
    <section id="memos"></section>
    <section id="cases"></section>
  </aside>
  <main id="transcript"></main>
</div>
<script type="application/json" id="alt-review-data">${payload}</script>
<script>${script}</script>
</body>
</html>`;
}

const styles = `
:root{--fs-reading:14px;--canvas:#f8f8f7;--panel:#f2f2f0;--panel-soft:#f5f5f3;--surface:#ffffff;--ink:#141413;--ink-soft:#2c2c2a;--text-2:#565652;--text-3:#868680;--hairline:#e2e2df;--hairline-soft:#ecece9;--hairline-strong:#cacac5;--exemplar-bg:#f8f4eb;--exemplar-border:#ddd3bd;--mark-bg:#f3ead2;--font-sans:Inter,-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Noto Sans SC",sans-serif;--font-mono:"JetBrains Mono","Fira Code",ui-monospace,SFMono-Regular,Menlo,monospace;font-family:var(--font-sans);color:var(--ink);background:var(--canvas);font-size:var(--fs-reading);line-height:1.6}
@media(prefers-color-scheme:dark){:root{--canvas:#141413;--panel:#191918;--panel-soft:#1d1d1b;--surface:#21211f;--ink:#ededeb;--ink-soft:#d4d4cf;--text-2:#a2a29b;--text-3:#73736d;--hairline:#2d2d2a;--hairline-soft:#242422;--hairline-strong:#3f3f3a;--exemplar-bg:#242018;--exemplar-border:#4a3f28;--mark-bg:#3c331e}}
*{box-sizing:border-box}
body{margin:0;background:var(--canvas);color:var(--ink)}
header{padding:0 clamp(1rem,3vw,2.5rem);min-height:44px;display:flex;align-items:center;border-bottom:1px solid var(--hairline);background:var(--panel-soft)}
h1,h2,h3,p{margin:0 0 .65rem}
h1{font-family:var(--font-sans);font-size:15px;font-weight:600;letter-spacing:-0.01em;margin:0}
h2{font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:.06em;color:var(--text-3);padding-bottom:6px;border-bottom:1px solid var(--hairline-soft);margin-bottom:.75rem}
.layout{display:grid;grid-template-columns:minmax(16rem,21rem) minmax(0,1fr);gap:0;max-width:92rem;margin:auto;min-height:calc(100vh - 44px)}
aside{align-self:start;position:sticky;top:0;max-height:100vh;overflow:auto;padding:1.25rem;background:var(--panel);border-right:1px solid var(--hairline)}
aside section{margin-top:1.25rem}
label{display:block;font-size:10.5px;font-weight:600;text-transform:uppercase;letter-spacing:.06em;color:var(--text-3);margin-bottom:.35rem}
select{width:100%;padding:.42rem .55rem;margin-bottom:.9rem;border:1px solid var(--hairline-strong);border-radius:0;background:var(--surface);color:var(--ink);font:inherit;font-size:12.5px}
main{min-width:0;padding:1.25rem clamp(1rem,3vw,2.25rem);overflow-wrap:anywhere;background:var(--canvas)}
.block{position:relative;margin:.75rem 0;padding:.85rem 1.05rem;background:var(--surface);border:1px solid var(--hairline-soft);border-radius:0}
.block:hover{border-color:var(--hairline)}
.block.cited{border-left:2px solid var(--ink)}
summary{cursor:pointer;font-weight:600;font-size:13px;color:var(--ink)}
.label{font-family:var(--font-mono);font-size:11px;color:var(--text-3);margin-bottom:.35rem;font-variant-numeric:tabular-nums}
.text,.memo-body,.note{white-space:pre-wrap;overflow-wrap:anywhere}
.note{background:var(--exemplar-bg);margin:.5rem 0;padding:.45rem .65rem;border:1px solid var(--exemplar-border);border-left:2px solid var(--ink);font-size:13px}
mark{background:var(--mark-bg);color:inherit;padding:0 1px}
.focus{outline:1.5px solid var(--ink);outline-offset:2px}
button{font-family:var(--font-mono);font-size:11.5px;color:var(--ink);background:var(--panel-soft);border:1px solid var(--hairline-strong);border-radius:0;cursor:pointer;padding:.1rem .4rem}
button:hover{background:var(--surface);border-color:var(--ink)}
.unavailable{color:var(--text-3);font-family:var(--font-mono);font-size:11.5px}
#memos details{padding:.55rem .65rem;background:var(--surface);border:1px solid var(--hairline-soft);margin-bottom:.55rem}
#cases li{margin-bottom:.55rem;font-size:13px}
#cases ul{padding-left:1.15rem}
@media(max-width:740px){.layout{display:block}aside{position:static;max-height:none;border-right:none;border-bottom:1px solid var(--hairline)}main{padding:1rem}}
`;

const script = String.raw`
(() => {
  "use strict";
  const data = JSON.parse(document.getElementById("alt-review-data").textContent);
  const codes = new Map(data.codes.map(code => [code.code_id, code]));
  const quoteSource = new Map();
  for (const source of data.sources) {
    for (const quote of source.quotations) quoteSource.set(quote.quotation_id, source);
  }
  const sourcePicker = document.getElementById("source");
  const codePicker = document.getElementById("code");
  const memoPanel = document.getElementById("memos");
  const casePanel = document.getElementById("cases");
  const transcript = document.getElementById("transcript");
  let anchors = new Map();

  function element(tag, text, className) {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (className) node.className = className;
    return node;
  }
  function option(value, text) {
    const node = element("option", text);
    node.value = value;
    return node;
  }
  function evidenceLink(id, label) {
    if (!quoteSource.has(id)) return element("span", label + " (outside this export)", "unavailable");
    const link = element("button", label);
    link.type = "button";
    link.addEventListener("click", () => jump(id));
    return link;
  }
  function codeCounts(code) {
    const direct = new Set(), branch = new Set(), descendants = new Set(code.descendants);
    for (const source of data.sources) {
      for (const quote of source.quotations) {
        const ids = quote.coding?.code_ids || [];
        if (ids.includes(code.code_id)) direct.add(quote.quotation_id);
        if (ids.some(id => descendants.has(id))) branch.add(quote.quotation_id);
      }
    }
    return direct.size + " (" + branch.size + ")";
  }
  function addCodeOptions(parent, depth) {
    for (const code of data.codes.filter(item => item.parent_id === parent)) {
      codePicker.append(option(code.code_id, "\u00a0\u00a0".repeat(depth) + code.name + "  " + codeCounts(code)));
      addCodeOptions(code.code_id, depth + 1);
    }
  }
  function currentCode() { return codes.get(codePicker.value); }
  function sourceMatches(source, code) {
    const branch = new Set(code.descendants);
    const ids = new Set(source.quotations.map(quote => quote.quotation_id));
    return source.quotations.some(quote => quote.coding?.code_ids.some(id => branch.has(id))) ||
      data.exemplars.some(item => branch.has(item.code_id) && ids.has(item.quotation_id));
  }
  function updateSources(preferred) {
    const code = currentCode();
    const list = data.sources.filter(source => !code || sourceMatches(source, code));
    sourcePicker.replaceChildren(...list.map(source => option(source.source_id, source.title)));
    if (list.some(source => source.source_id === preferred)) sourcePicker.value = preferred;
    sourcePicker.disabled = !list.length;
  }
  function jump(id) {
    const source = quoteSource.get(id);
    if (!source) return;
    const code = currentCode();
    if (code && !sourceMatches(source, code)) {
      codePicker.value = "";
      renderMemos();
      renderCases();
    }
    updateSources(source.source_id);
    render(id);
    const node = anchors.get(id);
    if (node) {
      const details = node.closest("details");
      if (details) details.open = true;
      node.scrollIntoView({ block: "center" });
      node.focus({ preventScroll: true });
    }
  }
  function renderMemos(code) {
    const branch = code ? new Set(code.descendants) : null;
    const memos = data.memos.filter(memo => !branch || !memo.code_id || branch.has(memo.code_id));
    memoPanel.replaceChildren();
    if (!memos.length) return;
    memoPanel.append(element("h2", "Memos"));
    for (const memo of memos) {
      const panel = element("details");
      const body = element("div", undefined, "memo-body");
      let cursor = 0;
      for (const match of memo.markdown.matchAll(/\[\[quote:([a-zA-Z0-9_-]+)\]\]/g)) {
        body.append(document.createTextNode(memo.markdown.slice(cursor, match.index)), evidenceLink(match[1], match[0]));
        cursor = match.index + match[0].length;
      }
      body.append(document.createTextNode(memo.markdown.slice(cursor)));
      panel.append(element("summary", memo.title), body);
      memoPanel.append(panel);
    }
  }
  function renderCases(code) {
    casePanel.replaceChildren();
    if (!code) return;
    const branch = new Set(code.descendants);
    const cases = data.exemplars.filter(item => branch.has(item.code_id));
    if (!cases.length && !code.definition) return;
    casePanel.append(element("h2", cases.length ? "Key Cases" : "Code Definition"));
    if (code.definition) casePanel.append(element("p", code.definition));
    for (const [role, label] of [["typical", "Typical"], ["atypical", "Atypical"], ["close_but_no", "Close but no"]]) {
      const group = cases.filter(item => item.role === role);
      if (!group.length) continue;
      const list = element("ul");
      for (const item of group) {
        const row = element("li");
        const source = quoteSource.get(item.quotation_id);
        row.append(evidenceLink(item.quotation_id, source?.title || item.quotation_id));
        if (item.rationale) row.append(element("div", item.rationale));
        list.append(row);
      }
      casePanel.append(element("h3", label), list);
    }
  }
  function saveAnchor(id, node, focus) {
    if (anchors.has(id)) return;
    anchors.set(id, node);
    node.tabIndex = -1;
    if (id === focus) node.classList.add("focus");
  }
  function renderBlockText(node, block, spans, focus) {
    const edges = [...new Set([0, block.content.length, ...spans.flatMap(quote => [
      quote.anchor.start_offset, quote.anchor.end_offset,
    ])])].sort((a, b) => a - b);
    for (let i = 1; i < edges.length; i++) {
      const start = edges[i - 1], end = edges[i];
      const text = block.content.slice(start, end);
      const hits = spans.filter(quote => quote.anchor.start_offset < end && quote.anchor.end_offset > start);
      if (!hits.length) { node.append(document.createTextNode(text)); continue; }
      const mark = element("mark", text);
      for (const quote of hits) saveAnchor(quote.quotation_id, mark, focus);
      node.append(mark);
    }
  }
  function addNotes(node, quotes, focus, branch) {
    for (const quote of quotes) {
      const ids = (quote.coding?.code_ids || []).filter(id => !branch || quote.quotation_id === focus || branch.has(id));
      const tags = ids.map(id => codes.get(id)?.name).filter(Boolean).join(" · ");
      const memo = quote.coding?.memo;
      const show = !!(tags || memo || quote.quotation_id === focus);
      if (!show && quote.evidence.matched) continue;
      const note = element("div", [tags, memo].filter(Boolean).join("\n") || "Quotation", "note");
      if (quote.target.kind === "pdf_region") {
        note.append(element("p", "PDF p." + quote.target.page_number + " · " + (quote.target.excerpt || "Region")));
      }
      if (!quote.evidence.matched) {
        const warning = quote.evidence.completeness === "partial" ? "Partially located — needs review" : "Location needs review";
        const missing = quote.evidence.missing_excerpts.join(" · ");
        note.append(element("p", missing ? warning + ": " + missing : warning, "unavailable"));
      }
      saveAnchor(quote.quotation_id, note, focus);
      node.append(note);
    }
  }
  function render(focus) {
    anchors = new Map();
    transcript.replaceChildren();
    const code = currentCode(), branch = code ? new Set(code.descendants) : null;
    const source = data.sources.find(item => item.source_id === sourcePicker.value);
    if (!source) { transcript.append(element("p", "No Sources in this view.")); return; }
    transcript.append(element("h2", source.title), element("p", source.harness, "label"));
    const matchedCases = new Set(data.exemplars.filter(item => !branch || branch.has(item.code_id)).map(item => item.quotation_id));
    const positions = new Map(source.blocks.map((block, index) => [block.block_id, index]));
    const startAt = new Map(), spansByBlock = new Map(), ranges = [];
    for (const quote of source.quotations) {
      if (quote.quotation_id !== focus && !matchedCases.has(quote.quotation_id) &&
          (!quote.coding || (branch && !quote.coding.code_ids.some(id => branch.has(id))))) continue;
      const target = quote.target;
      const start = target.kind === "text_span" || target.kind === "pdf_region" ? positions.get(target.block_id)
        : target.kind === "multi_span" ? positions.get(target.segments[0]?.block_id)
        : target.kind === "block_range" ? positions.get(target.start_block_id) : undefined;
      const key = start ?? -1;
      const notes = startAt.get(key) || [];
      notes.push(quote);
      startAt.set(key, notes);
      if (target.kind === "text_span" && quote.anchor?.matched && start !== undefined) {
        const list = spansByBlock.get(start) || [];
        list.push(quote);
        spansByBlock.set(start, list);
      } else if (target.kind === "multi_span") {
        target.segments.forEach((seg, sIdx) => {
          const pos = positions.get(seg.block_id);
          const anc = quote.segment_anchors?.[sIdx];
          if (pos !== undefined) {
            ranges.push([pos, pos]);
            if (quote.evidence.matched && anc?.matched) {
              const list = spansByBlock.get(pos) || [];
              list.push({ ...quote, anchor: anc });
              spansByBlock.set(pos, list);
            }
          }
        });
      } else if (target.kind === "block_range") {
        ranges.push([key, positions.get(target.end_block_id) ?? key]);
      }
    }
    addNotes(transcript, startAt.get(-1) || [], focus, branch);
    for (const [i, block] of source.blocks.entries()) {
      const quotes = startAt.get(i) || [];
      const spans = spansByBlock.get(i) || [];
      if (block.kind === "meta" && !block.content.trim() && !quotes.length && !spans.length) continue;
      const collapsed = ["thinking", "tool_call", "tool_result", "meta"].includes(block.kind);
      const row = element(collapsed ? "details" : "article", undefined, "block");
      if (quotes.length || spans.length || ranges.some(([start, end]) => i >= start && i <= end)) row.classList.add("cited");
      row.append(element(collapsed ? "summary" : "div", block.label, "label"));
      const text = element("div", undefined, "text");
      renderBlockText(text, block, spans, focus);
      row.append(text);
      if (collapsed && quotes.some(quote => quote.quotation_id === focus)) row.open = true;
      addNotes(row, quotes, focus, branch);
      for (const quote of quotes) saveAnchor(quote.quotation_id, row, focus);
      transcript.append(row);
    }
  }

  codePicker.append(option("", "All Codes"));
  addCodeOptions(null, 0);
  codePicker.addEventListener("change", () => {
    updateSources(sourcePicker.value);
    renderMemos(currentCode());
    renderCases(currentCode());
    render();
  });
  sourcePicker.addEventListener("change", () => render());
  updateSources();
  renderMemos();
  render();
})();
`;
