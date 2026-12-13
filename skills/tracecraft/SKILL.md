---
name: tracecraft
description: Import local agent sessions or notes into Tracecraft, find evidence in Sources, write analytical Memos, compare QDA snapshots, and propose Coding or Key Cases through Staging. Use when asked to work in a Tracecraft project or review earlier Sources after a Code changes.
---

# Tracecraft

Use the project's Codebook to connect a consequential observation to a Quotation the reviewer can inspect. Read enough of the Source to judge the observation in context. If `project.yaml` defines `fields.working_doc`, read that file too when resuming work or evaluating Codes.

## Fast Orientation & One-Shot Reads (Use First to Minimize Tool Calls)

1. **Project overview in 1 call**: Run `tracecraft summary --project <slug>` to get all Sources, active Codebook (including `memo` and `definition`), Memos, and Staging counts at once instead of calling `list`, `code list`, `memo list`, and `stage list` separately.
2. **All annotations / comments on a Source in 1 call**: Run `tracecraft annotations <source-id> --project <slug> --format markdown` (or `--format json`) to read every Quotation, excerpt, page/section location, assigned Code, and Segment Memo in one shot (ideal for reviewing user PDF annotations or checking existing codings).
3. **Batch Staging proposals in 1 call**: Prefer `tracecraft stage add-batch --project <slug> --stdin` with a JSON array of proposals (`[{ "source_id": "...", "target": "span:...", "code_id": "...", "rationale": "..." }]`) instead of invoking `stage add` in a loop.

## Import Local Sessions & Documents

Create a project with `tracecraft init "<Name>"` when needed. Import a file or directory with:

```sh
tracecraft import "<path>" --project "<slug>" --archive-raw
```

`--archive-raw` saves a deduplicated raw copy under `<data-dir>/raw-library/` (or `fields.raw_library_dir`) for cross-machine Windows/macOS use, while automatically skipping shared multi-session SQLite files.

Common local session locations when the user asks to import a recent conversation without giving a path:
- **Codex**: `~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl` (`.jsonl.zst` archives under `~/.codex/archived_sessions/`)
- **Antigravity (`agy`)**: `~/.gemini/antigravity-cli/brain/<uuid>/.system_generated/logs/transcript_full.jsonl` (prefer `transcript_full.jsonl` over `transcript.jsonl`)
- **ZCode**: `~/.zcode` or `~/.zcode/cli/db/db.sqlite` — run without `::<session-id>` first to list recent IDs, then import `"<store-path>::<session-id>" --adapter zcode`
- **Alt Theory / Markdown / DOCX / PDF / TXT**: pass the session folder, `.jsonl`, `.md`, `.docx`, `.pdf`, or `.txt` file directly (add `--import-marks` for Alt Theory bookmarks)

When locating a session on behalf of the user, confirm the matched title/timestamp before importing if multiple candidates look plausible.

**Import conflicts.** Read the error `code`. For `TRASHED_DUPLICATE`, use `--trashed-policy restore` to reuse existing annotations and mark history, or `--trashed-policy import_new` for a fresh Source. For `REVIEWED_APPEND_CONFIRM`, use `--update-policy append_in_progress` to append and reopen review. For a reviewed append or `HISTORY_DIVERGED`, `--update-policy fork_new` keeps a separate Source and `--update-policy skip` leaves the import unchanged. Use the user's choice when the import needs a decision.

**Refresh a Source.** Pass `--target-source <id>` when refreshing an identified Source or saved fork. If import returns `AMBIGUOUS_IMPORT_TARGET`, use its `candidates` to identify which copy the user wants to update.

## Read the Source

For a PDF use `tracecraft show <source-id> --reflow --pages 2-4` for a clean reading view. Omit `--pages` for the whole document. Add `--json` for headings, source slices, page numbers, hidden regions and figure/table locations. Quote from canonical source offsets, never display offsets. For legacy or degraded layouts use ordinary `show` and inspect the original page.

**Read a Quotation.** Run `tracecraft quotation show <qid> --project <slug>` to read its excerpt, location, Coding, and Segment Memo. Add `--context 1` for one preceding and one following turn when they matter. For independent blind review, run the same command with `--blind` and base the initial judgment on the returned source evidence. Keep human Coding, Segment Memos, Key Cases, and Staging decisions out of that initial reading.

Use `tracecraft summary --project <slug>` first for Sources + Codebook + Memos in one call, and `tracecraft annotations <source-id> --project <slug> --format markdown` to read all existing annotations and Segment Memos on a Source in one call. Use `tracecraft search <query> --project <slug>` to find matching turns/pages and block IDs, `tracecraft outline <source-id>` to orient yourself, and `tracecraft show <source-id> --turns <range>` to read full context around specific turns/pages. Use `tracecraft code list --project <slug>` when you only need Code IDs, `memo`, and `definition`.

For a Code change, use `tracecraft drift-context <code-id> --project <slug>`. Use the positive examples and current definition to guide reading of `candidate_rereview_sources`. Stage a `drift_rescan` proposal when missed evidence makes a material difference to how the revised Code applies.

When asked to compare or combine coding versions, use `tracecraft snapshot list --project <slug>` and `tracecraft snapshot diff <from-id> [to-id|current] --project <slug>` to inspect semantic differences. Never overwrite human codings directly—stage merged or conflict proposals through Staging (or run `tracecraft snapshot import --on-conflict stage` only when explicitly asked).

## Propose Coding

Read `human_coded_sources` from `tracecraft list --project <slug>`. Begin project-wide suggestions when the count reaches five. For a single-Source trial the user explicitly requests before that threshold, pass `--force` on that Source only.

Read `tracecraft stage list --project <slug> --status dismissed` before submitting a suggestion. Use the dismissal reasons to recognize evidence the reviewer considers too weak or low priority.

Choose the smallest Quotation that carries the evidence. Use `turns:3..6` for a turn range, `blocks:4..6` for a block range, or `span:<block-id>:<quote>` for a text span. For repeated text, pass a JSON text selector after `span:` with `block_id`, `exact`, and the surrounding `prefix` and `suffix` or a zero-based `occurrence`.

Write proposals through `tracecraft stage add`. Reserve changes to Coding, the Codebook, and Criteria for actions the user explicitly asks you to carry out. Use the Code ID when a Code fits. When the evidence calls for a new Code, use `--code-name` and explain the distinction that makes it useful. Use `span_proposal` when the Quotation itself is the finding. For a `criteria_proposal`, add a Quotation when it helps the reviewer assess the Criterion. Use `--field` for proposal attributes the project already uses.

```sh
tracecraft stage add --project "project-slug" --source "source-id" --target "turns:3..6" --code "code-id" --rationale "Why this evidence fits the Code"
```

Report each `staging_id`. If the Source offers no consequential evidence you can support, submit zero proposals and tell the user what you found.

**Key Cases.** Propose a case for one Code with `stage add --kind exemplar_proposal --source <id> --quotation <qid> --code <id> --role typical|atypical|close_but_no --rationale <text>`. Review the Code's cases with `exemplar list --code <id>`. Run `code judge-slice <id>` and report any role-distribution warnings when preparing an evaluation slice.

## Maintain the Analysis

**Memo.** Use `memo add` or `memo edit` with `--markdown-file <path>` for multi-line Markdown. Link evidence with `[[quote:<qid>]]`. Use `memo search` to find Memos and `memo links <id>` to check whether each Quotation is active, trashed, or purged. Pass `--expected-updated-at` with the last-read timestamp when editing an existing Memo. If the save conflicts, read the disk version from `current` before reconciling the draft.

**Quotation and Codebook.** Use `quotation trim <qid> --target <target>` to change boundaries while retaining links. Use `code stats` and `code merge-preview <from> <to>` before a requested merge. Keep the returned `op_id` for `code undo <op-id>`.

**Split a Quotation.** Use `quotation split <project> <qid> --offset <n>` for a text span or `--before-block <block-id>` for a block range. Set `--coding-policy keep_left` or `keep_right` when the Coding belongs to only one half. The default duplicates it. Existing Memo links and Key Cases stay on the original ID, which belongs to the left half.

**Export a project.** Use `export-html <project> --out <file.html>` for offline review. Narrow the export with `--sources` and `--codes` when the requested scope is smaller than the project. Exported Sources include their transcript context. The REST routes are `POST /quotations/<qid>/split` and `GET /export-html`, relative to the project.

**Trash and snapshots.** Use `trash list`, `trash add <id>`, and `trash restore <id>` to manage Sources. Run `trash preview <id>` before a requested permanent purge and show the affected Memo links before using `trash purge <id> --confirm`. Use `snapshot restore <id> --also-restore-trashed-sources <ids>` when the user also wants selected Sources back. Report the returned trashed and deleted Source references.

For HTTP clients, see the workbench API table for `/sources/<id>/trash`, `/sources/<id>/restore`, `/sources/<id>/purge-preview`, `/sources/<id>/purge`, `/quotations/<qid>/target`, `/codes/stats`, `/codes/merge/preview`, `/codes/undo`, `/codes/<id>/judge-slice`, `/memos`, `/memos/resolve-links`, `/exemplars`, `/staging/<id>/decide` and `/snapshots/<id>/restore`. [CLI and local API reference](../../packages/cli/README.md)
