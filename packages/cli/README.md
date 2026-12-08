# Tracecraft CLI and local API

Build the workspace with `pnpm build`. Run `node packages/cli/dist/main.js --help` from the repository, or use the `tracecraft` bin from `@tracecraft/cli`.

Tracecraft looks for `<private-workspace>/<research-workspace>` under `OneDriveConsumer`, `OneDrive`, `OneDriveCommercial`, and `~/Library/CloudStorage/OneDrive-Personal`, in that order. It uses `tracecraft-data-collection` in the first matching checkout. The portable fallback is `~/tracecraft-data-collection`. Set `TRACECRAFT_DATA_DIR` or pass `--data-dir` to use another workspace. Each workspace has its own SQLite index in local app data/cache. Set `TRACECRAFT_INDEX_PATH` or pass `--index-path` to choose a specific local index file.

`tracecraft --help` lists the commands. Commands emit compact JSON, or indented JSON with `--pretty`. Diagnostics go to stderr. A command failure exits nonzero. Source commands can find a project by Source ID. Other project-scoped commands infer the project when the workspace contains one.

To import ZCode, run `tracecraft import "<store-path>::<session-id>" --adapter zcode`. The store path can be `~/.zcode/cli/db/db.sqlite`, a copy of that SQLite database, the `~/.zcode` or `~/.zcode/v2` directory, or `~/.zcode/v2/tasks-index.sqlite` alongside the original store. Expand `~` to your home directory when quoting the argument. Auto detection also recognizes the ZCode store. A path without a session ID imports its only nonempty session, or lists recent IDs if several sessions are available. ZCode sessions migrated into this store use the same command.

Pass `--archive-raw` (and optionally `--raw-library <dir>`, or configure `fields.archive_raw` / `fields.raw_library_dir` on the project or `TRACECRAFT_RAW_LIBRARY_DIR`) to keep a deduplicated SHA-256 raw copy under `<data-dir>/raw-library/<harness>/` with a portable relative `raw_ref` for cross-machine Windows/macOS use. Multi-session SQLite databases (such as ZCode's `db.sqlite`) are skipped automatically instead of duplicating the whole database.

`tracecraft search <query>` returns matching block IDs, turn numbers and snippets. Use `--project`, `--role` and `--limit` to narrow the results.

For `show`, `--turns` accepts `3` or `3..6` and returns `shown_turns`, `total_turns`, and annotations that intersect the window or describe the whole Source. The Source metadata includes any import gap. Use `--before` and `--after` for adjacent context and `--include-tools`, `--include-thinking`, or `--include-meta` for the corresponding data. `block_index` is 1-based across the entire Source. Targets accept `source`, `turns:3..6`, `blocks:4..6`, and `span:<block-id>:<quote>`. For repeated text, pass `span:{"block_id":"…","exact":"…","prefix":"…","suffix":"…","occurrence":0}` as one argument.

`tracecraft annotate --quotation <id>` updates an existing Quotation's Coding. Omitting `--codes` in that mode keeps its current Code IDs. To propose a new Code, use `tracecraft stage add --code-name <name>`. A `--kind criteria_proposal` may be submitted at Source level with no target.

For QDA version checkpoints and partial reuse across versions without duplicating `sources/`, use `tracecraft snapshot list | save <name> | restore <id> | diff <from-id> [to-id|current] | import <id> [--sources ...] [--codes ...] [--on-conflict stage|skip|overwrite]`. Restores and imports automatically save a safety backup snapshot first; conflicting edits on the same Quotation default to staging a `merge_conflict` item for human review.

## Workbench API

`tracecraft serve` listens at `http://127.0.0.1:4318` by default and serves `packages/web/dist` at the same origin. `--port` selects another port. JSON response and mutation shapes use the types in [core DTOs](../core/src/dto.ts) and [domain types](../core/src/types.ts). Send JSON mutation bodies with `Content-Type: application/json`. Errors have an `{ "error": "…" }` body.

Project routes below are relative to `/api/projects/<project-slug>`. The global routes are `GET /api/projects`, `POST /api/projects` with `{name, slug?, description?}`, `GET /api/search?q=…&project=…&role=…&limit=…` (filters optional), `POST /api/reindex`, `POST /api/system/pick-folder` (OS native folder picker → `{path, cancelled}`), and `POST /api/system/pick-files` (OS native multi-file picker → `{paths, cancelled}`).

| Method and path | Request or response |
|---|---|
| `GET /summary` | `ProjectSummaryDto` |
| `PATCH /` | `{name?, description?, fields?}` → `ProjectConfig` (e.g. `fields.working_doc`, `fields.archive_raw`, `fields.raw_library_dir`) |
| `GET /working-doc` | Read-only text/Markdown preview for the file configured in `project.fields.working_doc` |
| `GET /sources` | `SourceListItemDto[]` |
| `POST /import` | `{path, adapter?, as_new?, import_marks?, archive_raw?, raw_library_dir?}` → import result (automatically strips wrapping quotes on `path`) |
| `GET /import/discover?limit=…` | Auto-discovers local Alt Theory, Codex, Antigravity (`agy`), and ZCode conversations (`{harnesses, sessions}` with `already_imported`) |
| `GET /import/preview?target=…` | Decodes up to 16 turns of a discovered/local target for right-pane preview (`ImportPreviewDto`) |
| `POST /import/scan-folder` | `{path}` → scans a local folder (single Alt Theory session or folder of notes/sessions) and returns `{folder, sessions}` |
| `POST /import/upload` | `{files: [{relative_path, content_base64}], import_marks?, archive_raw?}` → direct browser drag-and-drop / file-picker upload import |
| `GET /sources/<id>` | `WorkbenchSourceDetailDto`; long tool results include a preview and full UTF-8 byte `content_length` |
| `GET /sources/<id>/annotations` | `SourceAnnotationsDto` for annotation and review refreshes |
| `GET /sources/<id>/blocks/<block-id>` | Full normalized block text; URL-encode the block ID |
| `GET /sources/<id>/outline` | `{meta, turn_outline, outlier_flags}` |
| `PATCH /sources/<id>` | `UpdateSourceStateRequest` → `SourceMeta` |
| `GET /poll?source_id=…` | `PollCursorDto` (`etag`, `blocks_etag`, `watched_files`) and `ETag` |
| `GET /codes` | `CodebookFile` |
| `POST /codes` | `{name, parent_id?, color?, definition?, templates?, eval_method?}` → `CodeNode` |
| `PATCH /codes/<id>` | `{name?, color?, definition?, templates?, eval_method?, needs_review?}` → `CodeNode` |
| `POST /codes/<id>/move` | `{parent_id}` (`null` for root) → `CodeNode` |
| `POST /codes/merge` | `MergeCodeRequest` → `{migrated_codings}` |
| `POST /codes/split` | `SplitCodeRequest` → `CodeNode[]` |
| `POST /codings` | `UpsertCodingRequest` → `{coding, quotation}` |
| `DELETE /codings/<id>` | Returns removed `Coding` for Undo |
| `POST /codings/restore` | `RestoreCodingRequest` → `Coding` |
| `GET /staging?source_id=…&status=…` | `ResolvedStagingItem[]` (filters optional) |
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
| `POST /snapshots/<id>/restore` | Restores snapshot (saves an automatic backup first) → `{restored, backup}` |
| `GET /snapshots/<id>/diff?to=…` | Semantic diff against `current` (default) or another snapshot → `SnapshotDiffDto` |
| `POST /snapshots/<id>/import` | `{source_ids?, code_ids?, conflict_policy?}` → `ImportSnapshotResult` |

Poll `/poll?source_id=<id>` every two seconds with `If-None-Match` set to the previous `ETag`. A `304` leaves the current view in place. On a new `ETag`, compare `blocks_etag`: if unchanged, light-refresh `/sources/<id>/annotations` and the summary; if `blocks_etag` changed (the Source grew), fetch `/sources/<id>`. For a preview marked `content_truncated`, fetch the block route before anchoring quotations in the full tool result.

For a Staging suggestion with a Code ID, `approve` can use that Code. For a suggestion with only a Code name, the reviewer chooses an existing Code or explicitly creates one with `POST /codes`. Send its ID as `confirmed_code_id` to the decision endpoint. Successful Coding decisions append the confirmed Code while preserving prior Codes and the memo. For Undo, restore the returned `previous_coding`, or delete `applied_coding` if the decision created it, then retract the Staging decision.
