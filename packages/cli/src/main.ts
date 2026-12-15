#!/usr/bin/env node
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { parseArgs } from "node:util";
import { buildPdfReflowDocument } from "@tracecraft/core/pdf-reflow";
import { ensurePdfLayout, upgradePdfSource, checkSourceUpdates, importPathIntoStore } from "@tracecraft/adapters";
import {
  atomicWriteTextSync, exportProjectHtml, exportQdc, prepareQdpx, qdcFields, readUserConfig,
  resolveWorkspacePaths, WorkspaceStore, writeUserConfig,
  type NormalizedBlock, type OpenFields, type QuotationTarget, type StagingTarget, type UpsertCodingRequest,
} from "@tracecraft/core";
import {
  choice, cliTarget, codeIds, errorPayload, evalMethods, exemplarRoles, findCriterion, InputError, integer,
  memoScopes, object, projectSlug, quotation, range, required, reviewStates, sourceBlocks, sourceUpdatePolicies, stagingStates,
  splitQuotationInput, trashedSourcePolicies, verdicts,
} from "./inputs.js";
import { createTracecraftServer } from "./server.js";
import { buildSourceAnnotationsView, formatSourceAnnotationsMarkdown, showQuotation, windowAnnotations } from "./views.js";

const options = {
  help: { type: "boolean", short: "h" },
  pretty: { type: "boolean" },
  project: { type: "string" },
  "data-dir": { type: "string" },
  "index-path": { type: "string" },
  slug: { type: "string" },
  description: { type: "string" },
  adapter: { type: "string" },
  "as-new": { type: "boolean" },
  "on-duplicate": { type: "string" },
  "target-source": { type: "string" },
  "update-policy": { type: "string" },
  "trashed-policy": { type: "string" },
  "include-trashed": { type: "boolean" },
  "confirm": { type: "boolean" },
  "import-marks": { type: "boolean" },
  "archive-raw": { type: "boolean" },
  "raw-library": { type: "string" },
  status: { type: "string" },
  code: { type: "string" },
  "code-name": { type: "string" },
  q: { type: "string" },
  role: { type: "string" },
  limit: { type: "string" },
  turns: { type: "string" },
  reflow: { type: "boolean" },
  pages: { type: "string" },
  json: { type: "boolean" },
  before: { type: "string" },
  after: { type: "string" },
  "include-tools": { type: "boolean" },
  "include-thinking": { type: "boolean" },
  "include-meta": { type: "boolean" },
  parent: { type: "string" },
  color: { type: "string" },
  definition: { type: "string" },
  template: { type: "string", multiple: true },
  "eval-method": { type: "string" },
  "as-children": { type: "boolean" },
  source: { type: "string" },
  target: { type: "string" },
  quotation: { type: "string" },
  blind: { type: "boolean" },
  context: { type: "string" },
  offset: { type: "string" },
  "before-segment": { type: "string" },
  "before-block": { type: "string" },
  "coding-policy": { type: "string" },
  out: { type: "string" },
  "dry-run": { type: "boolean" },
  "overwrite-fields": { type: "string", multiple: true },
  "is-codable": { type: "string" },
  "line-endings": { type: "string" },
  "no-memos": { type: "boolean" },
  "no-exemplars": { type: "boolean" },
  codes: { type: "string", multiple: true },
  memo: { type: "string" },
  scope: { type: "string" },
  markdown: { type: "string" },
  "markdown-file": { type: "string" },
  "expected-updated-at": { type: "string" },
  field: { type: "string", multiple: true },
  rationale: { type: "string" },
  agent: { type: "string" },
  kind: { type: "string" },
  force: { type: "boolean" },
  note: { type: "string" },
  title: { type: "string" },
  sources: { type: "string", multiple: true },
  "on-conflict": { type: "string" },
  "also-restore-trashed-sources": { type: "string", multiple: true },
  "clear-review": { type: "boolean" },
  format: { type: "string" },
  stdin: { type: "boolean" },
  file: { type: "string" },
  port: { type: "string" },
} as const;

function parse(args: string[]) {
  return parseArgs({ args, options, allowPositionals: true });
}
type Args = ReturnType<typeof parse>;

const usage = {
  command: "tracecraft",
  workspace: ["--project <slug>", "--data-dir <path>", "--index-path <file>", "--pretty"],
  commands: [
    "status",
    "projects",
    "config get | set data-dir <path> | unset data-dir",
    "init <project> [--slug <slug>] [--description <text>]",
    "summary [--project <slug>]",
    "annotations <source-id> [--project <slug>] [--format json|markdown]",
    "import <path> [--adapter auto|alt-theory|codex|agy|markdown|text|docx|pdf|jsonl|zcode] [--as-new | --target-source <id>] [--import-marks] [--on-duplicate reuse|skip|as_new] [--archive-raw] [--raw-library <dir>] [--update-policy auto|append_in_progress|fork_new|fork_migrate|skip] [--trashed-policy restore|import_new]",
    "list [--status unreviewed|in_progress|reviewed|deferred] [--include-trashed] [--code <id>] [--q <text>]",
    "source check-updates",
    "source fork-upgrade-pdf <source-id>",
    "source pdf-layout <source-id>",
    "source original <source-id> [--out <file>]",
    "source state <source-id> --status unreviewed|in_progress|reviewed|deferred",
    "trash list | add <source-id> | restore <source-id> | preview <source-id> | purge <source-id> --confirm",
    "search <query> [--project <slug>] [--role all|user|assistant|tool|system] [--limit <n>]",
    "show <source-id> [--turns 3..6] [--before <turns>] [--after <turns>] [--include-tools] [--include-thinking] [--include-meta]",
    "show <source-id> --reflow [--pages 2-4] [--json]",
    "outline <source-id>",
    "code list | add <name> | rename <id> [name] [--clear-review] [--is-codable true|false] | move <id> <parent-id|root> | merge <from-id> <to-id> | split <id> <name>... [--as-children]",
    "code stats | merge-preview <from-id> <to-id> | undo <op-id> | judge-slice <code-id>",
    "criteria list | add <title> | edit <criterion-id> [--title <text>] [--description <text>] [--eval-method code|llm_judge] [--code <id|none>] | delete <criterion-id> | grade <criterion-id> <source-id> <pass|fail|clear> [--note <text>]",
    "annotate <source-id> [--target source|turns:3..6|blocks:4..6|span:<block-id>:<quote> | --quotation <id>] [--codes <id,...>] [--memo <text>] [--field k=v]",
    "annotate-batch [--project <slug>] [--source <source-id>] (--stdin | --file <json-file>)",
    "quotation trim <quotation-id> --target <target>",
    "quotation show <quotation-id> [--project <slug>] [--blind] [--context <N>]",
    "quotation split <project> <quotation-id> (--offset <n> | --before-block <block-id> | --before-segment <index>) [--coding-policy duplicate|keep_left|keep_right]",
    "export-qdc <project> --out <file.qdc>",
    "import-qdc <project> <file.qdc> [--dry-run] [--overwrite-fields name,color,...]",
    "export-qdpx <project> --out <file.qdpx> [--sources id1,id2] [--codes c1,c2] [--line-endings lf|crlf]",
    "export-html <project> --out <file.html> [--sources id1,id2] [--codes c1,c2] [--no-memos] [--no-exemplars] [--title <text>]",
    "memo list [--scope code|free] [--code <id>] | show <memo-id> | links <memo-id> | search <query> [--limit <n>] | delete <memo-id>",
    "memo add <title> [--scope code|free] [--code <id>] [--markdown <text> | --markdown-file <file>]",
    "memo edit <memo-id> [--title <text>] [--scope code|free] [--code <id>] [--markdown <text> | --markdown-file <file>] [--expected-updated-at <timestamp>]",
    "exemplar list [--code <id>] [--include-trashed] | set <code-id> <quotation-id> --role typical|atypical|close_but_no [--rationale <text>] | delete <exemplar-id>",
    "stage add --source <id> [--target <target> | --quotation <id>] [--code <id> | --code-name <name>] --rationale <text> [--agent <name>] [--kind <kind>] [--role <exemplar-role>] [--field k=v] [--force]",
    "stage add-batch --project <slug> (--stdin | --file <json-file>)",
    "stage list [--source <id>] [--status pending|approved|reassigned|dismissed]",
    "stage decide <staging-id> <approve|reassign|dismiss> [--code <id>] [--rationale <text>] | retract <staging-id>",
    "snapshot list | save <name> [--note <text>] | restore <snapshot-id> [--also-restore-trashed-sources id1,id2] | diff <from-id> [to-id|current] | import <snapshot-id> [--sources id1,id2] [--codes c1,c2] [--on-conflict stage|skip|overwrite]",
    "calibrate stats",
    "drift-context <code-id>",
    "reindex",
    "serve [--port 4318]",
  ],
};

function fields(values: string[] = []): OpenFields {
  return Object.fromEntries(values.map((item) => {
    const separator = item.indexOf("=");
    if (separator < 1) throw new InputError("Use --field key=value.");
    const raw = item.slice(separator + 1);
    let value: unknown = raw;
    try {
      value = JSON.parse(raw);
    } catch {
      // Unquoted field values are ordinary strings.
    }
    return [item.slice(0, separator), value];
  }));
}

function splitCsv(values?: string[]): string[] | undefined {
  return values?.flatMap((value) => value.split(",").map((item) => item.trim())).filter(Boolean);
}

function compactTargetLocation(target: QuotationTarget, blocks: readonly NormalizedBlock[]): string {
  const byId = new Map(blocks.map((b, i) => [b.block_id, { b, n: i + 1 }]));
  const labelBlock = (id: string) => {
    const entry = byId.get(id);
    if (!entry) return id;
    if (typeof entry.b.fields?.page_number === "number") return `p.${entry.b.fields.page_number}`;
    return `§${entry.n}`;
  };
  switch (target.kind) {
    case "whole_source": return "source";
    case "pdf_region": return `p.${target.page_number}`;
    case "text_span": return labelBlock(target.block_id);
    case "block_range": {
      const a = labelBlock(target.start_block_id);
      const b = labelBlock(target.end_block_id);
      return a === b ? a : `${a}..${b}`;
    }
    case "multi_span": {
      const a = labelBlock(target.segments[0].block_id);
      const b = labelBlock(target.segments[target.segments.length - 1].block_id);
      return a === b ? a : `${a}..${b}`;
    }
  }
}

function openStore(values: Args["values"]): { store: WorkspaceStore; paths: ReturnType<typeof resolveWorkspacePaths> } {
  const paths = resolveWorkspacePaths({ dataDir: values["data-dir"], indexPath: values["index-path"] });
  return { store: new WorkspaceStore({ dataRoot: paths.dataRoot, indexPath: paths.indexPath }), paths };
}

async function command(
  store: WorkspaceStore,
  args: Args,
  paths: ReturnType<typeof resolveWorkspacePaths>,
): Promise<unknown> {
  const [name, action, first, second, third, ...rest] = args.positionals;
  const v = args.values;
  const project = (sourceId?: string) => projectSlug(store, v.project, sourceId);
  const codeOptions = () => ({
    color: v.color, definition: v.definition, memo: v.memo, templates: v.template,
    eval_method: v["eval-method"] ? choice(v["eval-method"], evalMethods, "Evaluation method") : undefined,
  });
  switch (name) {
    case "status": {
      const projects = store.listProjects().map((p) => ({
        slug: p.slug,
        name: p.name,
        source_count: store.listSourceMetas(p.slug).length,
      }));
      return {
        data_dir: paths.dataRoot,
        data_dir_source: paths.source,
        config_path: paths.configPath,
        index_path: paths.indexPath,
        project_count: projects.length,
        projects,
      };
    }
    case "projects":
    case "project": {
      if (name === "project" && action && action !== "list") break;
      return {
        data_dir: paths.dataRoot,
        projects: store.listProjects().map((p) => ({
          slug: p.slug,
          name: p.name,
          source_count: store.listSourceMetas(p.slug).length,
          updated_at: p.updated_at,
        })),
      };
    }
    case "init":
      return store.initProject(required(action, "Project name"), { slug: v.slug ?? v.project, description: v.description });
    case "summary": {
      const slug = project();
      const summary = store.getProjectSummary(slug);
      const codebook = store.getCodebook(slug);
      const memos = store.listMemos(slug).map(({ memo_id, scope, code_id, title, updated_at }) => ({
        memo_id, scope, code_id: code_id ?? null, title, updated_at,
      }));
      const stagingAll = store.listStagingItems(slug);
      return {
        project: summary.project,
        progress: summary.progress,
        sources: summary.sources,
        codes: codebook.codes.filter((c) => !c.merged_into).map(({ code_id, name, parent_id, is_codable, memo, definition }) => ({
          code_id, name, parent_id, is_codable: is_codable !== false, memo: memo ?? "", definition,
        })),
        memos,
        staging_counts: {
          pending: stagingAll.filter((s) => s.status === "pending").length,
          approved: stagingAll.filter((s) => s.status === "approved").length,
          dismissed: stagingAll.filter((s) => s.status === "dismissed").length,
        },
      };
    }
    case "annotations": {
      const source = required(action, "Source ID");
      const slug = project(source);
      const view = buildSourceAnnotationsView(store, slug, source);
      const fmt = v.format === undefined ? "json" : choice(v.format, ["json", "markdown"], "Format");
      return fmt === "markdown" ? formatSourceAnnotationsMarkdown(view) : view;
    }
    case "import":
      return importPathIntoStore(store, required(action, "Source path"), {
        project_slug: project(v["target-source"]),
        adapter: v.adapter,
        as_new: v["as-new"],
        on_duplicate: v["on-duplicate"] === undefined ? undefined : choice(v["on-duplicate"], ["reuse", "skip", "as_new"], "Duplicate policy"),
        target_source_id: v["target-source"],
        import_marks: v["import-marks"],
        archive_raw: v["archive-raw"],
        raw_library_dir: v["raw-library"],
        update_policy: v["update-policy"] === undefined ? undefined : choice(v["update-policy"], sourceUpdatePolicies, "Update policy"),
        trashed_policy: v["trashed-policy"] === undefined ? undefined : choice(v["trashed-policy"], trashedSourcePolicies, "Trash policy"),
      });
    case "list": {
      const slug = project();
      const summary = store.getProjectSummary(slug, { include_trashed: v["include-trashed"] });
      const status = v.status && choice(v.status, reviewStates, "Review status");
      const sourcesWithCode = v.code && new Set(store.listCodings(slug)
        .filter((coding) => coding.code_ids.includes(v.code!)).map((coding) => coding.source_id));
      const hits = v.q && new Set(store.search(v.q, { project_slug: slug, limit: 200 }).map((hit) => hit.source_id));
      return {
        ...summary,
        sources: summary.sources.filter((source) =>
          (!status || source.review_state === status) &&
          (!sourcesWithCode || sourcesWithCode.has(source.source_id)) &&
          (!hits || hits.has(source.source_id) || source.title.toLowerCase().includes(v.q!.toLowerCase())),
        ),
      };
    }
    case "source": {
      if (action === "pdf-layout" || action === "fork-upgrade-pdf") {
        const source = required(first, "Source ID");
        return (action === "pdf-layout" ? ensurePdfLayout : upgradePdfSource)(store, project(source), source);
      }
      if (action === "original") {
        const source = required(first, "Source ID");
        const original = await store.verifiedOriginal(project(source), source);
        if (!v.out) return { path: original };
        const out = path.resolve(v.out);
        fs.copyFileSync(original, out, fs.constants.COPYFILE_EXCL);
        return { path: out };
      }
      if (action === "check-updates") {
        return { sources: await checkSourceUpdates(store.listSourceMetas(project()), store.dataRoot) };
      }
      if (action === "state") {
        const source = required(first, "Source ID");
        return store.updateSourceState(project(source), source, { review_state: choice(v.status, reviewStates, "Review state") });
      }
      break;
    }
    case "trash": {
      if (action === "list") return store.listSources(project(), { include_trashed: true }).filter((source) => source.trashed_at);
      const source = required(first, "Source ID");
      const slug = project(source);
      switch (action) {
        case "add": return store.trashSource(slug, source);
        case "restore": return store.restoreSource(slug, source);
        case "preview": return store.previewPurgeSource(slug, source);
        case "purge": return store.purgeSource(slug, source, { confirm: v.confirm });
      }
      break;
    }
    case "search":
      return store.search(required(action, "Search query"), {
        project_slug: v.project ? project() : undefined,
        role: v.role && v.role !== "all" ? choice(v.role, ["user", "assistant", "tool", "system"], "Role") : undefined,
        limit: v.limit === undefined ? undefined : integer(v.limit, "Limit", 1),
      });
    case "outline":
    case "show": {
      const source = required(action, "Source ID");
      const detail = store.getSourceDetail(project(source), source);
      if (name === "show" && v.reflow) {
        if (detail.meta.harness !== "pdf") throw new InputError("--reflow requires a PDF.");
        const layout = await ensurePdfLayout(store, project(source), source);
        const m = /^(\d+)(?:-(\d+))?$/.exec(v.pages ?? "1-" + layout.page_count);
        if (!m || +m[1] < 1 || +(m[2] ?? m[1]) < +m[1] || +(m[2] ?? m[1]) > layout.page_count)
          throw new InputError("Expected --pages 2-4 within the PDF.");
        const pages = layout.pages.slice(+m[1] - 1, +(m[2] ?? m[1]));
        const ids = new Set(pages.map(p => p.block_id));
        const doc = buildPdfReflowDocument(detail.blocks, layout);
        doc.omitted_regions = doc.omitted_regions.filter(r => ids.has(r.block_id));
        doc.nodes = doc.nodes.filter(n => {
          if (n.kind === "complex_block") return n.page_number >= +m[1] && n.page_number <= +(m[2] ?? m[1]);
          n.slices = n.slices.filter(s => ids.has(s.block_id));
          if (!n.slices.length) return false;
          const start = n.slices[0].display_start;
          n.display_text = n.display_text.slice(start, n.slices.at(-1)!.display_end);
          for (const s of n.slices) { s.display_start -= start; s.display_end -= start; }
          n.page_numbers = n.page_numbers.filter(num => pages.some(p => p.page_number === num));
          n.seams = n.seams.filter(s => ids.has(s.block_id));
          return true;
        });
        if (v.json) return doc;
        if (doc.status !== "ready") return "Reflow unavailable (" + doc.status + "). Use show without --reflow.";
        return doc.nodes.map(n => {
          if (n.kind === "complex_block") return "[p." + n.page_number + " " + n.role +
            (n.bbox ? " " + JSON.stringify(n.bbox) : "") + "] " + (n.caption_text ?? "");
          const a = n.slices[0], b = n.slices.at(-1)!;
          return "#".repeat(n.level ?? 0) + (n.level ? " " : "") + n.display_text +
            " [" + a.block_id + ":" + a.start_offset + "–" + b.block_id + ":" + b.end_offset + "]";
        }).join("\n\n");
      }
      if (name === "outline") {
        return { meta: detail.meta, turn_outline: detail.turn_outline, outlier_flags: detail.outlier_flags };
      }
      const [start, end] = v.turns ? range(v.turns, "Turn range") : [1, Infinity];
      const before = v.before === undefined ? 0 : integer(v.before, "--before");
      const after = v.after === undefined ? 0 : integer(v.after, "--after");
      const visibleMeta = new Set(["compaction", "context_edit", "stop_reason", "history_gap"]);
      const blocks = detail.blocks.flatMap(({ meta_data, ...block }, index) => {
        if (block.turn_idx < start - before || block.turn_idx > end + after) return [];
        if (block.kind === "thinking" && !v["include-thinking"]) return [];
        if ((block.kind === "tool_call" || block.kind === "tool_result") && !v["include-tools"]) return [];
        if (block.kind === "meta" && !v["include-meta"] && !visibleMeta.has(block.meta_kind ?? "")) return [];
        return [{ block_index: index + 1, ...block, ...(v["include-meta"] ? { meta_data } : {}) }];
      });
      if (v.turns) {
        const { turn_outline, blocks: allBlocks, ...snapshot } = detail;
        return {
          ...snapshot,
          ...windowAnnotations(detail, start - before, end + after),
          blocks,
          shown_turns: turn_outline.filter((turn) => turn.turn_idx >= start - before && turn.turn_idx <= end + after)
            .map((turn) => turn.turn_idx),
          total_turns: turn_outline.length,
        };
      }
      return { ...detail, blocks };
    }
    case "code": {
      const slug = project();
      switch (action) {
        case "list":
          return store.getCodebook(slug);
        case "stats":
          return store.getCodebookStats(slug);
        case "merge-preview":
          return store.previewMergeCode(slug, required(first, "Source Code ID"), required(second, "Destination Code ID"));
        case "undo":
          return store.undoCodebookOp(slug, required(first, "Codebook operation ID"));
        case "judge-slice":
          return store.exportCodeJudgeSlice(slug, required(first, "Code ID"));
        case "add":
          return store.addCode(slug, { ...codeOptions(), name: required(first, "Code name"), parent_id: v.parent });
        case "rename":
          return store.renameCode(slug, required(first, "Code ID"), {
            ...codeOptions(),
            ...(second !== undefined ? { name: required(second, "Code name") } : {}),
            is_codable: v["is-codable"] === undefined ? undefined :
              choice(v["is-codable"], ["true", "false"], "Codability") === "true",
            ...(v["clear-review"] ? { needs_review: false } : {}),
          });
        case "move": {
          const parent = required(second, "Parent Code ID or root");
          return store.moveCode(slug, required(first, "Code ID"), parent === "root" ? null : parent);
        }
        case "merge":
          return store.mergeCode(slug, { from_code_id: required(first, "Source Code ID"), to_code_id: required(second, "Destination Code ID") });
        case "split":
          return store.splitCode(slug, {
            source_code_id: required(first, "Code ID"),
            new_names: [required(second, "New Code name"), ...[third, ...rest].filter((item): item is string => item !== undefined)],
            as_children: v["as-children"],
          });
      }
      break;
    }
    case "criteria": {
      const slug = project(action === "grade" ? required(second, "Source ID") : undefined);
      switch (action) {
        case "list":
          return store.getCriteria(slug);
        case "add":
          return store.upsertCriterion(slug, {
            title: required(first, "Criterion title"), description: v.description ?? "",
            eval_method: choice(v["eval-method"] ?? "llm_judge", evalMethods, "Evaluation method"),
            linked_code_id: v.code ? codeIds(store, slug, [v.code])[0] : null,
          });
        case "edit": {
          const current = findCriterion(store, slug, required(first, "Criterion ID"));
          return store.upsertCriterion(slug, {
            criterion_id: current.criterion_id,
            title: v.title === undefined ? current.title : required(v.title, "Criterion title"),
            description: v.description ?? current.description,
            eval_method: v["eval-method"] === undefined ? current.eval_method : choice(v["eval-method"], evalMethods, "Evaluation method"),
            linked_code_id: v.code === "none" ? null : v.code === undefined ? undefined : codeIds(store, slug, [v.code])[0],
          });
        }
        case "delete": {
          const id = required(first, "Criterion ID");
          findCriterion(store, slug, id);
          return { deleted: await store.deleteCriterion(slug, id), criterion_id: id };
        }
        case "grade": {
          const id = required(first, "Criterion ID");
          findCriterion(store, slug, id);
          return store.gradeCriterion(slug, {
            criterion_id: id, source_id: second!,
            grade: third === "clear" ? null : choice(third, verdicts, "Grade"),
            note: v.note,
          });
        }
      }
      break;
    }
    case "annotate": {
      const source = required(action, "Source ID");
      const slug = project(source);
      const quote = v.quotation;
      if (quote && !store.listQuotations(slug, source).some((item) => item.quotation_id === quote)) {
        throw new InputError("Quotation not found on this Source.", 404);
      }
      const previous = quote
        ? store.listCodings(slug, source).find((item) => item.quotation_id === quote)
        : undefined;
      const blocks = sourceBlocks(store, slug, source);
      const res = await store.upsertCoding(slug, {
        source_id: source,
        quotation_id: quote,
        target: quote ? undefined : cliTarget(required(v.target, "--target"), blocks),
        code_ids: v.codes
          ? codeIds(store, slug, v.codes.flatMap((item) => item.split(",").map((id) => id.trim())).filter(Boolean))
          : previous?.code_ids ?? [],
        memo: v.memo, fields: v.field ? fields(v.field) : undefined,
      });
      return {
        action: res.action,
        quotation_id: res.quotation.quotation_id,
        location: compactTargetLocation(res.quotation.target, blocks),
        ...(res.coexisting_on_target > 0 ? { coexisting_on_target: res.coexisting_on_target } : {}),
        quotation: { quotation_id: res.quotation.quotation_id, target: res.quotation.target },
        coding: { coding_id: res.coding.coding_id, code_ids: res.coding.code_ids, memo: res.coding.memo },
      };
    }
    case "annotate-batch": {
      const raw = v.file
        ? fs.readFileSync(v.file, "utf8")
        : v.stdin
          ? fs.readFileSync(0, "utf8")
          : (() => { throw new InputError("Supply --stdin or --file <json> for annotate-batch."); })();
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch (err) {
        throw new InputError(`Invalid JSON for annotate-batch: ${err instanceof Error ? err.message : String(err)}`);
      }
      if (!Array.isArray(parsed) || parsed.length === 0) {
        throw new InputError("annotate-batch expects a non-empty JSON array.");
      }
      const defaultSource = v.source ?? action;
      const firstObj = object(parsed[0], "Annotate batch item");
      const firstSource = typeof firstObj.source_id === "string" && firstObj.source_id ? firstObj.source_id : defaultSource;
      const slug = project(firstSource);
      const blockCache = new Map<string, NormalizedBlock[]>();
      const getBlocks = (sourceId: string) => {
        let b = blockCache.get(sourceId);
        if (!b) { b = sourceBlocks(store, slug, sourceId); blockCache.set(sourceId, b); }
        return b;
      };
      const reqs: UpsertCodingRequest[] = [];
      const sourceSet = new Set<string>();
      for (const entry of parsed) {
        const item = object(entry, "Annotate batch item");
        const sourceId = required(
          typeof item.source_id === "string" && item.source_id ? item.source_id : defaultSource,
          "source_id (or --source)",
        );
        sourceSet.add(sourceId);
        const quoteId = typeof item.quotation_id === "string" && item.quotation_id ? item.quotation_id : undefined;
        if (quoteId && !store.listQuotations(slug, sourceId).some((q) => q.quotation_id === quoteId)) {
          throw new InputError(`Quotation not found on Source ${sourceId}: ${quoteId}`, 404);
        }
        const previous = quoteId
          ? store.listCodings(slug, sourceId).find((c) => c.quotation_id === quoteId)
          : undefined;
        const blocks = getBlocks(sourceId);
        let target: QuotationTarget | undefined;
        if (!quoteId) {
          if (typeof item.target === "string") target = cliTarget(item.target, blocks);
          else if (item.target && typeof item.target === "object") target = quotation(item.target, blocks);
          else throw new InputError("Each annotate-batch item requires target or quotation_id.");
        }
        const rawCodes = Array.isArray(item.codes)
          ? item.codes.map((c) => String(c).trim()).filter(Boolean)
          : Array.isArray(item.code_ids)
            ? item.code_ids.map((c) => String(c).trim()).filter(Boolean)
            : undefined;
        reqs.push({
          source_id: sourceId,
          quotation_id: quoteId,
          target,
          code_ids: rawCodes ? codeIds(store, slug, rawCodes) : previous?.code_ids ?? [],
          memo: typeof item.memo === "string" ? item.memo : undefined,
          fields: item.fields && typeof item.fields === "object" && !Array.isArray(item.fields)
            ? item.fields as OpenFields
            : undefined,
        });
      }
      const results = await store.upsertCodingsBatch(slug, reqs);
      const multiSource = sourceSet.size > 1;
      let created = 0, updated = 0, coexistingTargets = 0;
      const items = results.map((res) => {
        if (res.action === "created") created++; else updated++;
        if (res.coexisting_on_target > 0) coexistingTargets++;
        return {
          ...(multiSource ? { source_id: res.quotation.source_id } : {}),
          quotation_id: res.quotation.quotation_id,
          action: res.action,
          location: compactTargetLocation(res.quotation.target, getBlocks(res.quotation.source_id)),
          ...(res.coexisting_on_target > 0 ? { coexisting_on_target: res.coexisting_on_target } : {}),
        };
      });
      return {
        project_slug: slug,
        ...(!multiSource && firstSource ? { source_id: firstSource } : {}),
        created,
        updated,
        ...(coexistingTargets > 0 ? { coexisting_targets: coexistingTargets } : {}),
        items,
      };
    }
    case "quotation": {
      if (action === "show") {
        return showQuotation(store, required(first, "Quotation ID"), {
          project: v.project, blind: v.blind, context: integer(v.context ?? 0, "--context"),
        });
      }
      if (action === "split") {
        const hasPositionalProject = Boolean(second) && !v.project;
        const slug = hasPositionalProject ? projectSlug(store, required(first, "Project slug")) : project();
        const qid = required(hasPositionalProject ? second : first, "Quotation ID");
        return store.splitQuotation(slug, qid,
          splitQuotationInput(v.offset, v["before-block"], v["coding-policy"], v["before-segment"]));
      }
      if (action === "trim") {
        const slug = project(v.source);
        const id = required(first, "Quotation ID");
        const quote = store.listQuotations(slug, v.source).find((item) => item.quotation_id === id);
        if (!quote) throw new InputError("Quotation not found.", 404);
        return store.updateQuotationTarget(slug, id,
          cliTarget(required(v.target, "--target"), sourceBlocks(store, slug, quote.source_id)));
      }
      break;
    }
    case "import-qdc": {
      const slug = projectSlug(store, required(action, "Project slug"));
      const file = path.resolve(required(first, "QDC file"));
      return store.importQdc(slug, fs.readFileSync(file, "utf8"), {
        dry_run: v["dry-run"],
        overwrite_fields: splitCsv(v["overwrite-fields"])?.map((field) => choice(field, qdcFields, "QDC field")),
      });
    }
    case "export-qdc": {
      const slug = projectSlug(store, required(action, "Project slug"));
      const out = path.resolve(required(v.out, "Output path"));
      fs.writeFileSync(out, exportQdc(store, slug), "utf8");
      return { path: out };
    }
    case "export-qdpx": {
      const slug = projectSlug(store, required(action, "Project slug"));
      const out = path.resolve(required(v.out, "Output path"));
      const { stream, report } = await prepareQdpx(store, slug, {
        source_ids: splitCsv(v.sources), code_ids: splitCsv(v.codes),
        line_endings: v["line-endings"] === undefined ? undefined : choice(v["line-endings"], ["lf", "crlf"], "Line endings"),
      });
      const temp = out + "." + randomBytes(8).toString("hex") + ".tmp";
      try {
        await pipeline(stream(), fs.createWriteStream(temp, { flags: "wx" }));
        fs.renameSync(temp, out);
      } finally {
        fs.rmSync(temp, { force: true });
      }
      return { path: out, ...report };
    }
    case "export-html": {
      const slug = action && !v.project ? projectSlug(store, action) : project();
      const out = path.resolve(required(v.out, "--out"));
      const html = exportProjectHtml(store, slug, {
        source_ids: splitCsv(v.sources), code_ids: splitCsv(v.codes), title: v.title,
        include_memos: !v["no-memos"], include_exemplars: !v["no-exemplars"],
      });
      atomicWriteTextSync(out, html);
      return { out, bytes: Buffer.byteLength(html) };
    }
    case "memo": {
      const slug = project();
      const scope = v.scope === undefined ? undefined : choice(v.scope, memoScopes, "Memo scope");
      const markdown = () => v["markdown-file"] === undefined ? v.markdown : fs.readFileSync(v["markdown-file"], "utf8");
      switch (action) {
        case "list": return store.listMemos(slug, { scope, code_id: v.code });
        case "show": return store.getMemo(slug, required(first, "Memo ID"));
        case "links": {
          const memo = store.getMemo(slug, required(first, "Memo ID"));
          return store.resolveMemoLinks(slug, memo.markdown);
        }
        case "search":
          return store.searchMemos(slug, required(first, "Memo search query"), v.limit === undefined ? undefined : integer(v.limit, "Limit", 1));
        case "add":
          return store.createMemo(slug, {
            title: required(first, "Memo title"), scope: scope ?? (v.code ? "code" : "free"), code_id: v.code, markdown: markdown() ?? "",
          });
        case "edit":
          return store.updateMemo(slug, required(first, "Memo ID"), {
            title: v.title, scope, code_id: v.code, markdown: markdown(), expected_updated_at: v["expected-updated-at"],
          });
        case "delete": {
          const id = required(first, "Memo ID");
          if (!await store.deleteMemo(slug, id)) throw new InputError("Memo not found.", 404);
          return { deleted: true, memo_id: id };
        }
      }
      break;
    }
    case "exemplar": {
      const slug = project();
      switch (action) {
        case "list": return store.listExemplars(slug, { code_id: v.code, include_trashed: v["include-trashed"] });
        case "set":
          return store.upsertExemplar(slug, {
            code_id: required(first, "Code ID"), quotation_id: required(second, "Quotation ID"),
            role: choice(v.role, exemplarRoles, "Exemplar role"), rationale: v.rationale, fields: v.field ? fields(v.field) : undefined,
          });
        case "delete": {
          const id = required(first, "Exemplar ID");
          if (!await store.deleteExemplar(slug, id)) throw new InputError("Exemplar not found.", 404);
          return { deleted: true, exemplar_id: id };
        }
      }
      break;
    }
    case "stage": {
      if (action === "decide") return store.decideStagingItem(project(), required(first, "Staging ID"), {
        action: choice(second, ["approve", "reassign", "dismiss"], "Staging decision"),
        confirmed_code_id: v.code, rationale: v.rationale,
      });
      if (action === "retract") return store.retractCalibration(project(), required(first, "Staging ID"));
      if (action === "list") {
        const status = v.status ? choice(v.status, stagingStates, "Staging status") : undefined;
        return store.listStagingItems(project(v.source), { status, source_id: v.source });
      }
      if (action === "add-batch") {
        const slug = project();
        const raw = v.file
          ? fs.readFileSync(v.file, "utf8")
          : v.stdin
            ? fs.readFileSync(0, "utf8")
            : (() => { throw new InputError("Supply --stdin or --file <json> for stage add-batch."); })();
        let parsed: unknown;
        try {
          parsed = JSON.parse(raw);
        } catch (err) {
          throw new InputError(`Invalid JSON for stage add-batch: ${err instanceof Error ? err.message : String(err)}`);
        }
        if (!Array.isArray(parsed) || parsed.length === 0) {
          throw new InputError("stage add-batch expects a non-empty JSON array.");
        }
        const added = [];
        for (const entry of parsed) {
          const item = object(entry, "Staging batch item");
          const source = required(typeof item.source_id === "string" ? item.source_id : undefined, "source_id");
          const kind = typeof item.kind === "string" ? item.kind : "code_suggestion";
          let target: StagingTarget | undefined;
          if (typeof item.quotation_id === "string" && item.quotation_id) {
            if (!store.listQuotations(slug, source).some((q) => q.quotation_id === item.quotation_id)) {
              throw new InputError(`Quotation not found on Source ${source}: ${item.quotation_id}`, 404);
            }
            target = { quotation_id: item.quotation_id };
          } else if (typeof item.target === "string") {
            target = { inline_target: cliTarget(item.target, sourceBlocks(store, slug, source)) };
          } else if (item.inline_target && typeof item.inline_target === "object") {
            target = { inline_target: item.inline_target as never };
          } else if (kind !== "criteria_proposal") {
            throw new InputError("Each batch item requires target, inline_target, or quotation_id.");
          }
          const codeId = typeof item.code_id === "string" && item.code_id ? codeIds(store, slug, [item.code_id])[0] : null;
          const codeName = typeof item.code_name === "string" && item.code_name.trim() ? item.code_name.trim() : undefined;
          if (kind === "code_suggestion" && !codeId && !codeName) {
            throw new InputError("Supply code_id or code_name for a code_suggestion batch item.");
          }
          const role = kind === "exemplar_proposal"
            ? choice(typeof item.role === "string" ? item.role : undefined, exemplarRoles, "Exemplar role")
            : undefined;
          added.push(await store.addStagingItem({
            project_slug: slug,
            source_id: source,
            kind,
            agent: typeof item.agent === "string" && item.agent ? item.agent : (v.agent ?? "coding-agent"),
            target,
            suggested_code_id: codeId,
            suggested_code_name: codeName,
            ...(role ? { code_id: codeId ?? undefined, role } : {}),
            rationale: required(typeof item.rationale === "string" ? item.rationale : undefined, "rationale"),
            fields: item.fields && typeof item.fields === "object" ? item.fields as OpenFields : {},
            force: item.force === true || v.force === true,
          }));
        }
        return { count: added.length, added };
      }
      if (action === "add") {
        const source = required(v.source, "--source");
        const slug = project(source);
        const kind = v.kind ?? "code_suggestion";
        let target: StagingTarget | undefined;
        if (v.quotation) {
          if (!store.listQuotations(slug, source).some((item) => item.quotation_id === v.quotation)) {
            throw new InputError("Quotation not found on this Source.", 404);
          }
          target = { quotation_id: v.quotation };
        } else if (v.target !== undefined || kind !== "criteria_proposal") {
          target = { inline_target: cliTarget(required(v.target, "--target"), sourceBlocks(store, slug, source)) };
        }
        const codeName = v["code-name"] === undefined ? undefined : required(v["code-name"], "--code-name").trim();
        if (kind === "code_suggestion" && !v.code && !codeName) {
          throw new InputError("Supply --code or --code-name for a Code suggestion.");
        }
        return store.addStagingItem({
          project_slug: slug, source_id: source, kind, agent: v.agent ?? "coding-agent", target,
          suggested_code_id: v.code ? codeIds(store, slug, [v.code])[0] : null,
          suggested_code_name: codeName,
          ...(kind === "exemplar_proposal" && { code_id: v.code, role: choice(v.role, exemplarRoles, "Exemplar role") }),
          rationale: required(v.rationale, "--rationale"), fields: fields(v.field), force: v.force,
        });
      }
      break;
    }
    case "snapshot": {
      const slug = project();
      switch (action) {
        case "list":
          return store.listSnapshots(slug);
        case "save":
          return store.saveSnapshot(slug, { name: required(first, "Snapshot name"), note: v.note });
        case "restore":
          return store.restoreSnapshot(slug, required(first, "Snapshot ID"), {
            also_restore_trashed_sources: splitCsv(v["also-restore-trashed-sources"]),
          });
        case "diff":
          return store.diffSnapshots(slug, required(first, "Snapshot ID"), second ?? "current");
        case "import": {
          const policy = v["on-conflict"] === undefined
            ? undefined
            : choice(v["on-conflict"], ["stage", "skip", "overwrite"] as const, "Conflict policy");
          return store.importFromSnapshot(slug, {
            snapshot_id: required(first, "Snapshot ID"),
            source_ids: splitCsv(v.sources),
            code_ids: splitCsv(v.codes),
            conflict_policy: policy,
          });
        }
      }
      break;
    }
    case "calibrate":
      if (action === "stats") return store.getCalibrationStats(project());
      break;
    case "drift-context":
      return store.getDriftContext(project(), required(action, "Code ID"));
    case "reindex":
      return store.reindex();
  }
  throw new InputError(`Unknown command: ${[name, action].filter(Boolean).join(" ")}. Run tracecraft --help.`);
}

function output(stream: NodeJS.WriteStream, value: unknown, pretty = false): void {
  stream.write(JSON.stringify(value, null, pretty ? 2 : undefined) + "\n");
}

async function main(): Promise<void> {
  const args = parse(process.argv.slice(2));
  const v = args.values;
  if (!args.positionals.length || v.help) {
    output(process.stdout, usage, v.pretty);
    return;
  }
  if (args.positionals[0] === "config") {
    const sub = args.positionals[1] ?? "get";
    const key = args.positionals[2];
    const val = args.positionals[3];
    if (sub === "get") {
      const paths = resolveWorkspacePaths({ dataDir: v["data-dir"], indexPath: v["index-path"] });
      output(process.stdout, {
        config_path: paths.configPath,
        config: readUserConfig(paths.configPath),
        effective: { data_dir: paths.dataRoot, data_dir_source: paths.source, index_path: paths.indexPath },
      }, v.pretty);
      return;
    }
    if (sub === "set") {
      if (key !== "data-dir" && key !== "data_dir") throw new InputError("Supported config key: data-dir.");
      const saved = writeUserConfig({ data_dir: required(val, "data-dir path") });
      const paths = resolveWorkspacePaths({ dataDir: v["data-dir"], indexPath: v["index-path"], configPath: saved.config_path });
      output(process.stdout, {
        ...saved,
        effective: { data_dir: paths.dataRoot, data_dir_source: paths.source, index_path: paths.indexPath },
      }, v.pretty);
      return;
    }
    if (sub === "unset") {
      if (key !== "data-dir" && key !== "data_dir") throw new InputError("Supported config key: data-dir.");
      const saved = writeUserConfig({ data_dir: null });
      const paths = resolveWorkspacePaths({ dataDir: v["data-dir"], indexPath: v["index-path"], configPath: saved.config_path });
      output(process.stdout, {
        ...saved,
        effective: { data_dir: paths.dataRoot, data_dir_source: paths.source, index_path: paths.indexPath },
      }, v.pretty);
      return;
    }
    throw new InputError("Use: config get | set data-dir <path> | unset data-dir.");
  }
  const { store, paths } = openStore(v);
  if (args.positionals[0] === "serve") {
    try {
      const port = integer(v.port ?? 4318, "--port");
      if (port > 65535) throw new InputError("--port must be at most 65535.");
      const rootKey = createHash("sha256").update(store.dataRoot).digest("hex").slice(0, 16);
      const lockFile = path.join(path.dirname(store.index.dbPath), `server-${rootKey}.json`);
      const instanceToken = randomBytes(32).toString("hex");
      const server = createTracecraftServer(store, undefined, undefined, instanceToken);
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(port, "127.0.0.1", resolve);
      });
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("Tracecraft failed to bind a TCP port.");
      try {
        fs.mkdirSync(path.dirname(lockFile), { recursive: true });
        atomicWriteTextSync(
          lockFile,
          JSON.stringify(
            {
              pid: process.pid,
              port: address.port,
              data_root: store.dataRoot,
              instance_token: instanceToken,
              started_at: new Date().toISOString(),
            },
            null,
            2,
          ) + "\n",
        );
      } catch {
        // non-fatal
      }
      output(process.stdout, { url: `http://127.0.0.1:${address.port}`, data_dir: store.dataRoot }, v.pretty);
      server.once("close", () => {
        try {
          const cur = JSON.parse(fs.readFileSync(lockFile, "utf8"));
          if (cur?.pid === process.pid) fs.unlinkSync(lockFile);
        } catch {
          // ignore
        }
        store.close();
      });
      process.once("SIGINT", () => server.close());
      process.once("SIGTERM", () => server.close());
    } catch (error) {
      store.close();
      throw error;
    }
    return;
  }
  try {
    const res = await command(store, args, paths);
    if (typeof res === "string") {
      process.stdout.write(res.endsWith("\n") ? res : res + "\n");
    } else {
      output(process.stdout, res, v.pretty);
    }
  } finally {
    store.close();
  }
}

main().catch((error: unknown) => {
  output(process.stderr, errorPayload(error));
  process.exitCode = 1;
});
