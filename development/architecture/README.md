# Tracecraft Architecture (Implemented v0.2 Map)

This directory documents the **implemented** structure and behavior contracts of `<workspace-root>\tracecraft`. Every claim below reflects current code. Proposed features and future design exploration belong outside this repository (in the owning research workstream's `notes-and-status/` and `compound/`).

For the full CLI command syntax and HTTP REST endpoint table, see [packages/cli/README.md](../../packages/cli/README.md). For frontend token and UI consistency guardrails, see [DESIGN.md](../../DESIGN.md).

---

## High-Level Module Map

Tracecraft is a 5-package TypeScript/Electron (`pnpm`) monorepo built on Node's built-in `node:sqlite` (zero native C++ addon builds):

```
packages/adapters  ──►  packages/core  ◄──  packages/cli (CLI + HTTP server)  ◄──  packages/web (React UI)
  (decode & raw          (plain-file          (JSON CLI, REST API, 2s /poll,         (served from
   archiving)             store + FTS5)        static dist hosting)                   packages/web/dist)
                                                    ▲
                                            packages/desktop (Electron shell, in-process server + native IPC)
```

---

## 1. Core Domain Store & Local Index (`packages/core`)

**Code anchors:** `packages/core/src/types.ts`, `dto.ts`, `store.ts`, `memos.ts`, `export-html.ts`, `fs-io.ts`, `anchoring.ts`, `calibration.ts`, `outline.ts`, `snapshots.ts`, `sqlite-index.ts`, `errors.ts`.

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
      meta.json                          # SourceMeta (content_kind, dedupe_key, raw_ref, review_state, trashed_at, append_markers, verdict, fields)
      blocks.jsonl                       # Lossless NormalizedBlock stream (never truncated on disk)
    memos/<memo-id>.md                   # Analytical Memos (YAML frontmatter + Markdown body + [[quote:<qid>]] links)
    annotations/
      quotations.jsonl                   # Independent 4-kind Quotations (whole_source | block_range | text_span | multi_span)
      codings.jsonl                      # Human-confirmed Codings (1:1 per quotation, multi-code + memo + fields)
      exemplars.jsonl                    # Single-code Key Cases (typical | atypical | close_but_no) unique per (code_id, quotation_id)
      staging.jsonl                      # Append-only agent, exemplar_proposal, & snapshot-conflict proposals
      calibration.jsonl                  # Append-only human approve/reassign/dismiss/retract events
    snapshots/<snapshot-id>/             # Lightweight QDA checkpoints (metadata, annotations, exemplars, & memos/; never duplicates sources/)
```

### Implemented Behavior Invariants
- **Single-project write serialization & atomic I/O:** `WorkspaceStore` serializes all mutations for a project behind a per-project in-memory queue (`project:<slug>`) and writes files via temp-file rename with Windows `EPERM`/`EBUSY` retries (`fs-io.ts`). Cross-process locking between independent CLI appends and snapshot restores is intentionally not implemented in v0.1.
- **Immutable staging reduction:** `staging.jsonl` and `calibration.jsonl` are append-only; effective item status (`pending | approved | reassigned | dismissed`) is folded by `staging_id` (`calibration.ts`), supporting clean `retract` Undo and cold-start gating (five files with actual code assignments unless `--force`). Named reading rounds live in `reading-rounds.jsonl` and are independent of staging and code changes.
- **Graded trash, safe continued-session updates, snapshot-safe `Fork & Migrate`, & reversible codebook merges:** `trashSource` soft-hides a source via `trashed_at` while preserving files/quotations for recovery; `previewPurgeSource` reports broken Memo `[[quote:<qid>]]` refs prior to confirmed `purgeSource`; `saveImportedSource` surfaces structured `TRASHED_DUPLICATE`, `REVIEWED_APPEND_CONFIRM`, `HISTORY_DIVERGED`, and `AMBIGUOUS_IMPORT_TARGET` conflicts rather than silently mutating reviewed or diverged sources; `forkMigrateSourceBlocks` and `update_policy: "fork_migrate"` never mutate `sources/<oldId>/blocks.jsonl` in place — instead they take a `migration_rollback`-tagged safety backup, create a new Source, migrate Quotations (promoting cross-cut spans to `multi_span`, narrowing merged `block_range` to exact spans, carrying unresolved `migration_unmatched_segments`, and preserving `imported-marks.jsonl` tombstones), rewrite Memo `[[quote]]` links, and soft-trash the old Source (with symmetric visibility rollback when restoring the backup); `previewMergeCode` + `mergeCode` persist full inverse rollback records so `undoCodebookOp` restores merged codes, codings, criteria, exemplars, and memos losslessly.
- **Analytical Memos, single-code Key Cases, Quotation splitting, & Offline HTML export:** Memos persist as plain `.md` files with optimistic-lock `expected_updated_at` (HTTP `409` on external disk edits) and 3-state `resolveMemoLinks` (`active | trashed | purged`); `exportCodeJudgeSlice` emits single-code `typical / atypical / close_but_no` slices with imbalance warnings; `splitQuotation` splits `text_span`, `multi_span`, or `block_range` quotations with 3 coding policies (`duplicate | keep_left | keep_right`) and conflict-checked `undoSplitQuotation` rollback (`409` if either half was modified or referenced later); `exportProjectHtml` generates zero-dependency offline interactive HTML bundles (Code/Source filters, `[[quote]]` jumps, collapsible thinking/tools/meta blocks, strict CSP, trashed sources excluded).
- **Lightweight QDA snapshots:** `saveSnapshot` generates an ASCII-safe `snapshot_id` while preserving Unicode display names (`meta.name`) and includes `annotations/exemplars.jsonl` plus `memos/*.md`. `restoreSnapshot` and `importFromSnapshot` take an automatic safety backup first (carrying reverse `migration_rollback` metadata when undoing a migration) and report trashed/purged referenced sources (supporting optional atomic `also_restore_trashed_sources`); `importFromSnapshot` compares Quotation targets in addition to Code IDs and Memos, staging a `merge_conflict` item (with `incoming_target`, `incoming_code_ids`, `incoming_memo`, `incoming_fields`) by default. Scoped `--codes` imports compare and merge strictly within the selected code set without deleting out-of-scope codes.
- **Rebuildable local SQLite index & discovery cache:** `LocalSqliteIndex` lives outside `<dataRoot>` (local app cache, explicitly refusing OneDrive-synced locations for `discovery_cache_v1`), sets `PRAGMA busy_timeout = 5000` before `PRAGMA journal_mode = WAL`, and maintains FTS5 indices for blocks and Memos, P90 outlier baselines, and an `mtime + size` metadata cache (`discovery_cache_v1`) for fast multi-harness scanning. Deleting the SQLite file and calling `reindex()` reconstructs all derived indices cleanly.

---

## 2. Two-Stage Multi-Harness Adapters (`packages/adapters`)

**Code anchors:** `packages/adapters/src/index.ts`, `shared.ts`, `alt-theory.ts`, `codex.ts`, `jsonl.ts`, `zcode.ts`, `markdown.ts`, `discover.ts`, `discovery-search.ts`, `discovery-search-worker.ts`, `source-updates.ts`.

- **Normalized 5-primitive output:** Every adapter translates upstream records into `NormalizedBlock` (`message`, `thinking`, `tool_call`, `tool_result`, `meta`) plus `SourceMeta` metadata (`source_identity_kind`, `native_session_id`, `primary_model`, `lineage`, `source_truncated`).
- **Implemented adapters:**
  - `alt-theory`: preserves active-branch pruning via `runs.jsonl`, 4-level per-message model/thinking metadata, explicit body primary anchor with `thinking` rendered before `message`, optional one-time `marks.json` import (`origin_mark_id` tombstone prevents resurrection).
  - `codex`: supports `.jsonl` and `.jsonl.zst` (`node:zlib`), reconstructs `history_base` chains by byte offset (recording `source_truncated` + `codex_history_gap` on missing ancestors), preserves rollback raw rows as `meta`, keeps unprojected `image_generation_call.result`.
  - `agy`: resolves `.system_generated/logs` UUID paths, prefers `transcript_full.jsonl` over truncated `transcript.jsonl`, pairs `GENERIC` tool outputs in order.
  - `zcode`: opens native `~/.zcode/cli/db/db.sqlite` read-only (`PRAGMA busy_timeout = 5000`, `BEGIN` snapshot), supports 4 entry paths + `<path>::<session-id>`, reconstructs active rewind branches (`revert`), preserves causal tool/reasoning sequence without cross-tool reordering, filters empty `step-start`/`step-finish` markers, projects `compaction` summaries, and preserves tool attachments.
  - `markdown` & `generic-jsonl`: clean fallback for research notes (`content_kind: "document"`, byte-exact structural chunking within 160–800 chars preserving raw concatenation) and generic JSONL transcripts. Cross-paragraph/list/heading selections are re-anchored via a Markdown-prefix- and whitespace-stripped fallback in `packages/core/src/anchoring.ts`.
- **Metadata compaction, fast local discovery, & read-only update checks:** `compactMeta(value, stripResult)` strips already-projected bulk text/argument/tool-schema payloads from `meta_data` while preserving unprojected fields (e.g., images). `importPathIntoStore` supports opt-in/project-default `archive_raw` copying single-file raw sources into a SHA-256 deduplicated `raw-library/` (automatically skipping multi-session SQLite DBs) and storing portable relative `raw_ref` paths. `discoverLocalSessions` + worker-isolated `searchLocalSessions` (k-way merged newest-first across harnesses, early-exit & abort-cancellable) + `checkSourceUpdates` accelerate multi-harness intake and detect upstream appends/divergences without mutating disk.

---

## 3. CLI, Local HTTP Server, Desktop Shell, Agent Skill & Web Workbench (`packages/cli`, `packages/desktop`, `skills/tracecraft`, `packages/web`)

**Code anchors:** `packages/cli/src/main.ts`, `server.ts`, `views.ts`; `packages/desktop/main.cjs`, `preload.cjs`; `skills/tracecraft/SKILL.md`; `packages/web/src/App.tsx`, `api.ts`, `desktop.ts`, `components/*`.

- **Electron desktop shell (`packages/desktop`):** Runs `WorkspaceStore` and `createTracecraftServer` in-process with CLI-identical `dataRoot` / hashed `indexPath` resolution, coordinates single-writer access per workspace via an authenticated `server-<rootKey>.json` instance token checked against `GET /api/health` (and refuses to dual-write if an older Tracecraft server holds the default port), exposes trusted-origin-gated native IPC (`pickDirectory`, `pickFiles`, `revealPath`, `openPath` with executable safety guard, `openInEditor`, `openExternal`, `webUtils.getPathForFile`), blocks cross-origin `will-navigate` file drops, and isolates `TRACECRAFT_DESKTOP_SMOKE=1` defaults inside `os.tmpdir()`.

- **Local Agent bridge:** `packages/cli/src/agent-bridge/` connects to Alt Theory over loopback HTTP/SSE and launches Codex app-server over stdio. Tracecraft persists project-to-thread pointers in a per-workspace local SQLite cache. Providers own their conversation history, tools, and approvals. Agent replies leave the QDA records to the existing Tracecraft CLI and Staging workflow. See the [Agent API](../../packages/cli/README.md#local-agent-api).

- **Split heavy-vs-light refresh contract:** Opening a source fetches `GET /sources/:id` (with `meta_data` stripped and `tool_result > 32 KB` returned as head/tail preview plus `content_truncated: true`, expandable on demand via `GET /sources/:id/blocks/:blockId`). Subsequent mutations and 2-second `GET /poll?source_id=<id>` (`If-None-Match` + `blocks_etag`) refresh only `GET /sources/:id/annotations` unless `blocks_etag` changes.
- **Project working doc & agent handoff:** `PATCH /api/projects/:slug` updates open `project.yaml` `fields` (such as `working_doc`, `archive_raw`, `raw_library_dir`), `GET /working-doc` serves a safe read-only preview (plain text/Markdown/CSV/JSON/YAML up to 512 KB), and the workbench exposes one-click `Copy Ref` actions at source, turn, and quotation levels alongside `skills/tracecraft/SKILL.md`.
- **Workbench UI contract:** Implements Option 3 default layout + toggleable Option 1 Word-Comment-aligned inline scan-margin, coupled left/right-snappable navigation rail (with 0.3s hover-delayed micro-controls) + collapsible DSH strip, collapsible 30s auto-hide top-right utility pill (with right-tail double-click fold, 3-state inline highlight code badges `none | short | full`, default-OFF `evalMode` gating `Pass/Fail` & EvalGen Criteria, and default-OFF `aiEnabled`), 30s auto-hide `DocHeader` action row, atomic overlapping/nested span highlights + click action bar & overlap disambiguation + in-place boundary trim + in-place Quotation splitting with Undo, local-only dual reading position (`hooks/useReadingPosition.ts`), persistent `append_markers` dividers + 4-way import conflict modal, batch read-only source update checks (`LeftSourceNav.tsx`) + cancellable full-text local discovery search (`ImportDialog.tsx`), generalized Dual-Pane Reader (`DualTraceReader.tsx`: side-by-side trace comparison OR side-by-side Memo writing with local left-pane `[[quote]]` jump), per-item Snapshot Diff & cherry-pick modal (`SnapshotDiffModal.tsx`), multi-view Analysis Sheet (`AnalysisSheet.tsx`: Codings / Triage / Single-Code Focus with Side-Peek + Split-Screen toggle), Graded Trash drawer + snapshot restore report modal (`TrashDrawer.tsx`), CodeTree `own (branch_total)` + 18-color palette & custom color picker + right-click context menu + child color sync with Undo + drag-to-reparent / `Alt`-drag-to-merge / drag-to-highlight coding + Code Health (`LeftCodeTree.tsx`), TipTap v3 WYSIWYG + Raw Markdown Memo workspace available full-screen, in RightRail (`Memo` tab), and in Dual-Pane (`MemoWorkspace.tsx`), Single-Code Key Cases & Judge slice export (`CodeDetailPanel.tsx`), Right-Rail Local Agent tab (`AgentSidebarTab.tsx`), one-click offline HTML export, `Ctrl+K` cross-project search, and global narrow Alt Theory-style scrollbars (`scrollbar-width: thin`), adhering to [DESIGN.md](../../DESIGN.md).
