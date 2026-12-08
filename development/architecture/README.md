# Tracecraft Architecture (Implemented v0.1 Map)

This directory documents the **implemented** structure and behavior contracts of `<workspace-root>\tracecraft`. Every claim below reflects current code. Proposed features and future design exploration belong outside this repository (in the owning research workstream's `notes-and-status/` and `compound/`).

For the full CLI command syntax and HTTP REST endpoint table, see [packages/cli/README.md](../../packages/cli/README.md). For frontend token and UI consistency guardrails, see [DESIGN.md](../../DESIGN.md).

---

## High-Level Module Map

Tracecraft is a 4-package TypeScript (`pnpm`) monorepo built on Node's built-in `node:sqlite` (zero native C++ addon builds):

```
packages/adapters  ──►  packages/core  ◄──  packages/cli (CLI + HTTP server)  ◄──  packages/web (React UI)
  (decode & raw          (plain-file          (JSON CLI, REST API, 2s /poll,         (served from
   archiving)             store + FTS5)        static dist hosting)                   packages/web/dist)
```

---

## 1. Core Domain Store & Local Index (`packages/core`)

**Code anchors:** `packages/core/src/types.ts`, `dto.ts`, `store.ts`, `fs-io.ts`, `anchoring.ts`, `calibration.ts`, `outline.ts`, `snapshots.ts`, `sqlite-index.ts`, `errors.ts`.

### Durable Plain-File Layout (`<dataRoot>`)
`<dataRoot>` defaults to `<OneDrive>/<private-workspace>/<research-workspace>/tracecraft-data-collection` (probing `OneDriveConsumer`, `OneDrive`, `OneDriveCommercial`, `~/Library/CloudStorage/OneDrive-Personal`, fallback `~/tracecraft-data-collection`, override via `TRACECRAFT_DATA_DIR` / `--data-dir`):

```text
<dataRoot>/
  raw-library/<harness>/<sha16>-<name>   # Optional deduplicated raw copies (--archive-raw / project fields)
  projects/<slug>/
    project.yaml                         # ProjectConfig (incl. open `fields`: working_doc, archive_raw, raw_library_dir)
    codebook.yaml                        # Recursive CodeTree (soft-archived `merged_into`, `needs_review`)
    criteria.yaml                        # EvalGen criteria definitions
    criteria-grades.jsonl                # Append-only per-source pass/fail/clear grade events
    sources/<source-id>/
      meta.json                          # SourceMeta (dedupe_key, raw_ref, review_state, verdict, fields)
      blocks.jsonl                       # Lossless NormalizedBlock stream (never truncated on disk)
    annotations/
      quotations.jsonl                   # Independent 3-level Quotations (whole_source | block_range | text_span)
      codings.jsonl                      # Human-confirmed Codings (1:1 per quotation, multi-code + memo + fields)
      staging.jsonl                      # Append-only agent & snapshot-conflict proposals
      calibration.jsonl                  # Append-only human approve/reassign/dismiss/retract events
    snapshots/<snapshot-id>/             # Lightweight QDA checkpoints (7 metadata/annotation files only; never duplicates sources/)
```

### Implemented Behavior Invariants
- **Single-project write serialization & atomic I/O:** `WorkspaceStore` serializes all mutations for a project behind a per-project in-memory queue (`project:<slug>`) and writes files via temp-file rename with Windows `EPERM`/`EBUSY` retries (`fs-io.ts`). Cross-process locking between independent CLI appends and snapshot restores is intentionally not implemented in v0.1.
- **Immutable staging reduction:** `staging.jsonl` and `calibration.jsonl` are append-only; effective item status (`pending | approved | reassigned | dismissed`) is folded by `staging_id` (`calibration.ts`), supporting clean `retract` Undo and cold-start gating (`human_coded_sources >= 5` unless `--force`).
- **Lightweight QDA snapshots:** `saveSnapshot` generates an ASCII-safe `snapshot_id` while preserving Unicode display names (`meta.name`). `restoreSnapshot` and `importFromSnapshot` take an automatic safety backup first; conflicting codings on the same Quotation default to staging a `merge_conflict` item whose approval atomically applies `incoming_code_ids`, `incoming_memo`, and `incoming_fields` while returning `previous_coding` for Undo. Scoped `--codes` imports compare and merge strictly within the selected code set without deleting out-of-scope codes.
- **Rebuildable local SQLite index:** `LocalSqliteIndex` lives outside `<dataRoot>` (local app cache, never synced via OneDrive). `indexSource` / `reindex` execute inside SQLite transactions, skip noisy `meta` blocks in FTS5 (indexing `compaction`, `context_edit`, `frontmatter`), and `updateSourceState` updates `sources_idx` without re-reading `blocks.jsonl`. Deleting the SQLite file and calling `reindex()` reconstructs full search and P90 outlier baselines.

---

## 2. Two-Stage Multi-Harness Adapters (`packages/adapters`)

**Code anchors:** `packages/adapters/src/index.ts`, `shared.ts`, `alt-theory.ts`, `codex.ts`, `jsonl.ts`, `zcode.ts`, `markdown.ts`.

- **Normalized 5-primitive output:** Every adapter translates upstream records into `NormalizedBlock` (`message`, `thinking`, `tool_call`, `tool_result`, `meta`) plus `SourceMeta` metadata (`source_identity_kind`, `native_session_id`, `primary_model`, `lineage`, `source_truncated`).
- **Implemented adapters:**
  - `alt-theory`: preserves active-branch pruning via `runs.jsonl`, 4-level per-message model/thinking metadata, explicit body primary anchor with `thinking` rendered before `message`, optional one-time `marks.json` import (`origin_mark_id` tombstone prevents resurrection).
  - `codex`: supports `.jsonl` and `.jsonl.zst` (`node:zlib`), reconstructs `history_base` chains by byte offset (recording `source_truncated` + `codex_history_gap` on missing ancestors), preserves rollback raw rows as `meta`, keeps unprojected `image_generation_call.result`.
  - `agy`: resolves `.system_generated/logs` UUID paths, prefers `transcript_full.jsonl` over truncated `transcript.jsonl`, pairs `GENERIC` tool outputs in order.
  - `zcode`: opens native `~/.zcode/cli/db/db.sqlite` read-only (`PRAGMA busy_timeout = 5000`, `BEGIN` snapshot), supports 4 entry paths + `<path>::<session-id>`, reconstructs active rewind branches (`revert`), preserves causal tool/reasoning sequence without cross-tool reordering, filters empty `step-start`/`step-finish` markers, projects `compaction` summaries, and preserves tool attachments.
  - `markdown` & `generic-jsonl`: clean fallback for research notes and generic JSONL transcripts.
- **Metadata compaction & optional raw archiving:** `compactMeta(value, stripResult)` strips already-projected bulk text/argument/tool-schema payloads from `meta_data` while preserving unprojected fields (e.g., images). `importPathIntoStore` supports opt-in/project-default `archive_raw` copying single-file raw sources into a SHA-256 deduplicated `raw-library/` (automatically skipping multi-session SQLite DBs) and storing portable relative `raw_ref` paths.

---

## 3. CLI, Local HTTP Server, Agent Skill & Web Workbench (`packages/cli`, `skills/tracecraft`, `packages/web`)

**Code anchors:** `packages/cli/src/main.ts`, `server.ts`, `views.ts`; `skills/tracecraft/SKILL.md`; `packages/web/src/App.tsx`, `api.ts`, `components/*`.

- **Split heavy-vs-light refresh contract:** Opening a source fetches `GET /sources/:id` (with `meta_data` stripped and `tool_result > 32 KB` returned as head/tail preview plus `content_truncated: true`, expandable on demand via `GET /sources/:id/blocks/:blockId`). Subsequent mutations and 2-second `GET /poll?source_id=<id>` (`If-None-Match` + `blocks_etag`) refresh only `GET /sources/:id/annotations` unless `blocks_etag` changes.
- **Project working doc & agent handoff:** `PATCH /api/projects/:slug` updates open `project.yaml` `fields` (such as `working_doc`, `archive_raw`, `raw_library_dir`), `GET /working-doc` serves a safe read-only preview (plain text/Markdown/CSV/JSON/YAML up to 512 KB), and the workbench exposes one-click `Copy Ref` actions at source, turn, and quotation levels alongside `skills/tracecraft/SKILL.md`.
- **Workbench UI contract:** Implements Option 3 default layout + toggleable Option 1 inline scan-margin, coupled left/right-snappable navigation rail + collapsible DSH strip, EvalGen per-criterion grading, lightweight snapshot popover, and `Ctrl+K` cross-project search, adhering to the token and performance guardrails in [DESIGN.md](../../DESIGN.md).
