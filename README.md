# Alt Review

[![Release](https://img.shields.io/github/v/release/syuan-research/alt-review?include_prereleases&label=Release)](https://github.com/syuan-research/alt-review/releases)
[![License](https://img.shields.io/badge/License-Apache--2.0-59636e)](LICENSE)
[![Windows x64](https://img.shields.io/badge/Windows-x64-59636e?logo=windows11&logoColor=white)](https://github.com/syuan-research/alt-review/releases)
[![macOS Apple Silicon](https://img.shields.io/badge/macOS-Apple%20Silicon-59636e?logo=apple&logoColor=white)](https://github.com/syuan-research/alt-review/releases)

**English** · [简体中文](README.zh-Hans.md) · [繁體中文（香港）](README.zh-Hant-HK.md)

**Alt Review is a free, open-source (Apache-2.0) local workbench for fine-grained review and qualitative data analysis (QDA), built for researchers and educators.**

You read a draft, a paper, a set of sources, or a conversation from a local coding agent (an AI assistant that can read local files and run commands, such as Alt Theory or Codex) and mark what stands out at the paragraph, figure, or message level. Each marked passage becomes a quotation that keeps its source location, and can be given codes, Key Cases (typical and boundary examples for a code), and analysis notes (memos) tied to that place. When you want help interpreting or writing from that material, you can bring in a local coding agent: it reads the same codes, quotations, and memos you have recorded, so its suggestions stay connected to your judgment and to the evidence behind it.

Alt Review keeps projects as ordinary local files: YAML, JSON, JSONL, and Markdown. Annotations are stored apart from original documents. Codebooks and projects can also be exchanged through the REFI-QDA standard used by qualitative analysis software (`.qdc` codebooks and `.qdpx` project packages), and a project or code selection can be exported as a single offline HTML file.

![Alt Review PDF and coding workbench](docs/assets/readme/workbench-pdf-review.png)

## Why Alt Review

Alt Review is shaped around recurring bottlenecks in close review and qualitative analysis:

- **Review notes stay trapped in single documents.** Word comments, PDF highlights, and reading notes belong to one file at a time. Alt Review lets you gather annotations from many documents into a shared codebook, compare them side by side, and keep every interpretation linked to its quotation.
- **Large qualitative suites do not fit everyday review.** A thesis draft, a batch of student work, or a round of literature screening rarely justifies opening a heavyweight QDA program with a closed project database. Alt Review is a lightweight desktop app with open, readable project files that still covers coding, memos, snapshots, and REFI-QDA exchange.
- **Edited sources and re-extracted PDFs can lose annotations.** When an original document is revised, or an older PDF's text is re-extracted so two-column pages read in the correct order, annotations can be carried over to a new version while the old one stays intact. A safety snapshot is saved before a migration or restore, so a wrong move can be rolled back.
- **Generic chat responses drift away from the material.** Whole-document chat easily loses the exact passage and the reviewer's own categories. Alt Review gives a local agent anchored quotations and the codes and memos you already wrote, and its suggestions wait in a review list called Staging until you approve, move them to another code, or dismiss them.

## Core capabilities

### Reading and annotation

- **PDF original-page and Reflow views.** PDFs open offline on their original pages with a section outline, and can switch to the Reflow view, which wraps text lines to fit the window and removes repeating headers and footers. Selecting text in either view records annotations against the same source, and clicking a memo or quotation jumps back to its location in the reader.
- **Figures, tables, and scanned pages.** Hold `Alt` (Option on macOS) while dragging, or use the region tool, to mark a rectangle on a PDF page. A region can be copied as an image, copied together with its source, saved as PNG, or copied as text when the page has a text layer. Pages without a text layer still accept region annotations.
- **Documents and local conversations.** Import PDF, DOCX, Markdown, TXT (UTF-8 or BOM-marked UTF-16), and JSONL files, along with local conversations from Alt Theory, Codex, Antigravity, and ZCode. Search across sources, check whether original files or conversations have changed, and optionally keep a deduplicated raw copy alongside the extracted blocks.
- **Annotations and revisions.** A marked passage (a quotation) can carry several independent annotations, and a quotation can be split while its coding history is kept. When a source changes, Alt Review can create a new version and migrate existing annotations; an older PDF can be re-extracted so its text reads in the correct order (for example, across two-column pages), with a rollback snapshot saved first. Removed sources go to Trash and can be restored, with a warning if a memo still points to them.

### Codes, cases, and memos

- **Hierarchical codebook.** Codes form a hierarchy and have colors and Code Memos (short working notes attached to a code). Drag to nest a code, move it under another code, or replace a code on an existing highlight; merge codes with a live preview and undo the merge later. The Organizer adds a free canvas and a side-by-side comparison layout for grouping and merging codes.
- **Key Cases and the Analysis Sheet.** Each code can keep typical, atypical, and close-but-not-quite Key Cases as reference points. The Analysis Sheet gathers annotated segments across sources in a segments table, a per-source view, and a single-code focus view, with filters and batch changes that can be undone together.
- **Analytical memos.** Write short notes on a quotation, a code, or a standalone memo. Memos are Markdown files that link back to the quotations they discuss; links stay visible when a source is moved to Trash or removed, and the memo workspace supports both rich-text editing and Markdown source editing.
- **Reading rounds and snapshots.** You can name each reading round to record which material you have reviewed, deferred, or skipped without changing coding state. Snapshots save annotations, memos, and Key Cases so you can compare versions, restore an earlier state, or copy selected items into another project; restores and imports take a safety backup first.

![Code Organizer canvas](docs/assets/readme/code-tree-and-sheet.png)

### Local agents and command line

- **Agent side panel.** The desktop app connects to local Alt Theory and Codex conversations in a side panel. You can attach the selected source, message, or quotation as evidence for a message. Conversation history and model access stay with the provider under its own settings and approvals, while the agent can use the Alt Review command line to read and propose changes.
- **Staging review.** Suggestions for codes and other agent proposals appear in a Staging list instead of changing records directly. You approve them, move them to another code, dismiss them, or retract a decision, and prior human codings remain in place unless you confirm a change.
- **CLI and Agent Skill.** The packaged desktop app includes an `alt-review` command for the terminal and an Agent Skill: a bundled instruction file that teaches a coding agent (an AI assistant such as Codex or Claude Code that works with local files and runs commands) how to use the command line in a project. The bottom-left `•••` menu shows whether they are installed and can install or update them. The command wrapper is placed in `~/.local/bin` (`%USERPROFILE%\.local\bin` on Windows); the Skill is installed in `~/.agents/skills/alt-review` and in the skill folders of Claude Code, Codex, and Gemini CLI when those folders already exist. A skill folder that links to another location is left untouched, and moving the app folder updates the recorded CLI path the next time it opens.
- **Scriptable interface.** The same project data is available through JSON-printing CLI commands for import, reading, annotation, batch annotation, staging, snapshots, search, update checks, and export, and through a local HTTP API used by the workbench and agent bridge. See [packages/cli/README.md](packages/cli/README.md) for commands and routes.

### Exchange and export

- **REFI-QDA interchange.** Import and export codebooks as REFI-QDA `.qdc` files, with a dry-run preview before import and identifier-based deduplication. Export a project as a REFI-QDA `.qdpx` project package, including marked PDF regions.
- **Offline HTML export.** Export a project or a code selection as one self-contained HTML file with code and source filters, links between quotations and memos, and collapsible thinking and tool-call blocks from agent conversations. The file opens in a browser without a server or network connection.

![Cross-source Analysis Sheet](docs/assets/readme/organize-and-memo.png)

## Scope and boundaries

Alt Review is built around work the author and collaborators can test directly: qualitative research and coding in the social sciences, close reading and literature review, reviewing papers and drafts, teaching and grading feedback, and reviewing conversations with local AI agents to build failure-mode taxonomies or evaluation material. The same pattern of marking concrete material and building a stable set of diagnostic codes appears in other fields that require careful review, and the approach may be useful there. Alt Review does not claim out-of-the-box support for fields or workflows it has not been tested in. Visual review works with PDF sources; marked regions can be copied or saved as PNG images. Importing PNG image files, native CAD files, and 3D models is not currently supported.

## Relationship to Alt Theory

Alt Review is the companion to [Alt Theory](https://github.com/syuan-research/alt-theory). Alt Theory is a desktop workspace for exploring questions, discussing ideas, and carrying out research work with AI agents. Alt Review stays close to concrete material: marking exact passages, regions, or messages; sorting observations into codes and cases; and keeping interpretations tied to the evidence behind them. Local Alt Theory conversations can be imported into Alt Review, and the desktop side panel can connect to Alt Theory (as well as Codex) while you work in a project.

## Download and launch

Alt Review is free desktop software for Windows x64 and macOS Apple Silicon. Node.js and npm are not required for the packaged app.

| Platform | Status |
|---|---|
| Windows x64 | **[Download latest release](https://github.com/syuan-research/alt-review/releases)** |
| macOS Apple Silicon | **[Download latest release](https://github.com/syuan-research/alt-review/releases)** |
| Linux, Intel Macs, and other architectures | Not currently supported |

For changes in the current release, see [CHANGELOG.md](CHANGELOG.md).

### Windows x64

1. Download `AltReview-0.4.0-win.zip` from the [GitHub Releases page](https://github.com/syuan-research/alt-review/releases).
2. Extract the complete `AltReview` folder. This is a portable folder you run directly, not an installer; if extraction fails, extract into a folder with a shorter path such as `D:\Apps\AltReview` (Windows enforces a maximum path length).
3. Run `Alt Review.exe`.

The app is not currently code-signed. If Windows SmartScreen warns about an unrecognized app, verify that the download came from this repository's Releases page (its SHA-256 is recorded in `BUILD-INFO-win.txt`), then choose **More info → Run anyway**. For terminal and agent use, `alt-review.cmd` sits next to `Alt Review.exe`, and the bottom-left `•••` menu can install the Agent Skill.

### macOS (Apple Silicon)

1. Download `AltReview-0.4.0-mac.zip` from the [GitHub Releases page](https://github.com/syuan-research/alt-review/releases).
2. Unpack the complete `AltReview` folder in Downloads; it contains `Alt Review.app` and `Fix-Open.command`.
3. Right-click `Fix-Open.command`, choose **Open**, then confirm **Open**.
4. Open `Alt Review.app`. If macOS still blocks it, go to **System Settings → Privacy & Security → Open Anyway**, authenticate, and confirm **Open**. Move the app to Applications if desired.

Alternatively, run `xattr -dr com.apple.quarantine "$HOME/Downloads/AltReview/Alt Review.app"` in Terminal, replacing the path if needed. Use either fix only for the ZIP downloaded from this repository's Releases page. Apple Silicon only. The ZIP's SHA-256 is recorded in `BUILD-INFO-mac.txt`.

To update later, close Alt Review, extract the new release into a fresh folder, and launch it. Projects and settings live outside the app folder and are preserved across updates.

## Roadmap

The items below are directional and carry no release date or delivery commitment:

- Audio and video on a timeline for think-aloud, eye-tracking, and other process recordings, with vision-language model (VLM) assistance for analysis.
- Direct transfer of bookmarks and annotations between Alt Theory and Alt Review.
- Import of REFI-QDA `.qdpx` project packages and HTML files, plus batch export of excerpts.
- Further visual refinement of the desktop app and a dockable combined two-column left panel.

## Local data and privacy

Projects live under `~/.alt-review/data` by default. You can choose another data directory with `--data-dir`, the `ALT_REVIEW_DATA_DIR` environment variable, or `alt-review config set data-dir <path>`. Inside a project, codes, quotations, codings, memos, snapshots, reading rounds, and settings are stored as readable YAML, JSON, JSONL, and Markdown files. The search index is a local SQLite cache that can be rebuilt. Original documents are not rewritten when imported, and annotations live in separate files. Reading, annotation, and export work offline. When you use the side panel to talk to Alt Theory or Codex, that agent handles the conversation and model access under its own settings and permissions.

## Build from source

For developers who want to inspect the code or package the desktop app (requires Node.js 22.15 or newer and pnpm):

```bash
git clone https://github.com/syuan-research/alt-review.git
cd alt-review
pnpm install --frozen-lockfile
pnpm build
pnpm test
pnpm desktop
```

Run the CLI directly with `node packages/cli/dist/main.js --help`, or start the local web server with `node packages/cli/dist/main.js serve`. Build the Windows ZIP archive on Windows with `pnpm build:desktop:win`, or the macOS ZIP archive on macOS with `pnpm build:desktop:mac`; each writes an archive and a `BUILD-INFO-*.txt` file under `dist/`. See [development/architecture/README.md](development/architecture/README.md) and [packages/cli/README.md](packages/cli/README.md) for the implemented architecture, command reference, and local API.

## Repository map

- `packages/core/` — project files, codebook, quotations, memos, snapshots, REFI-QDA, and export logic.
- `packages/adapters/` — import for documents and local Alt Theory, Codex, Antigravity, and ZCode conversations.
- `packages/cli/` — command-line interface, local HTTP server, and local agent bridge.
- `packages/web/` — React workbench interface with English and Chinese text.
- `packages/desktop/` — Electron shell, CLI wrapper, and Agent Skill installation.
- `skills/alt-review/` — Agent Skill used by local coding agents.
- `scripts/release/` — install guides and `Fix-Open.command` shipped in release archives.
- `development/architecture/` — implemented architecture and behavior contracts.

## License

Alt Review is released under the Apache License 2.0. See [LICENSE](LICENSE).
