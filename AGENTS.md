# AGENTS.md — Alt Review

Repository-facing instructions for coding agents contributing to Alt Review (public GitHub repo `syuan-research/alt-review`).

## Start Here

1. Read `README.md` and `packages/cli/README.md` (implemented CLI commands and REST API reference).
2. Read `development/architecture/README.md` for implemented module boundaries and behavior contracts.
3. For frontend UI changes, read `DESIGN.md` (v0.5.0 Precision Drafting visual system — tokens, surface planes, semantic component grammar, and UI/perf guardrails).
4. Check `git status` before editing and keep unrelated changes intact.

## Source Boundaries

- `packages/core/` (`@alt-review/core`): durable plain-file `WorkspaceStore` (YAML / JSON / JSONL under `<dataRoot>/projects/<slug>/`), 4-kind Quotation anchoring (`whole_source | block_range | text_span | multi_span`) plus `pdf_region` targets, PDF reflow/evidence projection, analytical Memos, Reading Rounds, REFI-QDA `.qdc`/`.qdpx` exchange, QDA `snapshots/`, offline HTML export, `buildTurnOutline`, and local rebuildable `node:sqlite` FTS5 + P90 index.
- `packages/adapters/` (`@alt-review/adapters`): lossless two-stage adapters for local coding-agent transcripts (`alt-theory`, `codex` with lineage grouping & `archived_sessions`, `agy`, `zcode`, `generic-jsonl`) and everyday documents (`markdown`, `docx`, `plainText`, `pdf` with `band-v2` layout & scanned-page detection), `compactMeta` stripping, optional SHA-256 `raw-library/` archiving, and worker-isolated local session discovery/search.
- `packages/cli/` (`@alt-review/cli`): compact-JSON `alt-review` CLI, local HTTP server (`serve`) hosting `packages/web/dist`, and local Agent bridge (`alt-theory` HTTP/SSE + `codex` app-server).
- `packages/desktop/` (`@alt-review/desktop`): Electron shell running `WorkspaceStore` and `createAltReviewServer` in-process, trusted-origin native IPC bridge, packaged zero-Node CLI wrappers, and local Agent Skill integration (`local-integration.cjs`).
- `packages/web/` (`@alt-review/web`): EN/ZH bilingual React + Vite local review and QDA workbench (`styles.css` tokens, `i18n/{zh,en}.ts`, persistent `ActivitySpine`, `PdfSlimBar`, `SourceActionsMenu`, `TurnStream`, `PdfOriginalReader` / `PdfReflowReader`, `DualTraceReader`, `AnalysisSheet`, `CodeOrganizeWorkbench`, `MemoWorkspace`, `RightRail`, `ImportDialog`, plus Playwright E2E in `packages/web/e2e/run-e2e.mjs`).
- `skills/alt-review/SKILL.md`: companion Agent Skill for external Coding Agents.
- `development/architecture/`: implemented system map and module behavior contracts (facts verifiable in code only; proposed plans stay outside this repository).

## Checks

Always use `pnpm` (Node >= 22.15, built-in `node:sqlite`); never run `npm install` at the root.

```bash
pnpm install --frozen-lockfile
pnpm typecheck
pnpm build
pnpm test
```

For frontend changes, also run the Playwright E2E suite after `pnpm build`:

```bash
node packages/web/e2e/run-e2e.mjs
```

For desktop packaging changes, also verify the packaged desktop and embedded-Node CLI smoke test (`scripts/smoke-packaged.mjs`).

## Safety, Privacy, and Anti-Drift Discipline

1. **Zero real personal data in Git:** Never commit real personal transcripts, participant material, `.sqlite` indexes, API keys, or machine-specific runtime data. All test fixtures must be synthetic.
2. **Workspace test isolation:** Default data lives under `~/.alt-review/data` (configured via `~/.alt-review/config.json`). Automated tests must isolate `dataRoot`, `indexPath`, and `ALT_REVIEW_CONFIG_PATH` (or `HOME`/`USERPROFILE`) inside temporary directories and never write into the user's real `~/.alt-review/data` or personal cloud-synced workspaces. Manual feature testing should likewise use disposable temporary workspaces; leave external originals such as Zotero attachments untouched.
3. **Tool vs. project separation:** Keep Alt Review general across benchmarks and QDA projects; never hardcode project-specific taxonomies or personal dataset paths into core logic.
4. **Plain-file source of truth:** Human- and agent-readable plain files in `<dataRoot>` are the durable source of truth; `index.sqlite` is local and rebuildable, never synced via OneDrive.
5. **CLI-first local agent bridge:** Do not build a hosted LLM backend into Alt Review. External agents read via the `alt-review` CLI and propose into append-only `staging.jsonl` without overwriting human `codings.jsonl`.
6. **Truth hierarchy:** Implemented behavior is governed by live code, `packages/cli/README.md`, and `development/architecture/`. Historical design notes outside this repository must never override live code or current maintainer intent.
