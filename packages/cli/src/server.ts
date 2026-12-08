import { createHash } from "node:crypto";
import fs from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { importPathIntoStore } from "@tracecraft/adapters";
import type { Coding, OpenFields, Quotation, WorkspaceStore } from "@tracecraft/core";
import {
  choice, codeIds, evalMethods, InputError, integer, object, projectSlug, quotation, required,
  reviewStates, sourceBlocks, stagingStates, verdicts,
} from "./inputs.js";

const webDist = fileURLToPath(new URL("../../web/dist/", import.meta.url));
const mimeTypes: Record<string, string> = {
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
    templates: texts(input.templates, "Templates"),
    eval_method: input.eval_method === undefined ? undefined : choice(input.eval_method, evalMethods, "Evaluation method"),
  };
}

function sourceId(id: string | undefined): string {
  if (!id || !/^src_[a-f0-9]+$/.test(id)) throw new InputError("Source not found.", 404);
  return id;
}

function currentCursor(store: WorkspaceStore, project: string) {
  const cursor = store.getPollCursor(project);
  const dir = path.join(store.projectDir(project), "sources");
  const hash = createHash("sha1").update(cursor.etag);
  const sources = fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory() ? fs.readdirSync(dir).sort() : [];
  // The parent directory's mtime stays put while a CLI process updates an existing Source.
  for (const source of sources) {
    for (const filename of ["meta.json", "blocks.jsonl"]) {
      const stat = fs.statSync(path.join(dir, source, filename), { throwIfNoEntry: false });
      if (stat) hash.update(`${source}/${filename}:${stat.size}:${stat.mtimeMs}\n`);
    }
  }
  return { ...cursor, etag: hash.digest("hex").slice(0, 16) };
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
): Promise<void> {
  const [service, slug, resource, id, operation] = segments;
  const method = req.method;
  const query = url.searchParams;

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
  if (service !== "projects" || segments.length > 5) throw new InputError("API route not found.", 404);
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

  if (!id && method === "GET") {
    switch (resource) {
      case undefined:
      case "summary":
        json(res, 200, store.getProjectSummary(project));
        return;
      case "sources":
        json(res, 200, store.getProjectSummary(project).sources);
        return;
      case "poll": {
        const cursor = currentCursor(store, project);
        const tag = `"${cursor.etag}"`;
        res.setHeader("ETag", tag);
        if (req.headers["if-none-match"] === tag) {
          res.writeHead(304).end();
        } else {
          json(res, 200, cursor);
        }
        return;
      }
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

  if (!id && resource === "import" && method === "POST") {
    const input = await body(req);
    json(res, 200, await importPathIntoStore(store, required(input.path, "Source path"), {
      project_slug: project, adapter: text(input.adapter),
      as_new: input.as_new === true, import_marks: input.import_marks === true,
    }));
    return;
  }
  if (resource === "sources" && id) {
    const source = sourceId(id);
    if (method === "GET" && (!operation || operation === "outline")) {
      const detail = store.getSourceDetail(project, source);
      json(res, 200, operation === "outline"
        ? { meta: detail.meta, turn_outline: detail.turn_outline, outlier_flags: detail.outlier_flags }
        : detail);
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
  }
  if (resource === "codes") {
    if (method === "POST" && !operation) {
      const input = await body(req);
      if (!id) {
        json(res, 201, await store.addCode(project, {
          ...codeOptions(input), name: required(input.name, "Code name"), parent_id: text(input.parent_id),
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
      json(res, 200, await store.renameCode(project, id, { ...codeOptions(input), name: text(input.name) }));
      return;
    }
    if (id && method === "POST" && operation === "move") {
      const input = await body(req);
      const parent = input.parent_id === null ? null : required(input.parent_id, "Parent Code ID");
      json(res, 200, await store.moveCode(project, id, parent));
      return;
    }
  }
  if (resource === "codings" && !operation) {
    if (!id && (method === "POST" || method === "PUT")) {
      const input = await body(req);
      const source = sourceId(text(input.source_id));
      const blocks = sourceBlocks(store, project, source);
      const quotationId = text(input.quotation_id);
      if (quotationId && !store.listQuotations(project, source).some((item) => item.quotation_id === quotationId)) {
        throw new InputError("Quotation not found on this Source.", 404);
      }
      json(res, 200, await store.upsertCoding(project, {
        source_id: source, quotation_id: quotationId,
        target: quotationId ? undefined : quotation(input.target, blocks),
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
      const blocks = sourceBlocks(store, project, source);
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
        const quote = object(input.quotation, "Quotation");
        if (quote.source_id !== source || quote.quotation_id !== coding.quotation_id) throw new InputError("Quotation does not match the Coding.");
        restoredQuote = {
          quotation_id: coding.quotation_id, source_id: source, target: quotation(quote.target, blocks),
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
  if (resource === "staging" && id && method === "POST") {
    if (operation === "decide") {
      const input = await body(req);
      const action = choice(input.action, ["approve", "reassign", "dismiss"], "Staging decision");
      const confirmed = text(input.confirmed_code_id);
      if (confirmed) codeIds(store, project, [confirmed]);
      if (action === "reassign") required(confirmed, "Confirmed Code ID");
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
  if (resource === "criteria" && method === "POST") {
    const input = await body(req);
    if (!id) {
      json(res, 201, await store.upsertCriterion(project, {
        title: required(input.title, "Criterion title"),
        description: text(input.description) ?? "",
        eval_method: choice(input.eval_method ?? "llm_judge", evalMethods, "Evaluation method"),
        linked_code_id: input.linked_code_id == null ? null : codeIds(store, project, [input.linked_code_id])[0],
      }));
      return;
    }
    if (operation === "grade") {
      if (!store.getCriteria(project).criteria.some((criterion) => criterion.criterion_id === id)) {
        throw new InputError("Criterion not found.", 404);
      }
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
  throw new InputError("API route not found.", 404);
}

export function createTracecraftServer(store: WorkspaceStore, webRoot = webDist) {
  return createServer(async (req, res) => {
    try {
      const host = req.headers.host ?? "";
      if (!/^(127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i.test(host)) throw new InputError("Use a loopback address.", 403);
      if (req.headers.origin && req.headers.origin !== "http://" + host) throw new InputError("Origin does not match this Tracecraft server.", 403);
      const url = new URL(req.url ?? "/", "http://localhost");
      const segments = url.pathname.split("/").filter(Boolean).map((value) => decodeURIComponent(value));
      if (segments[0] === "api") {
        await api(store, req, res, url, segments.slice(1));
      } else {
        await staticAsset(req, res, webRoot, decodeURIComponent(url.pathname));
      }
    } catch (error) {
      if (res.headersSent) {
        res.destroy();
        return;
      }
      const message = error instanceof Error ? error.message : String(error);
      const status = error instanceof InputError ? error.status :
        error instanceof URIError ? 400 : /not found/i.test(message) ? 404 :
          /changed non-appendably/i.test(message) ? 409 : 500;
      json(res, status, { error: message });
    }
  });
}
