# Alt Review

[![Release](https://img.shields.io/github/v/release/syuan-research/alt-review?include_prereleases&label=Release)](https://github.com/syuan-research/alt-review/releases)
[![License](https://img.shields.io/badge/License-Apache--2.0-59636e)](LICENSE)
[![Windows x64](https://img.shields.io/badge/Windows-x64-59636e?logo=windows11&logoColor=white)](https://github.com/syuan-research/alt-review/releases)
[![macOS Apple Silicon](https://img.shields.io/badge/macOS-Apple%20Silicon-59636e?logo=apple&logoColor=white)](https://github.com/syuan-research/alt-review/releases)

**English** · [简体中文](README.zh-Hans.md) · [繁體中文（香港）](README.zh-Hant-HK.md)

**Alt Review is a free, open-source (Apache-2.0) local desktop workbench that turns everyday margin comments, reading highlights, and personal notes into structured, source-anchored synthesis and qualitative data analysis (QDA).**

In research and teaching, we constantly write comments on concrete material: marking up literature, giving feedback on a colleague's manuscript or student drafts, sorting through personal notes, or reviewing local AI agent sessions. Recurring patterns often sit behind those scattered reactions and carry into later work, yet ordinary note apps stay confined to one file at a time while traditional QDA suites feel too heavy for everyday use. Alt Review opens PDFs (including figure and table regions), Word documents, Markdown, plain text, and local AI conversations in one workspace, letting you organize cross-file marks into codes, Key Cases, and analytical memos that stay linked to their exact source locations.

When you want help making sense of those notes or applying them to new material, Alt Review works alongside your own local AI agents (such as Alt Theory, Codex, or Claude Code). Because the agent reads the same source-anchored excerpts, codes, and memos, it can help synthesize scattered annotations into a framework, and later review new material along your own criteria rather than producing generic feedback.

![Alt Review PDF and coding workbench](docs/assets/readme/workbench-pdf-review.png)

## Where it fits

Alt Review is designed around recurring research and teaching workflows from the author and collaborators:

- **Qualitative data analysis (QDA)**: code interview transcripts, field notes, papers, and visual PDF material, write analytical memos, reorganize codebooks, and exchange data with existing QDA tools.
- **Close reading and literature synthesis**: mark arguments, methodological details, and figure regions across multiple PDFs, then gather related passages by theme before writing.
- **Manuscript revision, peer review, and grading**: write concrete comments on drafts or student submissions and pull recurring issues across files into a shared feedback framework.
- **Coding personal notes**: treat accumulated Markdown notes as primary material, coding and grouping them to surface recurring threads in your own thinking.
- **Reviewing local AI agent sessions**: import conversations from Alt Theory, Codex, Antigravity, or ZCode to mark recurring failure modes or strong examples and build evaluation criteria or personal skills.

## Why Alt Review

- **Everyday comments and personal notes stay scattered across single files.** Word comments, PDF highlights, and personal notes live inside one document at a time, leaving each observation isolated. Alt Review gathers marks from across documents and notes into one codebook so recurring patterns appear side by side, with every summary linked back to its source passage.
- **Traditional QDA software is built for heavy studies, not everyday reading.** Classic QDA suites aim for comprehensive coverage at the cost of complex, unintuitive interfaces that get in the way of day-to-day reading and writing. Alt Review brings coding, Key Cases, analytical memos, snapshots, and a visual code organizer into a lightweight desktop app suited to both formal qualitative analysis and everyday review.
- **Open local files, untouched originals, and REFI-QDA interchange.** Your annotations and codes are saved as plain, readable local files separate from original documents, so source files are never altered. Codebooks import and export through the REFI-QDA standard (`.qdc`), full projects export to `.qdpx` (including marked PDF regions) for use in MAXQDA, NVivo, ATLAS.ti, or QualCoder, and any project or code subset can be exported as a single offline HTML file to share with collaborators.
- **Revised drafts and re-extracted PDFs do not wipe out prior annotations.** When an original document changes, or an older PDF's text is re-extracted so two-column pages read in the correct order, Alt Review can create a new version and migrate existing annotations while keeping the old version intact, saving a safety snapshot beforehand.
- **Local AI agents can help synthesize and develop a framework from scattered annotations.** Early in a project, you often accumulate dozens of marked passages and rough comments across files. Because every quotation carries its source location, a local AI agent can read through that collected material to surface common themes, contrast disagreements, summarize interim patterns, or propose candidate codes without sorting through everything by hand.
- **With your own codes and anchored examples in place, AI assistance stays aligned to your criteria.** Handing a whole document to generic chat (even with a few written rules) tends to produce surface-level, generic remarks disconnected from your own standards. In Alt Review, you anchor your criteria in concrete passages, codes, Key Cases, and memos first, so local AI agents assist on new material from your actual frame of reference.

## Core capabilities

### Reading, regions, and source import

- **PDF original-page and Reflow views**: read PDFs offline on their original pages with a section outline, or switch to a Reflow view that wraps text to the window width and strips repeating headers and footers. Selecting text in either view marks the same source, and clicking any memo or quotation jumps back to its location.
- **Figures, tables, and scanned pages**: hold `Alt` (`Option` on macOS) and drag, or use the region tool, to mark any rectangle on a PDF page. Regions can be copied as an image, copied with source attribution, saved as PNG, or copied as text when the page has a text layer; scanned pages without a text layer still support region annotations.
- **Documents and local AI conversations**: import PDF, DOCX, Markdown, plain text (UTF-8 / UTF-16), and JSONL files, or scan and import local conversations from Alt Theory, Codex, Antigravity, and ZCode. Search across sources, check whether original files or conversations have changed, and optionally keep deduplicated raw copies.
- **Multiple independent annotations and revision migration**: attach several independent annotations to the same passage, or split a quotation while keeping its coding history. When a source is updated or a PDF is re-extracted in corrected reading order, migrate annotations to a new version with an automatic rollback snapshot.

### Coding, organizing, and analysis

- **Hierarchical codebook and Code Memos**: organize codes in nested trees with colors and short working notes (Code Memos). Drag to nest codes or replace a code on an existing highlight; merge codes with a live preview and undo the merge later.
- **Code Organizer (free canvas and side-by-side layout)**: a dedicated visual canvas and multi-select side-by-side view (similar in spirit to MAXQDA's Creative Coding) for grouping, comparing, and consolidating codes once a codebook grows.
- **Key Cases and Analysis Sheet**: attach typical, atypical, and close-but-not-quite Key Cases to any code as reference points. The Analysis Sheet gathers coded segments across files into a segments table, a per-source view, and a single-code focus view, with filters and batch edits that undo together.
- **Analytical memos, reading rounds, and snapshots**: write Markdown memos on a quotation, a code, or a standalone topic with links back to quoted passages, using either rich-text or Markdown source editing. Name reading rounds to track progress without altering coding state, and save lightweight snapshots to compare versions, restore earlier states, or selectively copy items into another project.

![Code Organizer canvas](docs/assets/readme/code-tree-and-sheet.png)

### Working with local AI agents

- **Evidence-aware side panel**: connect to local Alt Theory or Codex conversations right beside your reading pane and attach the current source, a specific message, or a quotation as anchored evidence. Conversation history, model choices, and permissions stay with your own agent.
- **Collaborative Staging list**: code suggestions and Key Case proposals from an agent appear in the Staging list, where you can approve, reassign to another code, dismiss, or retract decisions while keeping prior human annotations intact.
- **One-click setup for local coding agents**: the packaged desktop app bundles the `alt-review` CLI and its companion Agent Skill with no separate Node.js installation required. Open **Local CLI & Agent Skill** from the bottom-left `•••` menu to install or update the Skill in `~/.agents/skills/alt-review` and any detected Claude Code, Codex, or Gemini CLI skill folders (existing symlinks are left untouched, and moving the app folder refreshes the CLI path on next launch).

### Open formats and offline sharing

- **REFI-QDA interchange**: import and export `.qdc` codebooks (preview changes before importing and deduplicate by identifier) and export full projects as `.qdpx` packages, including marked PDF regions.
- **Single-file offline HTML export**: export a project or a code-filtered subset into one self-contained HTML file with code/source filters, quotation-to-memo jumps, and collapsible AI thinking and tool blocks, ready to open in any browser.

![Cross-source Analysis Sheet](docs/assets/readme/organize-and-memo.png)

## Relationship to Alt Theory

Alt Review is the companion to [Alt Theory](https://github.com/syuan-research/alt-theory). Alt Theory focuses on exploring questions, comparing directions, and carrying out research with AI agents; Alt Review stays close to concrete material: marking exact passages, regions, or messages, organizing observations into codes and cases, and keeping interpretations anchored to evidence. Local Alt Theory conversations can be imported directly into Alt Review, and Alt Review's side panel connects to Alt Theory (as well as Codex) while you work in a project.

## Download and launch

Alt Review is free, open-source desktop software for Windows x64 and macOS Apple Silicon. Node.js and npm are not required for the packaged app.

| Platform | Status |
|---|---|
| Windows x64 | **[Download latest release](https://github.com/syuan-research/alt-review/releases)** |
| macOS Apple Silicon | **[Download latest release](https://github.com/syuan-research/alt-review/releases)** |
| Linux, Intel Macs, and other architectures | Not currently supported |

For changes in the current release, see [CHANGELOG.md](CHANGELOG.md).

### Windows x64

1. Download `AltReview-0.4.0-win.zip` from the [GitHub Releases page](https://github.com/syuan-research/alt-review/releases).
2. Extract the complete `AltReview` folder. This is a portable folder you run directly, not an installer; if extraction fails due to Windows path limits, extract into a shorter path such as `D:\Apps\AltReview`.
3. Run `Alt Review.exe`.

The current beta is not code-signed. If Windows SmartScreen warns about an unrecognized app, verify the download came from this repository's Releases page (SHA-256 is recorded in `BUILD-INFO-win.txt`), then choose **More info → Run anyway**. For terminal and agent use, `alt-review.cmd` sits next to `Alt Review.exe`, and the bottom-left `•••` menu can install the Agent Skill.

### macOS (Apple Silicon)

1. Download `AltReview-0.4.0-mac.zip` from the [GitHub Releases page](https://github.com/syuan-research/alt-review/releases).
2. Unpack the complete `AltReview` folder in Downloads; it contains `Alt Review.app` and `Fix-Open.command`.
3. Right-click `Fix-Open.command`, choose **Open**, then confirm **Open**.
4. Open `Alt Review.app`. If macOS still blocks it, go to **System Settings → Privacy & Security → Open Anyway**, authenticate, and confirm **Open**. Move the app to Applications if desired.

Alternatively, run `xattr -dr com.apple.quarantine "$HOME/Downloads/AltReview/Alt Review.app"` in Terminal, replacing the path if needed. Use either step only for the ZIP downloaded from this repository's Releases page. Apple Silicon only; SHA-256 is recorded in `BUILD-INFO-mac.txt`.

To update later, close Alt Review, extract the new release into a fresh folder, and launch it. Projects and settings live outside the app folder and are preserved across updates.

## Roadmap

The items below are directional and carry no release date or delivery commitment:

- **Multimodal timeline analysis**: audio and video timelines for think-aloud, eye-tracking, and other process recordings, paired with vision-language model (VLM) assistance.
- **Additional traditional QDA analysis tools**: code co-occurrence and cross-source matrix views, plus multi-coder collaboration and inter-coder agreement workflows.
- **Broader local AI agent integration and reuse**: extend the built-in side panel and low-friction reading to more local agents (such as Claude Code and Gemini CLI), enable two-way transfer of bookmarks and annotations with Alt Theory, and make it easier to turn accumulated codebooks and Key Cases into reusable review skills or evaluation rubrics.
- **Expanded interchange and export**: import REFI-QDA `.qdpx` project packages and HTML files, plus batch export of coded excerpts.

## Local data and privacy

Projects live under `~/.alt-review/data` by default (configurable via `--data-dir`, `ALT_REVIEW_DATA_DIR`, or `alt-review config set data-dir <path>`). Codes, quotations, codings, memos, snapshots, reading rounds, and settings are stored as readable local files (YAML, JSON, JSONL, Markdown); the search index is a rebuildable local SQLite cache. Reading, annotation, and export run completely offline. When you connect to Alt Theory or Codex from the side panel, conversation history and model access remain under that agent's own settings and permissions.

## Build from source and scripting interface

For developers, automation scripts, or local desktop builds (requires Node.js 22.15+ and pnpm):

```bash
git clone https://github.com/syuan-research/alt-review.git
cd alt-review
pnpm install --frozen-lockfile
pnpm build
pnpm test
pnpm desktop
```

Alt Review also exposes a JSON-output CLI (`alt-review`) and a local HTTP API for scripted import, reading, batch annotation, staging, snapshots, search, and export; see [packages/cli/README.md](packages/cli/README.md) and [development/architecture/README.md](development/architecture/README.md). Build desktop ZIP archives with `pnpm build:desktop:win` on Windows or `pnpm build:desktop:mac` on macOS.

## Repository map

- `packages/core/` — project files, codebook, quotations, memos, snapshots, REFI-QDA, and export logic.
- `packages/adapters/` — import adapters for documents and local Alt Theory, Codex, Antigravity, and ZCode conversations.
- `packages/cli/` — command-line interface, local HTTP server, and local agent bridge.
- `packages/web/` — English and Chinese React workbench interface.
- `packages/desktop/` — Electron shell, local CLI wrapper, and Agent Skill installation.
- `skills/alt-review/` — companion Agent Skill for local AI agents.
- `scripts/release/` — install guides and `Fix-Open.command` shipped in release archives.
- `development/architecture/` — implemented architecture and behavior contracts.

## License

Alt Review is released under the Apache License 2.0. See [LICENSE](LICENSE).
