#!/usr/bin/env node
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { importPathIntoStore } from "@tracecraft/adapters";
import { resolveDefaultIndexPath, WorkspaceStore, type OpenFields, type StagingTarget } from "@tracecraft/core";
import {
  choice, cliTarget, codeIds, evalMethods, InputError, integer, projectSlug, range, required,
  reviewStates, sourceBlocks, stagingStates, verdicts,
} from "./inputs.js";
import { createTracecraftServer } from "./server.js";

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
  "import-marks": { type: "boolean" },
  status: { type: "string" },
  code: { type: "string" },
  q: { type: "string" },
  turns: { type: "string" },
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
  codes: { type: "string", multiple: true },
  memo: { type: "string" },
  field: { type: "string", multiple: true },
  rationale: { type: "string" },
  agent: { type: "string" },
  kind: { type: "string" },
  force: { type: "boolean" },
  note: { type: "string" },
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
    "init <project> [--slug <slug>] [--description <text>]",
    "import <path> [--adapter auto|alt-theory|codex|agy|markdown|jsonl] [--as-new] [--import-marks]",
    "list [--status unreviewed|reviewed|deferred] [--code <id>] [--q <text>]",
    "show <source-id> [--turns 3..6] [--before <turns>] [--after <turns>] [--include-tools] [--include-thinking] [--include-meta]",
    "outline <source-id>",
    "code list | add <name> | rename <id> <name> | move <id> <parent-id|root> | merge <from-id> <to-id> | split <id> <name>... [--as-children]",
    "criteria list | add <title> [--description <text>] [--eval-method code|llm_judge] [--code <id>] | grade <criterion-id> <source-id> <pass|fail|clear> [--note <text>]",
    "annotate <source-id> --target source|blocks:4..6|span:<block-id>:<quote> [--codes <id,...>] [--memo <text>] [--field k=v]",
    "stage add --source <id> --target <target> --code <id> --rationale <text> [--agent <name>] [--kind <kind>] [--force]",
    "stage list [--source <id>] [--status pending|approved|reassigned|dismissed]",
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

function openStore(values: Args["values"]): WorkspaceStore {
  const oneDrive = process.env.OneDrive;
  const research = oneDrive && path.join(oneDrive, "<private-workspace>", "<research-workspace>");
  const defaultRoot = path.resolve(research && fs.existsSync(research) ? research : os.homedir(), "tracecraft-data-collection");
  const dataRoot = path.resolve(values["data-dir"] ?? process.env.TRACECRAFT_DATA_DIR ?? defaultRoot);
  const defaultIndex = resolveDefaultIndexPath();
  const rootKey = createHash("sha256").update(dataRoot).digest("hex").slice(0, 16);
  const indexPath = values["index-path"] ?? process.env.TRACECRAFT_INDEX_PATH ??
    (dataRoot === defaultRoot ? defaultIndex : path.join(path.dirname(defaultIndex), `index-${rootKey}.sqlite`));
  return new WorkspaceStore({ dataRoot, indexPath });
}

async function command(store: WorkspaceStore, args: Args): Promise<unknown> {
  const [name, action, first, second, third, ...rest] = args.positionals;
  const v = args.values;
  const project = (sourceId?: string) => projectSlug(store, v.project, sourceId);
  const codeOptions = () => ({
    color: v.color, definition: v.definition, templates: v.template,
    eval_method: v["eval-method"] ? choice(v["eval-method"], evalMethods, "Evaluation method") : undefined,
  });
  switch (name) {
    case "init":
      return store.initProject(required(action, "Project name"), { slug: v.slug ?? v.project, description: v.description });
    case "import":
      return importPathIntoStore(store, required(action, "Source path"), {
        project_slug: project(), adapter: v.adapter, as_new: v["as-new"], import_marks: v["import-marks"],
      });
    case "list": {
      const slug = project();
      const summary = store.getProjectSummary(slug);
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
    case "outline":
    case "show": {
      const source = required(action, "Source ID");
      const detail = store.getSourceDetail(project(source), source);
      if (name === "outline") {
        return { meta: detail.meta, turn_outline: detail.turn_outline, outlier_flags: detail.outlier_flags };
      }
      const [start, end] = v.turns ? range(v.turns, "Turn range") : [1, Infinity];
      const before = v.before === undefined ? 0 : integer(v.before, "--before");
      const after = v.after === undefined ? 0 : integer(v.after, "--after");
      const visibleMeta = new Set(["compaction", "context_edit", "stop_reason"]);
      const blocks = detail.blocks.flatMap(({ meta_data, ...block }, index) => {
        if (block.turn_idx < start - before || block.turn_idx > end + after) return [];
        if (block.kind === "thinking" && !v["include-thinking"]) return [];
        if ((block.kind === "tool_call" || block.kind === "tool_result") && !v["include-tools"]) return [];
        if (block.kind === "meta" && !v["include-meta"] && !visibleMeta.has(block.meta_kind ?? "")) return [];
        return [{ block_index: index + 1, ...block, ...(v["include-meta"] ? { meta_data } : {}) }];
      });
      return { ...detail, blocks };
    }
    case "code": {
      const slug = project();
      switch (action) {
        case "list":
          return store.getCodebook(slug);
        case "add":
          return store.addCode(slug, { ...codeOptions(), name: required(first, "Code name"), parent_id: v.parent });
        case "rename":
          return store.renameCode(slug, required(first, "Code ID"), { ...codeOptions(), name: required(second, "Code name") });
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
        case "grade": {
          const id = required(first, "Criterion ID");
          if (!store.getCriteria(slug).criteria.some((criterion) => criterion.criterion_id === id)) {
            throw new InputError(`Criterion not found: ${id}`, 404);
          }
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
      return store.upsertCoding(slug, {
        source_id: source,
        target: cliTarget(required(v.target, "--target"), sourceBlocks(store, slug, source)),
        code_ids: codeIds(store, slug, v.codes?.flatMap((item) => item.split(",").map((id) => id.trim())) ?? []),
        memo: v.memo, fields: v.field ? fields(v.field) : undefined,
      });
    }
    case "stage": {
      if (action === "list") {
        const status = v.status ? choice(v.status, stagingStates, "Staging status") : undefined;
        return store.listStagingItems(project(v.source), { status, source_id: v.source });
      }
      if (action === "add") {
        const source = required(v.source, "--source");
        const slug = project(source);
        let target: StagingTarget;
        if (v.quotation) {
          if (!store.listQuotations(slug, source).some((item) => item.quotation_id === v.quotation)) {
            throw new InputError("Quotation not found on this Source.", 404);
          }
          target = { quotation_id: v.quotation };
        } else {
          target = { inline_target: cliTarget(required(v.target, "--target"), sourceBlocks(store, slug, source)) };
        }
        const kind = v.kind ?? "code_suggestion";
        return store.addStagingItem({
          project_slug: slug, source_id: source, kind, agent: v.agent ?? "coding-agent", target,
          suggested_code_id: v.code || kind === "code_suggestion"
            ? codeIds(store, slug, [required(v.code, "--code")])[0] : null,
          rationale: required(v.rationale, "--rationale"), fields: fields(v.field), force: v.force,
        });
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
  const store = openStore(v);
  if (args.positionals[0] === "serve") {
    try {
      const port = integer(v.port ?? 4318, "--port");
      if (port > 65535) throw new InputError("--port must be at most 65535.");
      const server = createTracecraftServer(store);
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(port, "127.0.0.1", resolve);
      });
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("Tracecraft failed to bind a TCP port.");
      output(process.stdout, { url: `http://127.0.0.1:${address.port}`, data_dir: store.dataRoot }, v.pretty);
      server.once("close", () => store.close());
      process.once("SIGINT", () => server.close());
      process.once("SIGTERM", () => server.close());
    } catch (error) {
      store.close();
      throw error;
    }
    return;
  }
  try {
    output(process.stdout, await command(store, args), v.pretty);
  } finally {
    store.close();
  }
}

main().catch((error: unknown) => {
  output(process.stderr, { error: error instanceof Error ? error.message : String(error) });
  process.exitCode = 1;
});
