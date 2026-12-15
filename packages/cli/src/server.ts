import { randomBytes } from "node:crypto";
import fs from "node:fs";
import { pipeline } from "node:stream/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  checkSourceUpdates, ensurePdfLayout, upgradePdfSource,
  decodeMarkdownText,
  discoverLocalSessions,
  importPathIntoStore,
  discoveryExclusionPredicate,
  importedDiscoveryKeys,
  searchLocalSessions,
  previewImportTarget,
  scanFolderForImportables,
  type DiscoveredSession,
} from "@tracecraft/adapters";
import { exportProjectHtml, exportQdc, prepareQdpx, previewQdpx, qdcFields, StoreError, type Coding, type OpenFields, type Quotation, type WorkspaceStore, type TargetState } from "@tracecraft/core";
import {
  choice, codeIds, errorPayload, evalMethods, exemplarRoles, findCriterion, InputError, integer, memoScopes,
  object, projectSlug, quotation, required, reviewStates, sourceBlocks, sourceUpdatePolicies, splitQuotationInput, stagingStates,
  trashedSourcePolicies, verdicts,
} from "./inputs.js";
import { pickLocalFiles, pickLocalFolder } from "./native-picker.js";
import { workbenchSource } from "./views.js";
import { createAgentBridge, type AgentBridgeOptions } from "./agent-bridge/router.js";
import { AgentError } from "./agent-bridge/types.js";

const webDist = fileURLToPath(new URL("../../web/dist/", import.meta.url));
const mimeTypes: Record<string, string> = {
  ".mjs": "text/javascript",
  ".wasm": "application/wasm",
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
};

function json(res: ServerResponse, status: number, value: unknown): void {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(value) + "\n");
}

async function body(req: IncomingMessage): Promise<OpenFields> {
  if (req.headers["content-type"]?.split(";")[0]?.trim().toLowerCase() !== "application/json") {
    throw new InputError("Send an application/json request body.", 415);
  }
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk);
  try {
    return object(JSON.parse(Buffer.concat(chunks).toString("utf8")), "Request body");
  } catch (error) {
    if (error instanceof InputError) throw error;
    throw new InputError("Invalid JSON request body.");
  }
}

function hasBody(req: IncomingMessage): boolean {
  return Number(req.headers["content-length"] ?? 0) > 0 || req.headers["transfer-encoding"] !== undefined;
}

function importPolicies(input: OpenFields) {
  return {
    on_duplicate: input.on_duplicate === undefined ? undefined : choice(input.on_duplicate, ["reuse", "skip", "as_new"], "Duplicate policy"),
    target_source_id: input.target_source_id === undefined ? undefined : sourceId(required(input.target_source_id, "Target Source ID")),
    update_policy: input.update_policy === undefined ? undefined : choice(input.update_policy, sourceUpdatePolicies, "Update policy"),
    trashed_policy: input.trashed_policy === undefined ? undefined : choice(input.trashed_policy, trashedSourcePolicies, "Trash policy"),
    ...(input.rewrite_memo_links === undefined ? {} : { rewrite_memo_links: input.rewrite_memo_links === true }),
    ...(input.trash_old_source === undefined ? {} : { trash_old_source: input.trash_old_source === true }),
  };
}

function text(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw new InputError("Expected a string.");
  return value;
}

function texts(value: unknown, label: string): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    throw new InputError(`${label} must be an array of strings.`);
  }
  return value;
}

function openFields(value: unknown): OpenFields | undefined {
  return value === undefined ? undefined : object(value, "Fields");
}

function codeOptions(input: OpenFields) {
  return {
    color: text(input.color),
    definition: text(input.definition),
    memo: text(input.memo),
    templates: texts(input.templates, "Templates"),
    eval_method: input.eval_method == null ? input.eval_method : choice(input.eval_method, evalMethods, "Evaluation method"),
  };
}

function sourceId(id: string | undefined): string {
  if (!id || !/^src_[a-f0-9]+$/.test(id)) throw new InputError("Source not found.", 404);
  return id;
}

const conflictPolicies = ["stage", "skip", "overwrite"] as const;

function stripWrappingQuotes(raw: string): string {
  let value = raw.trim();
  while (
    (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith("'") && value.endsWith("'")) ||
    (value.startsWith("`") && value.endsWith("`"))
  ) {
    value = value.slice(1, -1).trim();
  }
  if (/^file:\/\//i.test(value)) {
    try {
      value = decodeURIComponent(value.replace(/^file:\/\//i, ""));
    } catch {
      value = value.replace(/^file:\/\//i, "");
    }
    if (process.platform === "win32" && /^\/[a-zA-Z]:/.test(value)) {
      value = value.slice(1);
    }
  }
  if (value.includes("::")) {
    const idx = value.indexOf("::");
    return path.normalize(value.slice(0, idx)) + value.slice(idx);
  }
  return value ? path.normalize(value) : value;
}

function annotateAlreadyImported(
  store: WorkspaceStore,
  project: string,
  sessions: DiscoveredSession[],
): Array<DiscoveredSession & { already_imported: boolean }> {
  const imported = discoveryExclusionPredicate(importedDiscoveryKeys(store.listSourceMetas(project)));
  return sessions.map((item) => ({ ...item, already_imported: imported(item) }));
}

function safeRelativeUploadPath(raw: string): string {
  const normalized = raw.replace(/\\/g, "/").replace(/^\/+/, "");
  const parts = normalized.split("/").filter((seg) => seg && seg !== "." && seg !== "..");
  if (parts.length === 0) throw new InputError("Invalid uploaded filename.");
  return parts.join(path.sep);
}

// Keep the ordinary annotations poll cheap. The sheet needs block positions and range excerpts.
function sheetLocations(store: WorkspaceStore, project: string, quotes: Quotation[]) {
  const locations: Record<string, {first:number; last:number; excerpt?:string}> = {};
  const groups = new Map<string, Quotation[]>();
  for (const q of quotes) {
    if (!groups.has(q.source_id)) groups.set(q.source_id, []);
    groups.get(q.source_id)!.push(q);
  }
  for (const [id, group] of groups) {
    const blocks = store.getSourceBlocks(project, id);
    const byId = new Map(blocks.map((b,i) => [b.block_id, i]));
    for (const q of group) {
      const t = q.target;
      if (t.kind === "whole_source") continue;
      const start = t.kind === "multi_span" ? t.segments[0].block_id :
        t.kind === "block_range" ? t.start_block_id : t.block_id;
      const end = t.kind === "multi_span" ? t.segments.at(-1)!.block_id :
        t.kind === "block_range" ? t.end_block_id : start;
      const a = byId.get(start), b = byId.get(end);
      if (a === undefined || b === undefined) continue;
      const position = (i:number) => Number(blocks[i].fields?.page_number ?? blocks[i].turn_idx);
      locations[q.quotation_id] = {first:position(a), last:position(b),
        excerpt:t.kind === "block_range" ? blocks.slice(a,b+1).map(block => block.content).join("\n") : undefined};
    }
  }
  return locations;
}

function byteRange(header: string, size: number) {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(header.trim());
  if (!match || (!match[1] && !match[2])) return null;
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1;
  return start <= end && start < size ? { start, end } : null;
}

function parseTargetState(raw: unknown): TargetState | undefined {
  if (raw === undefined) return;
  const state = object(raw, "Quotation evidence");
  const target = object(state.target, "Quotation target");
  if (typeof state.migration_needs_reanchor !== "boolean" ||
      !Array.isArray(state.migration_unmatched_segments) || !state.migration_unmatched_segments.every(s => typeof s === "string"))
    throw new InputError("Invalid quotation migration state.");
  return { target: target as unknown as Quotation["target"], migration_needs_reanchor: state.migration_needs_reanchor,
    migration_unmatched_segments: state.migration_unmatched_segments };
}

async function staticAsset(req: IncomingMessage, res: ServerResponse, root: string, pathname: string): Promise<void> {
  if (req.method !== "GET" && req.method !== "HEAD") throw new InputError("Method not allowed.", 405);
  const candidate = path.resolve(root, "." + pathname);
  const inside = path.relative(root, candidate);
  if (inside.startsWith("..") || path.isAbsolute(inside)) throw new InputError("Asset not found.", 404);
  let file = candidate;
  if (!fs.statSync(file, { throwIfNoEntry: false })?.isFile()) {
    if (path.extname(pathname)) throw new InputError("Asset not found.", 404);
    file = path.join(root, "index.html");
    if (!fs.existsSync(file)) throw new InputError("Tracecraft web assets are unavailable. Build @tracecraft/web to open the workbench.", 404);
  }
  const stat = await fs.promises.stat(file);
  res.writeHead(200, {
    "Content-Type": mimeTypes[path.extname(file)] ?? "application/octet-stream",
    "Content-Length": stat.size,
  });
  if (req.method === "HEAD") {
    res.end();
    return;
  }
  const stream = fs.createReadStream(file);
  stream.on("error", (error) => res.destroy(error));
  res.on("close", () => stream.destroy());
  stream.pipe(res);
}

async function api(
  store: WorkspaceStore, req: IncomingMessage, res: ServerResponse, url: URL, segments: string[],
  instanceToken?: string,
): Promise<void> {
  const [service, slug, resource, id, operation, blockId] = segments;
  const method = req.method;
  const query = url.searchParams;

  if (service === "health" && !slug && method === "GET") {
    json(res, 200, {
      ok: true,
      data_root: store.dataRoot,
      pid: process.pid,
      ...(instanceToken ? { instance_token: instanceToken } : {}),
    });
    return;
  }
  if (service === "search" && !slug && method === "GET") {
    const project = query.get("project") ?? undefined;
    const limit = query.get("limit");
    json(res, 200, store.search(required(query.get("q"), "Search query"), {
      project_slug: project && projectSlug(store, project),
      role: query.get("role") ?? undefined,
      limit: limit === null ? undefined : integer(limit, "Limit", 1),
    }));
    return;
  }
  if (service === "reindex" && !slug && method === "POST") {
    json(res, 200, store.reindex());
    return;
  }
  if (service === "system" && method === "POST") {
    if (slug === "pick-folder") {
      const chosen = await pickLocalFolder();
      json(res, 200, { path: chosen, cancelled: chosen === null });
      return;
    }
    if (slug === "pick-files") {
      const paths = await pickLocalFiles();
      json(res, 200, { paths, cancelled: paths.length === 0 });
      return;
    }
  }
  if (service !== "projects" || segments.length > 6 ||
    (blockId && (resource !== "sources" || operation !== "blocks" || method !== "GET"))) {
    throw new InputError("API route not found.", 404);
  }
  if (!slug && method === "GET") {
    json(res, 200, store.listProjects());
    return;
  }
  if (!slug && method === "POST") {
    const input = await body(req);
    const project = await store.initProject(required(input.name, "Project name"), {
      slug: text(input.slug), description: text(input.description),
    });
    json(res, 201, project);
    return;
  }
  const project = projectSlug(store, required(slug, "Project slug"));

  if (resource === "reading-rounds" && !id) {
    if (method === "GET") {
      json(res, 200, store.listReadingRounds(project));
      return;
    }
    if (method === "POST") {
      const input = await body(req);
      json(res, 200, await store.recordReading(project, input.name !== undefined
        ? { name: required(input.name, "Round name") }
        : {
            round_id: required(input.round_id, "Round"),
            source_id: required(input.source_id, "Source"),
            status: choice(input.status, ["read", "later", "skip", "clear"] as const, "Reading status"),
          }));
      return;
    }
  }
  if (resource === "import-qdc" && !id && method === "POST") {
    const input = await body(req);
    if (input.dry_run !== undefined && typeof input.dry_run !== "boolean") {
      throw new InputError("dry_run must be a boolean.");
    }
    json(res, 200, await store.importQdc(project, required(input.xml, "QDC XML"), {
      dry_run: input.dry_run,
      overwrite_fields: texts(input.overwrite_fields, "Overwrite fields")?.map((field) => choice(field, qdcFields, "QDC field")),
    }));
    return;
  }
  if (resource === "export-qdc" && !id && method === "POST") {
    const xml = exportQdc(store, project);
    res.writeHead(200, {
      "Content-Type": "application/xml; charset=utf-8", "Cache-Control": "no-store",
      "Content-Disposition": 'attachment; filename="codebook.qdc"',
    });
    res.end(xml);
    return;
  }
  if (resource === "export-qdpx" && !id && method === "POST") {
    const input = hasBody(req) ? await body(req) : {};
    const encoding = input.line_endings === undefined ? undefined : choice(input.line_endings, ["lf", "crlf"], "Line endings");
    const response = input.response === undefined ? "file" : choice(input.response, ["file", "report", "json"], "Response");
    const options = {
      source_ids: texts(input.source_ids ?? input.sources, "Sources"),
      code_ids: texts(input.code_ids ?? input.codes, "Codes"), line_endings: encoding,
    };
    if (response === "report") {
      json(res, 200, await previewQdpx(store, project, options));
      return;
    }
    const prepared = await prepareQdpx(store, project, options);
    if (response === "json") {
      json(res, 200, { report: prepared.report, content_base64: (await prepared.bytes()).toString("base64") });
    } else {
      res.writeHead(200, {
        "Content-Type": "application/zip", "Cache-Control": "no-store",
        "Content-Disposition": 'attachment; filename="project.qdpx"',
      });
      await pipeline(prepared.stream(), res);
    }
    return;
  }

  if (resource === "export-html" && !id && method === "GET") {
    const csv = (key: string) => {
      const items = query.getAll(key).flatMap((raw) => raw.split(",")).map((value) => value.trim()).filter(Boolean);
      return items.length ? items : undefined;
    };
    const html = exportProjectHtml(store, project, {
      source_ids: csv("sources"), code_ids: csv("codes"), title: query.get("title")?.trim() || undefined,
      include_memos: query.get("include_memos") !== "false", include_exemplars: query.get("include_exemplars") !== "false",
    });
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
    res.end(html);
    return;
  }

  if (!id && !resource && method === "PATCH") {
    const input = await body(req);
    json(res, 200, await store.updateProject(project, {
      name: text(input.name),
      description: input.description === null ? null : text(input.description),
      fields: openFields(input.fields),
    }));
    return;
  }

  if (!id && method === "GET") {
    switch (resource) {
      case undefined:
      case "summary":
        json(res, 200, store.getProjectSummary(project));
        return;
      case "working-doc": {
        const cfg = store.getProject(project);
        const docPath = typeof cfg.fields?.working_doc === "string" ? cfg.fields.working_doc.trim() : "";
        if (!docPath) {
          json(res, 200, { path: null, exists: false, content: "", truncated: false, size_bytes: 0 });
          return;
        }
        const resolved = path.isAbsolute(docPath) ? docPath : path.resolve(store.dataRoot, docPath);
        const allowedExts = new Set([".md", ".markdown", ".txt", ".csv", ".tsv", ".json", ".yaml", ".yml"]);
        if (!allowedExts.has(path.extname(resolved).toLowerCase())) {
          throw new InputError("working_doc must point to a plain text/Markdown/CSV/JSON/YAML file.", 400);
        }
        const stat = fs.statSync(resolved, { throwIfNoEntry: false });
        if (!stat || !stat.isFile()) {
          json(res, 200, { path: docPath, exists: false, content: "", truncated: false, size_bytes: 0 });
          return;
        }
        const MAX_DOC_BYTES = 512 * 1024;
        const rawBuf = fs.readFileSync(resolved);
        const truncated = rawBuf.byteLength > MAX_DOC_BYTES;
        const content = (truncated ? rawBuf.subarray(0, MAX_DOC_BYTES) : rawBuf).toString("utf8");
        json(res, 200, { path: docPath, exists: true, content, truncated, size_bytes: rawBuf.byteLength });
        return;
      }
      case "sources":
        json(res, 200, store.listSources(project, { include_trashed: query.get("include_trashed") === "true" }));
        return;
      case "annotations": {
        const includeTrashed = query.get("include_trashed") === "true";
        const allowed = new Set(store.listSources(project, { include_trashed: includeTrashed }).map((s) => s.source_id));
        const quotations = store.listQuotations(project).filter(q => allowed.has(q.source_id));
        json(res, 200, {
          quotations,
          locations: query.has("locations") ? sheetLocations(store, project, quotations) : undefined,
          codings: store.listCodings(project).filter((c) => allowed.has(c.source_id)),
          exemplars: store.listExemplars(project, { include_trashed: includeTrashed }),
        });
        return;
      }
      case "poll": {
        const focused = query.get("source_id");
        const cursor = store.getPollCursor(project, focused === null ? undefined : sourceId(focused));
        const tag = `"${cursor.etag}"`;
        res.setHeader("ETag", tag);
        if (req.headers["if-none-match"] === tag) {
          res.writeHead(304).end();
        } else {
          json(res, 200, cursor);
        }
        return;
      }
      case "snapshots":
        json(res, 200, store.listSnapshots(project));
        return;
      case "codes":
      case "codebook":
        json(res, 200, store.getCodebook(project));
        return;
      case "criteria":
        json(res, 200, store.getCriteria(project));
        return;
      case "staging": {
        const status = query.get("status");
        json(res, 200, store.listStagingItems(project, {
          source_id: query.get("source_id") ?? undefined,
          status: status === null ? undefined : choice(status, stagingStates, "Staging status"),
        }));
        return;
      }
      case "calibration":
        json(res, 200, store.getCalibrationStats(project));
        return;
    }
  }

  if (resource === "import") {
    if (!id && method === "POST") {
      const input = await body(req);
      const cleanPath = stripWrappingQuotes(required(input.path, "Source path"));
      json(res, 200, await importPathIntoStore(store, cleanPath, {
        project_slug: project, adapter: text(input.adapter),
        as_new: input.as_new === true, import_marks: input.import_marks === true,
        archive_raw: input.archive_raw === undefined ? undefined : input.archive_raw === true,
        raw_library_dir: text(input.raw_library_dir),
        ...importPolicies(input),
      }));
      return;
    }
    if (id === "discover" && !operation && method === "GET") {
      const limitParam = query.get("limit");
      const limit = limitParam === null ? undefined : integer(limitParam, "Limit", 1);
      const result = discoverLocalSessions({ limitPerHarness: limit, cache: store.index });
      json(res, 200, {
        harnesses: result.harnesses,
        sessions: annotateAlreadyImported(store, project, result.sessions),
      });
      return;
    }
    if (id === "search" && !operation && method === "GET") {
      const q = required(query.get("q"), "Search query");
      const harnessParam = query.get("harness");
      const harness = !harnessParam || harnessParam === "all" ? undefined
        : choice(harnessParam, ["alt-theory", "codex", "agy", "zcode"], "Harness");
      const limitParam = query.get("limit");
      const limit = limitParam === null ? undefined : integer(limitParam, "Limit", 1);
      const controller = new AbortController();
      const cancel = () => controller.abort();
      res.once("close", cancel);
      try {
        const sessions = await searchLocalSessions({
          query: q, harness, limit, cwd: query.get("cwd") || undefined, signal: controller.signal,
          indexPath: store.index.dbPath,
          excluded: importedDiscoveryKeys(store.listSourceMetas(project, { include_trashed: true })),
        });
        if (!controller.signal.aborted) json(res, 200, { sessions });
      } catch (error) {
        if (!controller.signal.aborted) throw error;
      } finally {
        res.off("close", cancel);
      }
      return;
    }
    if (id === "preview" && !operation && method === "GET") {
      const target = stripWrappingQuotes(required(query.get("target"), "Import target"));
      json(res, 200, await previewImportTarget(target));
      return;
    }
    if (id === "scan-folder" && !operation && method === "POST") {
      const input = await body(req);
      const folder = stripWrappingQuotes(required(input.path, "Folder path"));
      const sessions = scanFolderForImportables(folder);
      json(res, 200, {
        folder: path.resolve(folder),
        sessions: annotateAlreadyImported(store, project, sessions),
      });
      return;
    }
    if (id === "upload" && !operation && method === "POST") {
      // Read the complete JSON stream. The existing upload format carries full binary files as base64.
      const input = await body(req);
      if (!Array.isArray(input.files) || input.files.length === 0) {
        throw new InputError("Upload at least one file.");
      }
      const importMarks = input.import_marks === true;
      const archiveRaw = input.archive_raw !== false;
      const policies = importPolicies(input);
      const batchId = `${Date.now()}-${randomBytes(4).toString("hex")}`;
      const hasNestedPaths = input.files.some((rawFile) => {
        const rel = safeRelativeUploadPath(required(object(rawFile, "Uploaded file").relative_path, "File relative_path"));
        return rel.includes(path.sep);
      });
      const keepStageDir = archiveRaw && hasNestedPaths;
      const stageRoot = keepStageDir
        ? path.join(store.dataRoot, "raw-library", "uploaded", batchId)
        : fs.mkdtempSync(path.join(os.tmpdir(), "tracecraft-upload-"));
      fs.mkdirSync(stageRoot, { recursive: true });

      const writtenFiles: string[] = [];
      try {
        for (const rawFile of input.files) {
          const item = object(rawFile, "Uploaded file");
          const rel = safeRelativeUploadPath(required(item.relative_path, "File relative_path"));
          const b64 = required(item.content_base64, "File content_base64");
          const dest = path.join(stageRoot, rel);
          const inside = path.relative(stageRoot, dest);
          if (inside.startsWith("..") || path.isAbsolute(inside)) {
            throw new InputError("Uploaded file path escapes staging root.");
          }
          fs.mkdirSync(path.dirname(dest), { recursive: true });
          fs.writeFileSync(dest, Buffer.from(b64, "base64"));
          writtenFiles.push(dest);
        }

        const imported: unknown[] = [];
        const errors: Array<{ file: string; error: string; code?: string }> = [];

        if (hasNestedPaths) {
          const candidates = scanFolderForImportables(stageRoot);
          if (candidates.length === 0) {
            throw new InputError("未在拖入的文件夹中识别到可导入的对话或文件。");
          }
          for (const cand of candidates) {
            try {
              imported.push(
                await importPathIntoStore(store, cand.import_target, {
                  project_slug: project,
                  import_marks: importMarks,
                  archive_raw: false,
                  uploaded: true,
                  ...policies,
                }),
              );
            } catch (err) {
              errors.push({
                file: cand.title,
                ...errorPayload(err),
              });
            }
          }
        } else {
          for (const filePath of writtenFiles) {
            try {
              imported.push(
                await importPathIntoStore(store, filePath, {
                  project_slug: project,
                  import_marks: importMarks,
                  archive_raw: archiveRaw,
                  uploaded: true,
                  ...policies,
                }),
              );
            } catch (err) {
              errors.push({
                file: path.basename(filePath),
                ...errorPayload(err),
              });
            }
          }
        }

        json(res, 200, { imported, errors });
      } finally {
        if (!keepStageDir) {
          try {
            fs.rmSync(stageRoot, { recursive: true, force: true });
          } catch {
            // ignore temp cleanup failure
          }
        }
      }
      return;
    }
  }
  if (resource === "sources" && id === "check-updates" && !operation && method === "GET") {
    const filter = url.searchParams.get("source_id");
    const metas = filter ? [store.getSourceMeta(project, filter)] : store.listSourceMetas(project);
    json(res, 200, { sources: await checkSourceUpdates(metas, store.dataRoot) });
    return;
  }
  if (resource === "sources" && id) {
    const source = sourceId(id);
    if (method === "GET" && operation === "pdf-layout") {
      json(res, 200, await ensurePdfLayout(store, project, source));
      return;
    }
    if (method === "POST" && operation === "fork-upgrade-pdf") {
      json(res, 200, await upgradePdfSource(store, project, source));
      return;
    }
    if ((method === "GET" || method === "HEAD") && operation === "original") {
      const file = await store.verifiedOriginal(project, source);
      if (res.destroyed) return;
      const stat = fs.statSync(file);
      const ext = path.extname(file).toLowerCase();
      const range = req.headers.range === undefined ? undefined : byteRange(req.headers.range, stat.size);
      res.setHeader("Accept-Ranges", "bytes");
      res.setHeader("Content-Encoding", "identity");
      if (range === null) {
        res.writeHead(416, { "Content-Range": "bytes */" + stat.size, "Content-Length": 0 });
        res.end();
        return;
      }
      if (range) res.setHeader("Content-Range", "bytes " + range.start + "-" + range.end + "/" + stat.size);
      res.writeHead(range ? 206 : 200, {
        "Content-Type": ext === ".pdf" ? "application/pdf"
          : ext === ".docx" ? "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
          : "application/octet-stream",
        "Content-Disposition": "attachment",
        "Content-Length": range ? range.end - range.start + 1 : stat.size,
        "Cache-Control": "no-store",
      });
      if (method === "HEAD") {
        res.end();
      } else {
        await pipeline(fs.createReadStream(file, range), res);
      }
      return;
    }
    if (method === "GET" && operation === "annotations") {
      json(res, 200, store.getSourceAnnotations(project, source));
      return;
    }
    if (method === "GET" && operation === "blocks" && blockId) {
      const block = sourceBlocks(store, project, source).find((item) => item.block_id === blockId);
      if (!block) throw new InputError("Block not found on this Source.", 404);
      const { meta_data, ...visible } = block;
      json(res, 200, visible);
      return;
    }
    if (method === "GET" && (!operation || operation === "outline")) {
      const detail = store.getSourceDetail(project, source);
      json(res, 200, operation === "outline"
        ? { meta: detail.meta, turn_outline: detail.turn_outline, outlier_flags: detail.outlier_flags }
        : workbenchSource(detail));
      return;
    }
    if (method === "PATCH" && !operation) {
      const input = await body(req);
      json(res, 200, await store.updateSourceState(project, source, {
        review_state: input.review_state === undefined ? undefined : choice(input.review_state, reviewStates, "Review state"),
        verdict: input.verdict == null ? input.verdict : choice(input.verdict, verdicts, "Verdict"),
        fields: openFields(input.fields),
      }));
      return;
    }
    if (method === "POST" && operation === "trash") {
      json(res, 200, await store.trashSource(project, source));
      return;
    }
    if (method === "POST" && operation === "restore") {
      json(res, 200, await store.restoreSource(project, source));
      return;
    }
    if (method === "GET" && operation === "purge-preview") {
      json(res, 200, store.previewPurgeSource(project, source));
      return;
    }
    if (method === "POST" && operation === "purge") {
      const input = await body(req);
      json(res, 200, await store.purgeSource(project, source, { confirm: input.confirm === true }));
      return;
    }
    if (method === "POST" && operation === "fork-resegment") {
      const input = hasBody(req) ? await body(req) : {};
      const meta = store.getSourceMeta(project, source);
      if (meta.harness !== "markdown") {
        throw new InputError("Only Markdown Sources can be re-segmented with Markdown rules.");
      }
      const oldBlocks = store.getSourceBlocks(project, source);
      const rawText = oldBlocks.map((b) => b.content).join("");
      const rawPath = meta.raw_ref?.original_path ?? meta.raw_ref?.path;
      const decoded = decodeMarkdownText(rawText, meta.title, rawPath);
      if (decoded.blocks.length === 0) {
        throw new InputError("Re-segmentation produced no blocks.");
      }
      if (
        decoded.blocks.length === oldBlocks.length &&
        decoded.blocks.every((b, idx) => b.block_id === oldBlocks[idx].block_id && b.content === oldBlocks[idx].content)
      ) {
        throw new InputError("该文档已符合当前分段规则，无需重新分段。");
      }
      json(res, 200, await store.forkMigrateSourceBlocks(project, source, {
        blocks: decoded.blocks,
        title: decoded.title || meta.title,
        content_kind: decoded.content_kind ?? "document",
        raw_ref: meta.raw_ref,
        rewrite_memo_links: input.rewrite_memo_links === undefined ? true : input.rewrite_memo_links === true,
        trash_old_source: input.trash_old_source === undefined ? true : input.trash_old_source === true,
      }));
      return;
    }
  }
  if (resource === "quotations" && id && operation === "target" && method === "PATCH") {
    const input = await body(req);
    const quote = store.listQuotations(project).find((q) => q.quotation_id === id);
    if (!quote) throw new InputError("Quotation not found.", 404);
    const expected = parseTargetState(input.expected), restore = parseTargetState(input.restore);
    const target = restore?.target ?? quotation(input.target ?? input, sourceBlocks(store, project, quote.source_id));
    json(res, 200, await store.updateQuotationTarget(project, id, target, { expected, restore }));
    return;
  }
  if (resource === "quotations" && id && operation === "split" && method === "POST") {
    const input = await body(req);
    json(res, 200, await store.splitQuotation(project, id,
      splitQuotationInput(input.split_offset, input.split_before_block_id, input.coding_policy, input.split_before_segment_index)));
    return;
  }
  if (resource === "quotations" && id && operation === "undo-split" && method === "POST") {
    const input = await body(req);
    const rawQuotation = object(input.quotation, "Original quotation");
    if (rawQuotation.quotation_id !== id) {
      throw new InputError("Undo quotation_id must match the route quotation ID.");
    }
    const rightQuotationId = required(input.right_quotation_id, "right_quotation_id");
    const rawCoding = input.coding == null ? null : object(input.coding, "Original coding");
    json(res, 200, await store.undoSplitQuotation(project, {
      quotation: rawQuotation as never,
      coding: rawCoding as never,
      right_quotation_id: rightQuotationId,
      ...(typeof input.split_updated_at === "string" ? { split_updated_at: input.split_updated_at } : {}),
      left_state: parseTargetState(input.left_state),
      right_state: parseTargetState(input.right_state),
      ...(input.left_target && typeof input.left_target === "object" ? { left_target: input.left_target as never } : {}),
      ...(input.right_target && typeof input.right_target === "object" ? { right_target: input.right_target as never } : {}),
      ...(input.right_coding_id !== undefined ? { right_coding_id: input.right_coding_id as string | null } : {}),
      ...(input.left_coding_id !== undefined ? { left_coding_id: input.left_coding_id as string | null } : {}),
      ...(input.left_coding_updated_at !== undefined ? { left_coding_updated_at: input.left_coding_updated_at as string | null } : {}),
    }));
    return;
  }
  if (resource === "codes") {
    if (method === "GET" && id === "stats" && !operation) {
      const rawIds = url.searchParams.get("source_ids");
      const source_ids = rawIds !== null
        ? rawIds.split(",").map((s) => s.trim()).filter(Boolean)
        : undefined;
      json(res, 200, store.getCodebookStats(project, source_ids ? { source_ids } : undefined));
      return;
    }
    if (method === "POST" && id === "merge" && operation === "preview") {
      const input = await body(req);
      json(res, 200, store.previewMergeCode(
        project, required(input.from_code_id, "Source Code ID"), required(input.to_code_id, "Destination Code ID"),
      ));
      return;
    }
    if (method === "POST" && id === "undo" && !operation) {
      const input = await body(req);
      json(res, 200, await store.undoCodebookOp(project, required(input.op_id, "Codebook operation ID")));
      return;
    }
    if (method === "GET" && id && operation === "judge-slice") {
      json(res, 200, store.exportCodeJudgeSlice(project, id));
      return;
    }
    if (method === "POST" && !operation) {
      const input = await body(req);
      if (!id) {
        json(res, 201, await store.addCode(project, {
          ...codeOptions(input), name: required(input.name, "Code name"),
          parent_id: input.parent_id === null ? null : text(input.parent_id),
        }));
        return;
      }
      if (id === "merge") {
        json(res, 200, await store.mergeCode(project, {
          from_code_id: required(input.from_code_id, "Source Code ID"),
          to_code_id: required(input.to_code_id, "Destination Code ID"),
        }));
        return;
      }
      if (id === "split") {
        json(res, 200, await store.splitCode(project, {
          source_code_id: required(input.source_code_id, "Code ID"),
          new_names: texts(input.new_names, "New Code names") ?? [],
          as_children: input.as_children === true,
        }));
        return;
      }
    }
    if (id && method === "PATCH" && !operation) {
      const input = await body(req);
      if (input.needs_review !== undefined && typeof input.needs_review !== "boolean") {
        throw new InputError("needs_review must be a boolean.");
      }
      if (input.is_codable !== undefined && typeof input.is_codable !== "boolean") {
        throw new InputError("is_codable must be a boolean.");
      }
      json(res, 200, await store.renameCode(project, id, {
        is_codable: input.is_codable,
        ...codeOptions(input),
        name: text(input.name),
        needs_review: input.needs_review,
      }));
      return;
    }
    if (id && method === "POST" && operation === "move") {
      const input = await body(req);
      const parent = input.parent_id === null ? null : required(input.parent_id, "Parent Code ID");
      json(res, 200, await store.moveCode(project, id, parent));
      return;
    }
  }
  if (resource === "memos" && !operation) {
    if (!id && method === "GET") {
      const q = query.get("q");
      if (q !== null) {
        const limit = query.get("limit");
        json(res, 200, store.searchMemos(project, q, limit === null ? undefined : integer(limit, "Limit", 1)));
      } else {
        const scope = query.get("scope");
        json(res, 200, store.listMemos(project, {
          scope: scope === null ? undefined : choice(scope, memoScopes, "Memo scope"), code_id: query.get("code_id") ?? undefined,
        }));
      }
      return;
    }
    if (method === "POST" && id === "resolve-links") {
      const input = await body(req);
      json(res, 200, store.resolveMemoLinks(project, text(input.markdown) ?? ""));
      return;
    }
    if (method === "GET" && id) {
      json(res, 200, store.getMemo(project, id));
      return;
    }
    if (!id && method === "POST") {
      const input = await body(req);
      json(res, 201, await store.createMemo(project, {
        title: required(input.title, "Memo title"), markdown: text(input.markdown) ?? "",
        scope: choice(input.scope ?? "free", memoScopes, "Memo scope"),
        code_id: input.code_id === null ? null : text(input.code_id),
      }));
      return;
    }
    if (id && method === "PATCH") {
      const input = await body(req);
      json(res, 200, await store.updateMemo(project, id, {
        title: text(input.title), markdown: text(input.markdown), expected_updated_at: text(input.expected_updated_at),
        scope: input.scope === undefined ? undefined : choice(input.scope, memoScopes, "Memo scope"),
        code_id: input.code_id === null ? null : text(input.code_id),
      }));
      return;
    }
    if (id && method === "DELETE") {
      if (!await store.deleteMemo(project, id)) throw new InputError("Memo not found.", 404);
      json(res, 200, { deleted: true, memo_id: id });
      return;
    }
  }
  if (resource === "exemplars" && !operation) {
    if (!id && method === "GET") {
      json(res, 200, store.listExemplars(project, {
        code_id: query.get("code_id") ?? undefined, include_trashed: query.get("include_trashed") === "true",
      }));
      return;
    }
    if (!id && (method === "POST" || method === "PUT")) {
      const input = await body(req);
      json(res, 200, await store.upsertExemplar(project, {
        code_id: required(input.code_id, "Code ID"), quotation_id: required(input.quotation_id, "Quotation ID"),
        role: choice(input.role, exemplarRoles, "Exemplar role"), rationale: text(input.rationale),
        fields: openFields(input.fields),
      }));
      return;
    }
    if (id && method === "DELETE") {
      if (!await store.deleteExemplar(project, id)) throw new InputError("Exemplar not found.", 404);
      json(res, 200, { deleted: true, exemplar_id: id });
      return;
    }
  }
  if (resource === "codings" && !operation) {
    if (id === "codes" && method === "POST") {
      const {changes} = await body(req);
      if (!Array.isArray(changes)) throw new InputError("Expected coding changes.");
      json(res, 200, await store.changeCodingCodes(project, changes.map(item => {
        const row = object(item, "Change");
        const before = texts(row.before, "before"), after = texts(row.after, "after");
        if (!before || !after) throw new InputError("Expected before and after codes.");
        return { coding_id: required(row.coding_id, "Coding"), before, after };
      })));
      return;
    }
    if (!id && (method === "POST" || method === "PUT")) {
      const input = await body(req);
      const source = sourceId(text(input.source_id));
      const quotationId = text(input.quotation_id);
      if (quotationId) {
        if (!store.listQuotations(project, source).some((item) => item.quotation_id === quotationId)) {
          throw new InputError("Quotation not found on this Source.", 404);
        }
      }
      const target = quotationId ? undefined : quotation(input.target, sourceBlocks(store, project, source));
      json(res, 200, await store.upsertCoding(project, {
        source_id: source, quotation_id: quotationId,
        target,
        code_ids: codeIds(store, project, input.code_ids),
        memo: text(input.memo), fields: openFields(input.fields),
      }));
      return;
    }
    if (id && method === "DELETE") {
      const deleted = await store.deleteCoding(project, id);
      if (!deleted) throw new InputError("Coding not found.", 404);
      json(res, 200, deleted);
      return;
    }
    if (id === "restore" && method === "POST") {
      const input = await body(req);
      const partial = object(input.coding, "Coding");
      const source = sourceId(text(partial.source_id));
      const coding: Coding = {
        coding_id: required(partial.coding_id, "Coding ID"),
        source_id: source,
        quotation_id: required(partial.quotation_id, "Quotation ID"),
        code_ids: texts(partial.code_ids, "Code IDs") ?? [],
        memo: text(partial.memo) ?? "",
        fields: openFields(partial.fields) ?? {},
        created_at: required(partial.created_at, "Coding creation time"),
        updated_at: required(partial.updated_at, "Coding update time"),
      };
      const existingQuote = store.listQuotations(project, source).find((item) => item.quotation_id === coding.quotation_id);
      let restoredQuote: Quotation | undefined;
      if (!existingQuote) {
        const blocks = sourceBlocks(store, project, source);
        const quote = object(input.quotation, "Quotation");
        if (quote.source_id !== source || quote.quotation_id !== coding.quotation_id) throw new InputError("Quotation does not match the Coding.");
        restoredQuote = {
          quotation_id: coding.quotation_id, source_id: source, target: openFields(quote.fields)?.migration_needs_reanchor === true
            ? quote.target as Quotation["target"] : quotation(quote.target, blocks),
          origin_mark_id: text(quote.origin_mark_id ?? undefined),
          created_at: required(quote.created_at, "Quotation creation time"),
          updated_at: required(quote.updated_at, "Quotation update time"),
          fields: openFields(quote.fields) ?? {},
        };
      }
      json(res, 200, await store.restoreCoding(project, { coding, quotation: restoredQuote }));
      return;
    }
  }
  if (resource === "staging" && !id && method === "POST") {
    const input = await body(req);
    const source = sourceId(text(input.source_id));
    const target = object(input.target, "Exemplar proposal target");
    json(res, 201, store.addStagingItem({
      project_slug: project, source_id: source,
      kind: choice(input.kind, ["exemplar_proposal"], "Staging kind"),
      agent: text(input.agent) ?? "coding-agent",
      target: target.quotation_id
        ? { quotation_id: required(target.quotation_id, "Quotation ID") }
        : { inline_target: quotation(target.inline_target, sourceBlocks(store, project, source)) },
      code_id: required(input.code_id, "Code ID"), role: choice(input.role, exemplarRoles, "Exemplar role"),
      rationale: required(input.rationale, "Rationale"), fields: openFields(input.fields), force: input.force === true,
    }));
    return;
  }
  if (resource === "staging" && id && method === "POST") {
    if (operation === "decide") {
      const input = await body(req);
      const action = choice(input.action, ["approve", "reassign", "dismiss"], "Staging decision");
      const item = store.listStagingItems(project).find((proposal) => proposal.staging_id === id);
      if (!item) throw new InputError("Staging item not found.", 404);
      const selected = text(input.confirmed_code_id ?? undefined);
      const confirmed = action === "approve" ? selected ?? item.code_id ?? item.suggested_code_id ?? undefined
        : action === "reassign" ? selected : undefined;
      const isMergeConflictApprove = item.kind === "merge_conflict" && action === "approve";
      const appliesCoding = action !== "dismiss" && item.kind !== "exemplar_proposal" && !isMergeConflictApprove &&
        (action === "reassign" || item.kind === "code_suggestion" || confirmed || (item.target && item.suggested_code_name));
      if (appliesCoding) {
        if (!confirmed) throw new InputError("Select or create a Code and supply its confirmed_code_id.", 409);
        if (!item.target) throw new InputError("A Coding requires a Quotation target.", 409);
        codeIds(store, project, [confirmed]);
        if ("quotation_id" in item.target) {
          const quotationId = item.target.quotation_id;
          if (!store.listQuotations(project, item.source_id).some((quote) => quote.quotation_id === quotationId)) {
            throw new InputError("Quotation not found on this Source.", 404);
          }
        }
      }
      json(res, 200, await store.decideStagingItem(project, id, {
        action, confirmed_code_id: confirmed, rationale: text(input.rationale),
      }));
      return;
    }
    if (operation === "retract") {
      json(res, 200, await store.retractCalibration(project, id));
      return;
    }
  }
  if (resource === "criteria") {
    if (!id && method === "POST") {
      const input = await body(req);
      json(res, 201, await store.upsertCriterion(project, {
        title: required(input.title, "Criterion title"),
        description: text(input.description) ?? "",
        eval_method: choice(input.eval_method ?? "llm_judge", evalMethods, "Evaluation method"),
        linked_code_id: input.linked_code_id == null ? null : codeIds(store, project, [input.linked_code_id])[0],
      }));
      return;
    }
    if (id && !operation && method === "PATCH") {
      const input = await body(req);
      const current = findCriterion(store, project, id);
      json(res, 200, await store.upsertCriterion(project, {
        criterion_id: id,
        title: input.title === undefined ? current.title : required(input.title, "Criterion title"),
        description: text(input.description) ?? current.description,
        eval_method: input.eval_method === undefined ? current.eval_method : choice(input.eval_method, evalMethods, "Evaluation method"),
        linked_code_id: input.linked_code_id == null ? input.linked_code_id : codeIds(store, project, [input.linked_code_id])[0],
      }));
      return;
    }
    if (id && !operation && method === "DELETE") {
      if (!await store.deleteCriterion(project, id)) throw new InputError("Criterion not found.", 404);
      json(res, 200, { deleted: true, criterion_id: id });
      return;
    }
    if (id && operation === "grade" && method === "POST") {
      const input = await body(req);
      findCriterion(store, project, id);
      const source = sourceId(text(input.source_id));
      store.getSourceMeta(project, source);
      json(res, 200, store.gradeCriterion(project, {
        criterion_id: id, source_id: source,
        grade: input.grade === null ? null : choice(input.grade, verdicts, "Grade"),
        note: text(input.note ?? undefined),
      }));
      return;
    }
  }
  if (resource === "drift-context" && id && !operation && method === "GET") {
    json(res, 200, store.getDriftContext(project, id));
    return;
  }
  if (resource === "snapshots") {
    if (!id && !operation && method === "POST") {
      const input = await body(req);
      json(res, 201, await store.saveSnapshot(project, {
        name: required(input.name, "Snapshot name"),
        note: text(input.note),
      }));
      return;
    }
    if (id && operation === "restore" && method === "POST") {
      const input = hasBody(req) ? await body(req) : {};
      json(res, 200, await store.restoreSnapshot(project, id, {
        also_restore_trashed_sources: texts(input.also_restore_trashed_sources, "Source IDs"),
      }));
      return;
    }
    if (id && operation === "diff" && method === "GET") {
      const to = query.get("to") ?? "current";
      json(res, 200, store.diffSnapshots(project, id, to));
      return;
    }
    if (id && operation === "import" && method === "POST") {
      const input = await body(req);
      const policy = input.conflict_policy === undefined
        ? undefined
        : choice(input.conflict_policy, conflictPolicies, "Conflict policy");
      json(res, 200, await store.importFromSnapshot(project, {
        snapshot_id: id,
        source_ids: texts(input.source_ids, "Source IDs"),
        code_ids: texts(input.code_ids, "Code IDs"),
        conflict_policy: policy,
      }));
      return;
    }
  }
  throw new InputError("API route not found.", 404);
}

export function createTracecraftServer(
  store: WorkspaceStore,
  webRoot = webDist,
  agentOptions?: AgentBridgeOptions,
  instanceToken = randomBytes(32).toString("hex"),
) {
  const agents = createAgentBridge(store, body, json, agentOptions);
  const server = createServer(async (req, res) => {
    try {
      const host = req.headers.host ?? "";
      if (!/^(127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i.test(host)) throw new InputError("Use a loopback address.", 403);
      if (req.headers.origin && req.headers.origin !== "http://" + host) throw new InputError("Origin does not match this Tracecraft server.", 403);
      const url = new URL(req.url ?? "/", "http://localhost");
      const segments = url.pathname.split("/").filter(Boolean).map((value) => decodeURIComponent(value));
      if (segments[0] === "api") {
        const route = segments.slice(1);
        if (!(await agents.handle(req, res, url, route))) await api(store, req, res, url, route, instanceToken);
      } else {
        await staticAsset(req, res, webRoot, decodeURIComponent(url.pathname));
      }
    } catch (error) {
      if (res.headersSent) {
        res.destroy();
        return;
      }
      const message = error instanceof Error ? error.message : String(error);
      const status =
        error instanceof InputError || error instanceof AgentError
          ? error.status
          : error instanceof StoreError
            ? (error.code === "NOT_FOUND" ? 404 : error.code === "INVALID_INPUT" ? 400 : 409)
            : error instanceof URIError || /^(No adapter recognizes|Unknown adapter)/.test(message)
              ? 400
              : /not found/i.test(message)
                ? 404
                : 500;
      json(res, status, error instanceof AgentError ? { error: error.message, code: error.code } : errorPayload(error));
    }
  });
  const closeServer = server.close.bind(server);
  server.close = (callback) => {
    agents.close();
    return closeServer(callback);
  };
  return server;
}
