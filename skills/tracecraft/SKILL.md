---
name: tracecraft
description: Import local agent sessions/notes into Tracecraft, read Sources and project working docs, compare QDA snapshots, and propose qualitative Coding in Staging. Use when asked to import a conversation into Tracecraft, find evidence in a project, apply or critique its Codebook, or review earlier Sources after a Code changes.
---

# Tracecraft

Use the project's Codebook to connect a consequential observation to a Quotation the reviewer can inspect. Read enough of the Source to judge the observation in context. If `project.yaml` defines `fields.working_doc`, read that file too when resuming work or evaluating Codes.

## Import Local Sessions

Create a project with `tracecraft init "<Name>"` when needed. Import a file or directory with:

```sh
tracecraft import "<path>" --project "<slug>" --archive-raw
```

`--archive-raw` saves a deduplicated raw copy under `<data-dir>/raw-library/` (or `fields.raw_library_dir`) for cross-machine Windows/macOS use, while automatically skipping shared multi-session SQLite files.

Common local session locations when the user asks to import a recent conversation without giving a path:
- **Codex**: `~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl` (`.jsonl.zst` archives under `~/.codex/archived_sessions/`)
- **Antigravity (`agy`)**: `~/.gemini/antigravity-cli/brain/<uuid>/.system_generated/logs/transcript_full.jsonl` (prefer `transcript_full.jsonl` over `transcript.jsonl`)
- **ZCode**: `~/.zcode` or `~/.zcode/cli/db/db.sqlite` — run without `::<session-id>` first to list recent IDs, then import `"<store-path>::<session-id>" --adapter zcode`
- **Alt Theory / Markdown**: pass the session folder, `.jsonl`, or `.md` file directly (add `--import-marks` for Alt Theory bookmarks)

When locating a session on behalf of the user, confirm the matched title/timestamp before importing if multiple candidates look plausible.

## Read the Source

Use `tracecraft list --project <slug>` to locate a Source or `tracecraft search <query> --project <slug>` to find matching turns and block IDs. Check `tracecraft outline <source-id>` when you need to orient yourself in the Source. Read the relevant turns with `tracecraft show <source-id> --turns <range>`. Add preceding turns, thinking, or tool results when they could change the interpretation. Use `tracecraft code list --project <slug>` for Code IDs and definitions.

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
