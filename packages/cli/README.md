# Alt Review CLI and local API

Build the workspace with `pnpm build`. Run `node packages/cli/dist/main.js --help` from the repository, use the `alt-review` bin from `@alt-review/cli`, or use the zero-Node `alt-review` CLI wrapper installed by the packaged desktop app (via `ELECTRON_RUN_AS_NODE=1`).

Alt Review stores projects under `~/.alt-review/data` by default. You can persist another data directory in `~/.alt-review/config.json` via `alt-review config set data-dir <path>` (override with `ALT_REVIEW_DATA_DIR` or `--data-dir`). Use `alt-review status` or `alt-review projects` to inspect the active data directory and projects. Each workspace has its own SQLite index in local app data/cache; set `ALT_REVIEW_INDEX_PATH` or pass `--index-path` to choose a specific local index file.

`alt-review --help` lists the commands. Commands emit compact JSON, or indented JSON with `--pretty`. Diagnostics go to stderr. A command failure exits nonzero. Source commands can find a project by Source ID. Other project-scoped commands infer the project when the workspace contains one.

To import ZCode, run `alt-review import "<store-path>::<session-id>" --adapter zcode`. The store path can be `~/.zcode/cli/db/db.sqlite`, a copy of that SQLite database, the `~/.zcode` or `~/.zcode/v2` directory, or `~/.zcode/v2/tasks-index.sqlite` alongside the original store. Expand `~` to your home directory when quoting the argument. Auto detection also recognizes the ZCode store. A path without a session ID imports its only nonempty session, or lists recent IDs if several sessions are available. ZCode sessions migrated into this store use the same command.

Pass `--archive-raw` (and optionally `--raw-library <dir>`, or configure `fields.archive_raw` / `fields.raw_library_dir` on the project or `ALT_REVIEW_RAW_LIBRARY_DIR`) to keep a deduplicated SHA-256 raw copy under `<data-dir>/raw-library/<harness>/` with a portable relative `raw_ref` for cross-machine Windows/macOS use. Multi-session SQLite databases (such as ZCode's `db.sqlite`) are skipped automatically instead of duplicating the whole database.

`alt-review search <query>` returns matching block IDs, turn numbers and snippets. Use `--project`, `--role` and `--limit` to narrow the results.

`alt-review source check-updates --project <slug>` checks the original files of active Sources and returns `{sources}`. Each row reports `unchanged`, `updated`, or `inaccessible`. Updated rows include the current turn count and a content-based `change` hint. Use the returned `import_target` with `alt-review import --target-source <id>` to apply the existing append or fork policies. An archived copy does not stand in for an inaccessible original.

For `show`, `--turns` accepts `3` or `3..6` and returns `shown_turns`, `total_turns`, and annotations that intersect the window or describe the whole Source. The Source metadata includes any import gap. Use `--before` and `--after` for adjacent context and `--include-tools`, `--include-thinking`, or `--include-meta` for the corresponding data. `block_index` is 1-based across the entire Source. Targets accept `source`, `turns:3..6`, `blocks:4..6`, and `span:<block-id>:<quote>`. For repeated text, pass `span:{"block_id":"…","exact":"…","prefix":"…","suffix":"…","occurrence":0}` as one argument.

`alt-review annotate` creates a new independent Quotation by default (allowing multiple comments on the same paragraph or span) and reports `action: "created"` plus `coexisting_on_target` when other annotations already exist on that target. Pass `--quotation <id>` to update an existing Quotation (`action: "updated"`; omitting `--codes` preserves its current Code IDs). For multiple annotations, prefer `alt-review annotate-batch --project <slug> [--source <id>] (--stdin | --file <json>)`. To propose a new Code, use `alt-review stage add --code-name <name>`. A `--kind criteria_proposal` may be submitted at Source level with no target.

For QDA version checkpoints, use `alt-review snapshot list | save <name> | restore <id> | diff <from-id> [to-id|current] | import <id> [--sources ...] [--codes ...] [--on-conflict stage|skip|overwrite]`. Snapshots hold the annotation layer, including Quotation targets, Memos and Exemplars. Restores and imports save a safety backup first. Snapshot import stages conflicting Codings by default. Restore reports references to Sources still in the trash and Sources that have been permanently deleted. Pass `--also-restore-trashed-sources id1,id2` to bring selected Sources back in the same operation. Restoring a snapshot preserves its annotations for deleted Sources and leaves Source blocks alone.

## Document sources

Import Markdown, UTF-8 or BOM-marked UTF-16 text, DOCX and PDF through the same `alt-review import <path>` command or project import routes. Save legacy DOC files as DOCX first. DOCX uses semantic document structure (headings, paragraphs, nested lists, Markdown tables). Block `fields` mark the structure and its ordinal within the imported representation.

DOCX and PDF always keep the original in the raw library. `raw_ref.sha256` and `raw_document_version` identify its exact bytes. An edited binary file is a new version even when its extracted text is unchanged. Use `alt-review import <path> --target-source <id> --update-policy fork_migrate` to carry annotations forward. For a browser upload there is no live original path to poll. Upload the new revision with the same target Source ID and policy. `--on-duplicate skip` skips an identical representation and any mark import, while `--on-duplicate as_new` creates a new Source like `--as-new`. The default `reuse` preserves the existing import behavior.

- `alt-review source original <id>` reports the archived path. Pass `--out <file>` to copy it to a new file. `GET /api/projects/:slug/sources/:id/original` streams SHA-verified archived bytes. GET and HEAD accept one byte range (206 or 416). Verification is cached by file identity, size and modification/change times.
- `alt-review source pdf-layout <id>` and `GET /api/projects/:slug/sources/:id/pdf-layout` return the same versioned layout. The layout records page count, original SHA-256, each page's dimensions and rotation, and text runs with end-exclusive UTF-16 offsets into that page's block. Coordinates are unrotated, CropBox-relative PDF points with the origin at bottom left. Apply the page rotation for display. A page without extractable text has a placeholder block, an empty run list and `has_text_layer: false`. The Source lists those pages in `fields.scanned_pages`.
- Source detail and annotations include additive Quotation `evidence` with completeness, located portions and missing excerpts. Existing `anchor` and `segment_anchors` remain available. Offline HTML uses the same completeness state. The browser-safe `@alt-review/core/outline` entry point exports `buildOutlineMarks` for light refresh and `buildTurnOutline` for full projection.

### PDF and selection contracts

New PDF Sources use `band-v2`. Ordinary reimport of the same archived SHA keeps the original Source, including legacy reading order. To upgrade a legacy Source explicitly, use `alt-review source fork-upgrade-pdf <id>` or `POST /api/projects/:slug/sources/:id/fork-upgrade-pdf`. This runs Fork & Migrate from the archived PDF, saves a rollback snapshot and trashes the previous Source. A Source already on band-v2 returns unchanged.

Layout reads rebuild v1 sidecars without changing blocks. Check `layout_version`, `canonical_version`, `pdfjs_version`, `extractor_version` and `options_sha256`. An exact page binds `block_content_sha256` to the stored page. Its runs map canonical `[start_offset,end_offset)` to `[item_start,item_end)` in the PDF.js TextItem at `item_index` (count empty items, omit markers). Use the same getTextContent options (includeMarkedContent only for band-v2, disableNormalization false) and check actual text before painting. Generated spaces/newlines are in `synthetic`. A degraded page supports region coordinates but no exact text geometry. For original PDF coordinates, divide rect points by `user_unit` and add the lower-left `view_box` origin before applying PageViewport.

The browser-safe `@alt-review/core/evidence` exports `projectedRanges`, `displayRanges`, `selectionTarget`, anchor helpers and `resolveQuotationEvidence`. Pass ordered, disjoint UTF-16 ranges plus explicitly bridgeable soft seams. Evidence `completeness` (complete, partial, unmatched) stays independent of projection visibility. A `multi_span` can contain disjoint spans on the same page. Use `quotation split <project> <qid> --before-segment <index>` (zero-based first right segment). Historical missing excerpts stay on the left ID.

HTTP targets and CLI JSON `--target` accept `{kind:"pdf_region",block_id:"page-2",page_number:2,rect_pt:{x,y,width,height},raw_sha256,excerpt?}`. Split is unsupported. A changed SHA requires manual confirmation against the new original. Blind reads expose only page number, rectangle and match status. QDPX exports matched regions as REFI `<PDFSelection>` (using inherited MediaBox origin offset and outward integer bounds, ordered before `<Representation>`) and falls back to `unexported` while keeping linked notes when unanchored or the original PDF is unavailable.

## REFI-QDA exchange

- `alt-review export-qdc <project> --out <file.qdc>` writes active Codes. Both exporters reject duplicate REFI GUIDs across the entire Codebook, including merged Codes.
- `alt-review import-qdc <project> <file.qdc> [--dry-run] [--overwrite-fields definition,color]` and `POST /api/projects/:slug/import-qdc` with `{ "xml": "…", "dry_run": true, "overwrite_fields": ["definition","color"] }` merge by REFI GUID. Preview leaves files untouched. Submit the same XML with `dry_run` omitted or false to apply. By default the importer adds new Codes and fills empty fields, preserving populated values and archived Codes. The optional field list authorizes replacement across the import for `name`, `parent_id`, `is_codable`, `definition` or `color`. Results include counts `added`, `updated`, `skipped`, `omitted_sets_count` and differences `conflicts: [{guid,code_id,field,local,incoming}]`, including explicitly accepted differences. QDC Sets are omitted. `POST /api/projects/:slug/export-qdc` downloads XML.
- Categories with `is_codable: false` support children, editing, Code Memos and subtree statistics. To allow direct Coding use `code rename <id> --is-codable true` or `PATCH /api/projects/:slug/codes/:id` with `{"is_codable":true}`. Snapshot imports reuse local Code identities by GUID, remap references and keep existing Memos and Key Cases.
- `alt-review export-qdpx <project> --out <file.qdpx> [--sources id1,id2] [--codes c1,c2] [--line-endings lf|crlf]` streams a ZIP and prints the report. Active Sources are included by default. A Code filter includes descendants and retains ancestors for hierarchy. Unknown or trashed Sources return `NOT_FOUND` (HTTP 404). The REFI single-file limit is 2,147,483,647 bytes.
- `POST /api/projects/:slug/export-qdpx` accepts optional `{ "source_ids": ["src_…"], "code_ids": ["code_…"], "line_endings": "lf", "response": "report" }`. Aliases `sources` and `codes` also work. Preview returns the report directly as JSON, checking originals without compressing a ZIP. Repeat the filters with `response: "file"` (default) to download an `application/zip` stream. Each request reads the current project. Legacy `response: "json"` returns `{report, content_base64}`.
- Compare research counts `quotation_count`, `coding_count`, `memo_count` (including Segment Memos) to XML counts `selection_count`, `exported_coding_count` (one per Code per selection or whole Source), `note_count`. Quotation lists are `complete`, `split_multi_span` (with selection count), `partial`, `unexported`. The last two also appear in `unexported_or_partial`. Their Memos link to the project and appear in `memo_relinked`. Local-only counts cover Staging and Calibration records for included Sources, scoped Exemplars and project-wide merged Codes (`staging_count`, `calibration_count`, `exemplar_count`, `merged_code_count`).
- `originals` lists `{source_id,status}` with `ok`, `missing` or `version_mismatch`. Missing or SHA-256 mismatched PDF/DOCX originals yield text-only Sources and `source_warnings` with `original_unavailable` or `original_version_mismatch`. PDF text selections live under `PDFSource/Representation`. Adjacent pages join only when the selection covers both sides of the boundary without skipping pages or text. Split selections share Note references and Codes. Offsets count zero-based, end-exclusive Unicode code points in the emitted UTF-8 text, including both CRLF characters. Continuous TXT slices are concatenated directly.

For development verification, set `ALT_REVIEW_REFI_XSD_DIR` to the directory containing the pinned REFI 1.0 `Codebook.xsd` and `Project.xsd`, and `ALT_REVIEW_QUALCODER_REFI` to a trusted local QualCoder `refi.py`. With Python and lxml available, `pnpm test` validates the generated files and executes the two importer methods against temporary fixture data and an in-memory database.

## Source lifecycle and analysis commands

| Command | Behavior |
|---|---|
| `source state <id> --status unreviewed\|in_progress\|reviewed\|deferred` | Set the Source review state. Use the same states with `list --status`. |
| `trash list\|add <id>\|restore <id>\|preview <id>\|purge <id> --confirm` | Preview affected Codings, Exemplars and the count of link occurrences per Memo before permanent purge. Purge removes the Source directory, its Quotations, Codings, Exemplars, Staging and mark import records. Calibration and grade events are retained as history. The main list, search and exports omit trashed Sources. Use `list --include-trashed` to include them. |
| `quotation trim <qid> --target <target>` | Set new boundaries with the same target syntax as `annotate`. The Quotation ID and all references survive. |
| `quotation split <project> <qid> --offset <n>` or `quotation split <project> <qid> --before-block <block-id>` | Split a text span at a UTF-16 offset within its exact text, or split a block range before the named block. The left half keeps the original Quotation ID and its Memo and Key Case links. Select `--coding-policy duplicate\|keep_left\|keep_right`. The default copies the Coding to the right half with a new Coding ID. |
| `export-html <project> --out <file.html> [--sources id1,id2] [--codes c1,c2]` | Write a self-contained HTML file with Source and Code filters, collapsible blocks, Memo evidence links and Key Cases. Use `--no-memos`, `--no-exemplars` or `--title <text>` to adjust the export. |
| `code stats` | Count distinct Quotations directly assigned to each Code and across each subtree. Return unused leaves, Codes without definitions, and similar names. |
| `code merge-preview <from> <to>`, `code merge <from> <to>`, `code undo <op-id>` | Preview distinct and overlapping Quotations and affected records. Merge returns an `op_id`. Undo restores the original assignments and rejects a conflicting later edit to an affected record. If both Codes have an Exemplar for the same quotation, the destination Exemplar wins during the merge and Undo recovers the original pair. |
| `memo list [--scope code\|free] [--code <id>]`, `memo show <id>`, `memo delete <id>` | Read and delete Markdown Memos. |
| `memo add <title> [--scope code\|free] [--code <id>]`, `memo edit <id> [--title <title>] [--scope ...] [--code <id>] [--expected-updated-at <timestamp>]` | Supply the Markdown via `--markdown <text>` or `--markdown-file <path>`. Pass the last received `updated_at` when saving a draft. A conflict returns the current on-disk Memo in `current`. |
| `memo search <query> [--limit <n>]`, `memo links <id>` | Search Memo titles and Markdown in the local index. Resolve each distinct `[[quote:<qid>]]` link as `active`, `trashed` or `purged`. Purge leaves the Markdown link text intact. |
| `exemplar list [--code <id>] [--include-trashed]`, `exemplar set <code-id> <qid> --role typical\|atypical\|close_but_no [--rationale <text>]`, `exemplar delete <id>` | Manage one Key Case per Code–Quotation pair. |
| `stage add --kind exemplar_proposal --source <id> --quotation <qid> --code <id> --role <role> --rationale <text>`, `stage decide <id> approve\|reassign\|dismiss [--code <id>]`, `stage retract <id>` | Propose and approve Key Cases through Staging. A proposal may also use `--target` in place of `--quotation`. Approval records an Exemplar and a Calibration event. |
| `code judge-slice <code-id>` | Export examples grouped by role, with the Code definition, Source context and warnings. A fourfold role skew can emit `IMBALANCED_ROLES`. An absent close counterexample emits `MISSING_CLOSE_BUT_NO`. |

For `import`, the policy options are `--trashed-policy restore|import_new` and `--update-policy auto|append_in_progress|fork_new|fork_migrate|skip`. Use `--target-source <id>` or REST `target_source_id` when refreshing a specific Source, including a saved fork. `fork_migrate` creates an immutable-snapshot new Source, migrates Quotations/Codings/Exemplars/Memo links/mark tombstones, and soft-trashes the old Source after an automatic `migration_rollback` safety snapshot. Import conflicts surface as JSON with a machine-readable `code` and exit status 1, or HTTP 409.

- **`TRASHED_DUPLICATE`** includes `existing_source_id`, `trashed_at` and `coding_count` when the only match is in the trash. Choose `restore` to reuse the existing Source and its mark history, or `import_new` to create a fresh Source. Add `--import-marks` to bring in external marks.
- **`AMBIGUOUS_IMPORT_TARGET`** returns `candidates` with Source IDs, import dates, review states, and block counts when several Sources match. Choose one with `--target-source` or `target_source_id`; the normal trash and review policies still apply to the chosen Source.
- **`REVIEWED_APPEND_CONFIRM`** includes `existing_source_id`, `before_block_id` and `added_blocks`. Choose `append_in_progress` to append and reopen review, `fork_new` to create a separate Source, or `skip` to keep the current Source and annotations. Eligible non-reviewed Sources append automatically. `append_markers[].before_block_id` identifies the first new block.
- **`HISTORY_DIVERGED`** includes `existing_source_id` and `first_divergence` (1-based `block_index`, `existing_block_id` and `incoming_block_id`). A fork has its own dedupe key and records `lineage.parent_session_id`. `skip` returns `action: "skipped"` and avoids mark import.

## Workbench API

`alt-review serve` listens at `http://127.0.0.1:4318` by default and serves `packages/web/dist` at the same origin. `--port` selects another port. JSON response and mutation shapes use the types in [core DTOs](../core/src/dto.ts) and [domain types](../core/src/types.ts). Send JSON mutation bodies with `Content-Type: application/json`. Errors have an `{ "error": "…" }` body.

Project routes below are relative to `/api/projects/<project-slug>`. The global routes are `GET /api/health` (`{ok, data_root, pid, instance_token}`), `GET /api/projects`, `POST /api/projects` with `{name, slug?, description?}`, `GET /api/search?q=…&project=…&role=…&limit=…` (filters optional), `POST /api/reindex`, `POST /api/system/pick-folder` (OS native folder picker → `{path, cancelled}`), and `POST /api/system/pick-files` (OS native multi-file picker → `{paths, cancelled}`).

| Method and path | Request or response |
|---|---|
| `GET /summary` | `ProjectSummaryDto` |
| `PATCH /` | `{name?, description?, fields?}` → `ProjectConfig` (e.g. `fields.working_doc`, `fields.archive_raw`, `fields.raw_library_dir`) |
| `GET /working-doc` | Read-only text/Markdown preview for the file configured in `project.fields.working_doc` |
| `GET /sources?include_trashed=true` | `SourceListItemDto[]`; omit the parameter for active Sources |
| `POST /import` | `{path, adapter?, as_new?, target_source_id?, import_marks?, archive_raw?, raw_library_dir?, trashed_policy?, update_policy?}` → import result (automatically strips wrapping quotes on `path`) |
| `GET /import/discover?limit=…` | Auto-discovers local Alt Theory (`~/.alt-theory/data/sessions`, `~/.alt-theory/sessions`, app-data roots), Codex (active `sessions/` + `archived_sessions/`, lazily grouped by thread lineage with `segment_count` / `segment_paths`), Antigravity (`agy`), and ZCode conversations (`{harnesses, sessions}` with `already_imported`) |
| `GET /import/search?q=…&harness=…&cwd=…&limit=…` | Case-insensitive substring search across decoded local sessions, returning `{sessions}` with one `match` (block ID, turn, snippet, plus `block_kind`/`block_role` in adapter search) per hit. The URL's project determines which already-imported Sources to exclude, including trashed Sources. Optional `cwd` restricts results to a workspace directory and its subdirectories. The default limit is 25, capped at 200 (adapter API supports `blockKinds`/`roles` filters up to 1000). Aborting the HTTP request stops the search worker. |
| `GET /import/preview?target=…` | Decodes up to 16 turns of a discovered/local target for right-pane preview (`ImportPreviewDto`) |
| `POST /import/scan-folder` | `{path}` → scans a local folder (single Alt Theory session or folder of notes/sessions) and returns `{folder, sessions}` |
| `POST /import/upload` | `{files: [{relative_path, content_base64}], target_source_id?, import_marks?, archive_raw?, trashed_policy?, update_policy?}` → browser upload. Structured conflicts appear in each affected `errors` entry. |
| `GET /sources/<id>` | `WorkbenchSourceDetailDto`; long tool results include a preview and full UTF-8 byte `content_length` |
| `GET /sources/check-updates` | Read-only check of active Sources, same `{sources}` payload as `source check-updates` |
| `GET /sources/<id>/annotations` | `SourceAnnotationsDto` for annotation and review refreshes |
| `GET /sources/<id>/blocks/<block-id>` | Full normalized block text; URL-encode the block ID |
| `GET /sources/<id>/outline` | `{meta, turn_outline, outlier_flags}` |
| `PATCH /sources/<id>` | `UpdateSourceStateRequest` → `SourceMeta` |
| `POST /sources/<id>/trash`, `POST /sources/<id>/restore` | `SourceMeta` |
| `POST /sources/<id>/fork-resegment` | Snapshot-safe `Fork & Migrate` re-segmentation for Markdown documents using current structural chunk rules (`SaveImportedSourceResult` with `migration` report) |
| `POST /sources/<id>/fork-upgrade-pdf` | Snapshot-safe `Fork & Migrate` upgrading a legacy PDF Source from its archived original to `band-v2` reading order |
| `GET /sources/<id>/purge-preview`, `POST /sources/<id>/purge` | `PurgeSourcePreview`. The POST accepts `{confirm: true}` and requires a trashed Source. |
| `GET /poll?source_id=…` | `PollCursorDto` (`etag`, `blocks_etag`, `watched_files`) and `ETag` |
| `GET /codes` | `CodebookFile` |
| `POST /codes` | `{name, parent_id?, color?, definition?, templates?, eval_method?}` → `CodeNode` |
| `PATCH /codes/<id>` | `{name?, color?, definition?, templates?, eval_method?, needs_review?}` → `CodeNode` |
| `POST /codes/<id>/move` | `{parent_id}` (`null` for root) → `CodeNode` |
| `GET /codes/stats` | `CodebookStatsDto` |
| `POST /codes/merge/preview` | `MergeCodeRequest` → `MergeCodePreview` |
| `POST /codes/merge` | `MergeCodeRequest` → `{migrated_codings, op_id}` |
| `POST /codes/undo` | `{op_id}` → `{op_id, undone: true}` |
| `GET /codes/<id>/judge-slice` | `CodeJudgeSliceDto` |
| `POST /codes/split` | `SplitCodeRequest` → `CodeNode[]` |
| `POST /codings` | `UpsertCodingRequest` → `{coding, quotation}` |
| `GET /annotations?include_trashed=true&locations=true` | Project-wide `{quotations, codings, exemplars}` (active sources by default; `locations=true` includes resolved quotation location metadata) |
| `DELETE /codings/<id>` | Returns removed `Coding` for Undo |
| `POST /codings/restore` | `RestoreCodingRequest` → `Coding` |
| `PATCH /quotations/<qid>/target` | `{target, expected?}` → `Quotation`. Undo sends `{restore, expected}`. Both states use `targetState(quotation)` from `@alt-review/core/evidence`. Stale edits return 409. |
| `POST /quotations/<qid>/split` | `{split_offset, coding_policy?}` or `{split_before_block_id, coding_policy?}` or `{split_before_segment_index, coding_policy?}` → `{left, right, codings, undo_record}`. Both halves include their anchors. The undo record contains the original Quotation and Coding plus the new Quotation ID. |
| `GET /export-html?sources=…&codes=…&include_memos=false&include_exemplars=false&title=…` | `text/html; charset=utf-8`. All parameters are optional. |
| `POST /export-qdc`, `POST /import-qdc` | Export REFI-QDA `.qdc` XML or preview/apply GUID-matched `.qdc` Codebook import (`{xml, dry_run?, overwrite_fields?}`) |
| `POST /export-qdpx` | Export REFI-QDA `.qdpx` ZIP (`response: "file" \| "report" \| "json"`, optional `source_ids`/`code_ids`/`line_endings`) |
| `GET /reading-rounds`, `POST /reading-rounds` | List or append named reading rounds (`reading-rounds.jsonl`) |
| `GET /memos?scope=…&code_id=…`, `GET /memos/<id>` | `AnalyticalMemo[]` or `AnalyticalMemo` |
| `GET /memos?q=…&limit=…` | `MemoSearchHitDto[]` |
| `POST /memos`, `PATCH /memos/<id>`, `DELETE /memos/<id>` | `CreateMemoRequest`, `UpdateMemoRequest`, or deletion. A stale `expected_updated_at` returns HTTP 409 with `current`. |
| `POST /memos/resolve-links` | `{markdown}` → `MemoLinkDto[]` |
| `GET /exemplars?code_id=…&include_trashed=true` | `CodeExemplar[]`; both filters optional |
| `POST /exemplars`, `DELETE /exemplars/<id>` | `UpsertExemplarRequest` → `CodeExemplar`, or delete an Exemplar |
| `GET /staging?source_id=…&status=…` | `ResolvedStagingItem[]` (filters optional) |
| `POST /staging` | `{kind: "exemplar_proposal", source_id, target, code_id, role, rationale, agent?, fields?, force?}` → `StagingItem` |
| `POST /staging/<id>/decide` | `DecideStagingRequest` → `DecideStagingResponse`, including `previous_coding` for Undo |
| `POST /staging/<id>/retract` | Appends an Undo `CalibrationEvent` |
| `GET /calibration` | `CalibrationStatsDto` |
| `GET /drift-context/<code-id>` | `DriftContextDto` |
| `GET /criteria` | `CriteriaFile` |
| `POST /criteria` | `{title, description?, eval_method?, linked_code_id?}` → `Criterion` |
| `PATCH /criteria/<id>` | Update selected Criterion fields (`linked_code_id: null` clears the link) |
| `DELETE /criteria/<id>` | Remove a Criterion from the active list; grade events remain in history |
| `POST /criteria/<id>/grade` | `{source_id, grade, note?}` (`grade: null` clears) → `CriterionGradeEvent` |
| `GET /snapshots` | `SnapshotMeta[]` |
| `POST /snapshots` | `{name, note?}` → `SnapshotMeta` |
| `POST /snapshots/<id>/restore` | Optional `{also_restore_trashed_sources: string[]}` → `RestoreSnapshotResult` |
| `GET /snapshots/<id>/diff?to=…` | Semantic diff against `current` (default) or another snapshot → `SnapshotDiffDto` |
| `POST /snapshots/<id>/import` | `{source_ids?, code_ids?, conflict_policy?}` → `ImportSnapshotResult` |

Poll `/poll?source_id=<id>` every two seconds with `If-None-Match` set to the previous `ETag`. A `304` leaves the current view in place. On a new `ETag`, compare `blocks_etag`: if unchanged, light-refresh `/sources/<id>/annotations` and the summary; if `blocks_etag` changed (the Source grew), fetch `/sources/<id>`. For a preview marked `content_truncated`, fetch the block route before anchoring quotations in the full tool result.

Discovery caches session summaries in the local SQLite index. File metadata invalidates stale summaries, including changes to Alt Theory sidecars and ZCode's WAL. Full-text search reads the session content on demand and stops at the requested number of session hits.

HTML export excludes trashed Sources. A Code filter includes its descendants and keeps the full transcript of each matching Source for context. Source-scoped exports keep Memos linked to included Quotations. In Code-scoped exports, the Memo panel includes selected Code Memos and free Memos linked to selected evidence. Links outside the export are shown as unavailable.

For a Staging suggestion with a Code ID, `approve` can use that Code. For a suggestion with only a Code name, the reviewer chooses an existing Code or explicitly creates one with `POST /codes`. Send its ID as `confirmed_code_id` to the decision endpoint. Successful Coding decisions append the confirmed Code while preserving prior Codes and the memo. For Undo, restore the returned `previous_coding`, or delete `applied_coding` if the decision created it, then retract the Staging decision.

## Local Agent API

The provider response includes named projects with a main folder and any extra folders, plus the Alt Review project's saved workspace for that provider. Alt Theory creates an independent conversation when no workspace is selected. Codex uses the app-server's ordinary working directory defaults. The bridge reads Codex projects through the app-server when available, with a read-only fallback for older Desktop workspace records. Model labels use supplier/model IDs.

Use `alt-review quotation show <qid> [--project <slug>] [--blind] [--context <N>]` to read the excerpt and its location. The default includes Coding and the segment Memo. Blind mode returns source evidence and optional preceding/following turns. Set `blind: true` on an evidence reference with a `quotation_id` to send the Agent a pointer with the blind CLI invocation.

The Alt Review server connects to Alt Theory and Codex on the same machine. Agent
conversation history stays with the provider. Alt Review persists thread pointers,
titles, recent activity, visibility and evidence references in a per-workspace
SQLite database beside its local index. If the configured index is on OneDrive,
the Agent database uses the default local cache directory instead. Coding
proposals still go through the existing Alt Review CLI and Staging workflow.

| Route | Behavior |
|---|---|
| `GET /api/agent/providers` | Returns `{ providers }`. Entries have `provider`, `status`, and `capabilities` when ready. Pass `?project_slug=<slug>` for workspace Skills. Status is `ready`, `not_running`, `auth_error`, or `unreachable`. |
| `GET /api/projects/:slug/agent/threads` | Returns `{ threads, last_provider }`, most recent first. `?discover=1` also finds native Alt Theory sessions linked to this project. |
| `PATCH /api/projects/:slug/agent/workspace` | Save the provider's default for future threads. Takes `{provider, workspace: {project_id} / {cwd} / null}`. |
| `POST /api/projects/:slug/agent/threads` | Takes `provider` (`alt-theory` or `codex`) and optional `title`, `project_id` or `cwd` to override the saved binding, `evidence_refs`, and configuration. For Alt Theory, `settings` also accepts its native draft fields. Returns `{ thread }` (201). |
| `GET /api/projects/:slug/agent/threads/:threadId` | Reopens the native conversation, returning `{ thread, state }`. Provider state contains its available history and pending approvals. |
| `POST /api/projects/:slug/agent/threads/:threadId/messages` | Takes `text` and optional `skill`, `model`, `reasoning_effort`, `approval_mode`, `visibility`, `evidence_refs`, `interaction_mode`, and `expected_turn_id`. Returns `{ run }` (202) or streams with `Accept: text/event-stream`. |
| `GET /api/projects/:slug/agent/threads/:threadId/events` | Follow live events independently of the message request. Reconnect after reading current state. |
| `POST /api/projects/:slug/agent/threads/:threadId/stop` | Stops the supplied `run_id` or the active run. |
| `POST /api/projects/:slug/agent/threads/:threadId/respond` | Reply to a pending request with `{ request_id, response }` and receive 204. Use the provider's reply object. For Alt Theory's stopped `needs_human_input` run, send `{ run_id, text }` to start an interactive turn in the same session (202). |
| `PATCH /api/projects/:slug/agent/threads/:threadId/config` | Set `model`, `reasoning_effort`, `approval_mode`, or `visibility` and receive `{ thread, state }`. Codex model, effort and approval choices apply on the next turn. |

Use the gateway's `thread_id` in Alt Review URLs. Each thread also returns the
provider's `native_id` and `project_slug`. An evidence reference has `source_id`
and optionally `turn_idx` and `quotation_id`. Its Source must belong to the
project. Alt Review puts these references into the prompt so the Agent can look
them up. On a send, explicit `evidence_refs` replace the initial references for
that message, including `[]` to clear them. `cwd` defaults to the project directory.

Use the provider discovery response to pick model, effort and permission
values. For Alt Theory, pass `model` as `{ provider, id }` or `"provider/id"`.
Alt Theory supports `visibility: "visible" | "background"` both in Alt Review
and in its own list. Codex accepts a model ID and keeps visibility in the
Alt Review list. Codex routes its native approval policy `untrusted`, `on-request`, or `never` to app-server.
Codex writes resumable history after the first message. A newly created Codex
thread can be used immediately while its app-server is running.

SSE frames use the event name and a JSON envelope
`{ thread_id, provider, data }`. The POST stream emits `accepted` first, then
relays events until the started or steered run ends. For a queued receipt,
follow progress via the GET stream. Alt Theory sends `session`
snapshots, `approval_required` and `needs_human_input`, among its other native
events. Use its `approvalId` for a live reply with `accept`, `choice`, or
`text`. `needs_human_input` can arrive before `run_interrupted`. Wait for the
run to settle before submitting the answer. Codex forwards native methods
such as `item/agentMessage/delta` and `turn/completed`. Its `approval_required`
frame contains the native `method`, `request_id` and `params`; return the same
`request_id` with the method's result object. Disconnecting closes that
subscription. Use `/stop` to interrupt the Agent.

Alt Theory publishes its current port and Bearer token in
`~/.alt-theory/data/instance.json` (or under `ALT_THEORY_DATA_DIR`). Use
`ALT_REVIEW_ALT_THEORY_INSTANCE` to point at a different file. Alt Review keeps
the token at the backend. Codex uses `codex app-server` and the user's existing
Codex configuration. `ALT_REVIEW_CODEX_COMMAND` may specify another executable.
