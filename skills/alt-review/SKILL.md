---
name: alt-review
description: Discover Alt Review projects, import local agent sessions or documents (PDF/DOCX/MD/TXT), read Sources and annotations, write Segment Memos/Codings or Staging proposals, maintain analytical Memos, and compare QDA snapshots. Use whenever asked to inspect or work in Alt Review.
---

# Alt Review

**CLI command:** `alt-review`

Follow the four-stage CLI flow: **Orient -> Read -> Write -> Maintain**. Every command outputs JSON to stdout (except `--format markdown` or plain `--reflow`). Never scan Alt Review project directories or read `project.yaml` manually when CLI commands answer directly.

## 1. Orient (1 Call Each)

- **Workspace & projects**:
  - `alt-review status` -> `{ data_dir, data_dir_source, config_path, index_path, project_count, projects: [{ slug, name, source_count }] }`
  - `alt-review projects` -> `{ data_dir, projects: [{ slug, name, source_count, updated_at }] }`
  - `alt-review config get` / `alt-review config set data-dir <path>` / `alt-review config unset data-dir` (default data root is `~/.alt-review/data`; override per call with `--data-dir <path>`).
- **One-shot project overview**:
  - `alt-review summary --project <slug>` -> `{ project, progress, sources, codes: [{ code_id, name, parent_id, is_codable, memo, definition }], memos, staging_counts }`.
  - If `project.fields.working_doc` is set, read that file when resuming work or evaluating Codes.

## 2. Read Sources & Annotations

- **All existing annotations / Segment Memos on a Source (1 call)**:
  - `alt-review annotations <source-id> --project <slug> --format markdown` (human/LLM readable)
  - `alt-review annotations <source-id> --project <slug> --format json` -> `{ project_slug, source_id, title, annotation_count, annotations: [{ quotation_id, location, target_kind, matched, excerpt, codes, segment_memo }] }`
- **Read a PDF cleanly**:
  - `alt-review show <source-id> --reflow [--pages 2-4] [--json]` (clean paragraphs, headings, page/source slices, and figure/table locations; quote from canonical offsets, never display offsets; fall back to ordinary `show` if `status !== "ready"`).
- **Read a conversation / Markdown / DOCX / TXT**:
  - `alt-review outline <source-id>` -> `{ meta, turn_outline, outlier_flags }`
  - `alt-review show <source-id> [--turns 3..6] [--before N] [--after N] [--include-tools] [--include-thinking] [--include-meta]`
  - `alt-review search <query> [--project <slug>] [--role all|user|assistant|tool|system] [--limit N]`
  - `alt-review source original <source-id>` -> `{ path }` (archived original PDF/DOCX/MD path when available)
- **Read a single Quotation**:
  - `alt-review quotation show <qid> --project <slug> [--context 1] [--blind]` -> `{ quotation_id, source_id, target, matched, segments, evidence, coding: { coding_id, code_ids, memo } }` (`--blind` strips human Coding, Segment Memo, Key Cases, and Staging for independent judgment).

## 3. Write Annotations or Staging Proposals

Target selector syntax: `source`, `turns:3..6`, `blocks:4..6`, or `span:<block-id>:<exact-quote>` (for repeated text pass `span:{"block_id":"...","exact":"...","prefix":"...","suffix":"..."}` or `occurrence`).

- **Direct annotations / Segment Memos (when explicitly asked to write annotations directly)**:
  - **Independent-by-default semantics**: Omitting `--quotation <id>` ALWAYS creates a new independent Quotation (allowing multiple Word-style comments on the same paragraph or span). Pass `--quotation <id>` ONLY when you intend to update an existing Quotation.
  - Single write: `alt-review annotate <source-id> --project <slug> --target <target> [--codes id1,id2] [--memo "<text>"]` -> `{ action: "created"|"updated", quotation_id, location, coexisting_on_target?, quotation, coding }`.
  - **Batch write (prefer for >1 annotation)**:
    ```sh
    alt-review annotate-batch --project <slug> --source <source-id> --stdin
    ```
    Input JSON array: `[{ "target": "span:...|blocks:...|source", "quotation_id"?: "...", "codes"?: ["code_..."], "memo"?: "..." }]` (include `"source_id"` per item only when spanning multiple Sources; `"codes"` may be omitted for uncoded Segment Memos).
    Output: `{ project_slug, source_id?, created, updated, coexisting_targets?, items: [{ quotation_id, action, location, coexisting_on_target? }] }`.
    Check `coexisting_on_target` / `coexisting_targets` to verify whether independent annotations were added alongside existing ones.
- **AI Staging proposals (default when proposing Codes/Key Cases for human review)**:
  - Check `human_coded_sources` via `alt-review list --project <slug>` (project-wide suggestions start at 5 human-coded Sources; pass `--force` for a user-requested single-Source trial).
  - Read `alt-review stage list --project <slug> --status dismissed` before proposing so you avoid previously rejected noise.
  - Prefer batch staging: `alt-review stage add-batch --project <slug> --stdin` with `[{ "source_id": "...", "target": "span:...", "code_id": "...", "rationale": "..." }]` (use `code_name` for a new Code; `kind: "span_proposal" | "exemplar_proposal" | "criteria_proposal"` as needed).
  - Single proposal: `alt-review stage add --project <slug> --source <id> --target <target> --code <id> --rationale "<why>"`. Report each `staging_id`; submit zero proposals if no consequential evidence exists.

## 4. Import & Maintain

- **Import**: `alt-review init "<Name>"` then `alt-review import "<path>" --project "<slug>" --archive-raw [--on-duplicate reuse|skip|as_new]` (add `--import-marks` for Alt Theory sessions). Common local session paths if user asks to locate one:
  - Codex: `~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl` (and `~/.codex/archived_sessions/`)
  - Antigravity: `~/.gemini/antigravity-cli/brain/<uuid>/.system_generated/logs/transcript_full.jsonl`
  - ZCode: `~/.zcode/cli/db/db.sqlite` (run without `::<id>` to list IDs, then `"<db>::<id>" --adapter zcode`)
  - Alt Theory: `~/.alt-theory/data/sessions/` (or pass session folder directly); MD / DOCX / PDF / TXT: pass file or folder directly.
  - Refreshing an existing Source: pass `--target-source <id>` and follow conflict `code` (`TRASHED_DUPLICATE`, `REVIEWED_APPEND_CONFIRM`, `HISTORY_DIVERGED`, `AMBIGUOUS_IMPORT_TARGET`) with user confirmation.
- **Memos**: `memo list`, `memo add <title> --scope code|free [--code <id>] --markdown-file <path>`, `memo edit <id> --expected-updated-at <ts> --markdown-file <path>`, `memo links <id>`, `memo search <q>`. Link quotations with `[[quote:<qid>]]`.
- **Codebook & Quotations**: `code list|add|rename|move|merge|split|stats|merge-preview|undo|judge-slice`; `quotation trim <qid> --target <target>`; `quotation split <project> <qid> (--offset <n> | --before-block <id> | --before-segment <n>) [--coding-policy duplicate|keep_left|keep_right]`; `drift-context <code-id>`.
- **Snapshots, Sources, Trash & Export**: `source check-updates | pdf-layout | fork-upgrade-pdf`; `snapshot list|save|diff|restore|import --on-conflict stage`; `trash list|add|restore|preview|purge --confirm`; `export-html`, `export-qdc`, `import-qdc --dry-run`, `export-qdpx`.
