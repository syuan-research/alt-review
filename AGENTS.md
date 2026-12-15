# AGENTS.md — Tracecraft

Repository-facing instructions for coding agents working in `<workspace-root>\tracecraft` (private GitHub repo `syuan-research/tracecraft`). Do not repeat workspace-root rules from `<workspace-root>\AGENTS.md` here.

## Start Here

1. Read `README.md` and `packages/cli/README.md` (implemented CLI commands and REST API reference).
2. Read `development/architecture/README.md` for implemented module boundaries and behavior contracts.
3. For frontend UI changes, read `DESIGN.md` (v0.1 neutral consistency baseline — typography, spacing, color tokens, and UI/perf guardrails).
4. Check the matching process records under `<research-workspace>\workstream-b-sim-user-and-eval\notes-and-status\` (`20261208-wayfinder-tracecraft.md`, active `swe-plan`) and `compound/` when provided.
5. Check `git status` before editing and keep unrelated changes intact.

## Manual feature testing

`test-tracecraft-features` is the Owner's disposable test project. Its contents, names, Codes, annotations, and Memos are arbitrary test inputs with no research meaning or preservation requirement. Use it directly for hands-on testing and bug reproduction. Change or clear test records as needed without asking the Owner to interpret, preserve, or reconstruct them. This applies only to this project. Leave external originals such as Zotero attachments untouched and keep automated tests in isolated temporary workspaces.

## Source Boundaries

- `packages/core/` (`@tracecraft/core`): durable plain-file `WorkspaceStore` (YAML / JSON / JSONL under `<dataRoot>/projects/<slug>/`), 3-level Quotation anchoring, QDA `snapshots/`, `buildTurnOutline`, and local rebuildable `node:sqlite` FTS5 + P90 index.
- `packages/adapters/` (`@tracecraft/adapters`): lossless two-stage multi-harness adapters (`alt-theory`, `codex`, `agy`, `zcode`, `markdown`, `generic-jsonl`), `compactMeta` stripping, and optional SHA-256 `raw-library/` archiving.
- `packages/cli/` (`@tracecraft/cli`): compact-JSON `tracecraft` CLI and local HTTP server (`serve`) hosting `packages/web/dist`.
- `packages/web/` (`@tracecraft/web`): React + Vite local annotation workbench (`styles.css` tokens + `TurnStream` / `RightRail` / `CoupledNavPair` / `InlinePopovers` + Playwright E2E in `packages/web/e2e/run-e2e.mjs`).
- `skills/tracecraft/SKILL.md`: companion Agent Skill for external Coding Agents.
- `development/architecture/`: implemented system map and module behavior contracts (facts verifiable in code only; proposed plans stay outside this repo).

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

## Safety, Privacy, and Anti-Drift Discipline

1. **Zero real personal data in Git:** Although this repository is private, never commit real personal transcripts, participant material, `.sqlite` indexes, API keys, or machine-specific runtime data. All test fixtures must be synthetic.
2. **Workspace test isolation:** Default data lives under `~/.tracecraft/data` (configured via `~/.tracecraft/config.json`). Automated tests must isolate `dataRoot`, `indexPath`, and `TRACECRAFT_CONFIG_PATH` (or `HOME`/`USERPROFILE`) inside temporary directories and never write into the user's real `~/.tracecraft/data` or OneDrive workspaces.
3. **Tool vs. benchmark separation:** Keep Tracecraft general across benchmarks and QDA projects; never hardcode <sample-project> taxonomies or personal dataset paths into core logic.
4. **Plain-file source of truth:** Human- and agent-readable plain files in `<dataRoot>` are the durable source of truth; `index.sqlite` is local and rebuildable, never synced via OneDrive.
5. **CLI-first local agent bridge:** Do not build a hosted LLM backend into Tracecraft. External agents read via `tracecraft` CLI and propose into append-only `staging.jsonl` without overwriting human `codings.jsonl`.
6. **Impeccable isolation:** Machine-level `IMPECCABLE_CONTEXT_DIR` may point to Alt Theory (`llm-theo-development/impeccable`). When running Impeccable for Tracecraft, explicitly override/clear `IMPECCABLE_CONTEXT_DIR` and never touch Alt Theory's Impeccable files.
7. **Truth hierarchy:** Implemented behavior is governed by live code, `packages/cli/README.md`, and `development/architecture/`. Earlier pre-implementation contracts (such as `t3-backend-and-cli-contract-v3.md`) are historical inputs and must never override live code or the Owner's current intent.
