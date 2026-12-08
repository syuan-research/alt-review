# Tracecraft CLI and local API

Build the workspace with `pnpm build`. Run `node packages/cli/dist/main.js --help` from the repository, or use the `tracecraft` bin from `@tracecraft/cli`.

Tracecraft defaults to `tracecraft-data-collection` in the local OneDrive research checkout when it finds that checkout. The portable fallback is `~/tracecraft-data-collection`. Set `TRACECRAFT_DATA_DIR` or pass `--data-dir` to use another workspace. Each workspace has its own SQLite index in local app data/cache. Set `TRACECRAFT_INDEX_PATH` or pass `--index-path` to choose a specific local index file.

`tracecraft --help` lists the commands. Commands emit compact JSON, or indented JSON with `--pretty`. Diagnostics go to stderr. A command failure exits nonzero. Source commands can find a project by Source ID. Other project-scoped commands infer the project when the workspace contains one.

For `show`, `--turns` accepts `3` or `3..6`. Use `--before` and `--after` for adjacent context and `--include-tools`, `--include-thinking`, or `--include-meta` for the corresponding data. `block_index` is 1-based across the entire Source. Targets accept `source`, `blocks:4..6`, and `span:<block-id>:<quote>`. For repeated text, `span:{"block_id":"…","exact":"…","prefix":"…","suffix":"…","occurrence":0}` provides the full text selector.

## Workbench API

`tracecraft serve` listens at `http://127.0.0.1:4318` by default and serves `packages/web/dist` at the same origin. `--port` selects another port. JSON response and mutation shapes use the types in [core DTOs](../core/src/dto.ts) and [domain types](../core/src/types.ts). Send JSON mutation bodies with `Content-Type: application/json`. Errors have an `{ "error": "…" }` body.

Project routes below are relative to `/api/projects/<project-slug>`. The global routes are `GET /api/projects`, `POST /api/projects` with `{name, slug?, description?}`, `GET /api/search?q=…&project=…&role=…&limit=…` (filters optional), and `POST /api/reindex`.

| Method and path | Request or response |
|---|---|
| `GET /summary` | `ProjectSummaryDto` |
| `GET /sources` | `SourceListItemDto[]` |
| `POST /import` | `{path, adapter?, as_new?, import_marks?}` → import result |
| `GET /sources/<id>` | `SourceDetailDto` |
| `GET /sources/<id>/outline` | `{meta, turn_outline, outlier_flags}` |
| `PATCH /sources/<id>` | `UpdateSourceStateRequest` → `SourceMeta` |
| `GET /poll` | `PollCursorDto` and `ETag` |
| `GET /codes` | `CodebookFile` |
| `POST /codes` | `{name, parent_id?, color?, definition?, templates?, eval_method?}` → `CodeNode` |
| `PATCH /codes/<id>` | `{name?, color?, definition?, templates?, eval_method?}` → `CodeNode` |
| `POST /codes/<id>/move` | `{parent_id}` (`null` for root) → `CodeNode` |
| `POST /codes/merge` | `MergeCodeRequest` → `{migrated_codings}` |
| `POST /codes/split` | `SplitCodeRequest` → `CodeNode[]` |
| `POST /codings` | `UpsertCodingRequest` → `{coding, quotation}` |
| `DELETE /codings/<id>` | Returns removed `Coding` for Undo |
| `POST /codings/restore` | `RestoreCodingRequest` → `Coding` |
| `GET /staging?source_id=…&status=…` | `ResolvedStagingItem[]` (filters optional) |
| `POST /staging/<id>/decide` | `DecideStagingRequest` → `DecideStagingResponse` |
| `POST /staging/<id>/retract` | Appends an Undo `CalibrationEvent` |
| `GET /calibration` | `CalibrationStatsDto` |
| `GET /drift-context/<code-id>` | `DriftContextDto` |
| `GET /criteria` | `CriteriaFile` |
| `POST /criteria` | `{title, description?, eval_method?, linked_code_id?}` → `Criterion` |
| `POST /criteria/<id>/grade` | `{source_id, grade, note?}` (`grade: null` clears) → `CriterionGradeEvent` |

Poll `/poll` every two seconds with `If-None-Match` set to the previous `ETag`. A `304` leaves the current view in place. On a new `ETag`, refresh the summary and whichever Source or Staging view is open. For Undo of a Staging decision, retract the decision and restore the previous Coding or delete the Coding created by that decision.
