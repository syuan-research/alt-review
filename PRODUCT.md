# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

- Social science researchers conducting qualitative data analysis (QDA), close reading, literature synthesis, or reviewing local AI agent sessions.
- Educators and academic advisors marking up student drafts, manuscripts, or peer reviews to build recurring feedback criteria.
- Bilingual (English and Chinese) desktop users ranging from non-technical humanities/social-science scholars using the portable Electron app to advanced users integrating local CLI coding agents.

## Product Purpose

Alt Review is a free, open-source (Apache-2.0) local desktop workbench that turns everyday margin comments, reading highlights, PDF figure/table region marks, and personal notes into structured, source-anchored synthesis and qualitative data analysis (QDA). Success means users can read long documents and conversations comfortably at high frequency, organize scattered observations across files into a codebook, Key Cases, and analytical memos without leaving their reading flow, and collaborate with their own local AI agents grounded in those exact anchored passages and personal criteria.

## Positioning

Alt Review unifies everyday close-reading annotation, lightweight formal QDA (hierarchical codebooks, Key Cases, free-canvas Code Organizer, Analysis Sheet, analytical memos, reading rounds, snapshots, and REFI-QDA `.qdc`/`.qdpx` interchange), and CLI-first local AI agent collaboration in one offline-first plain-file workspace. Source files are never modified; project state lives in readable local files (YAML, JSON, JSONL, Markdown) with a rebuildable local SQLite search index; revised drafts or re-extracted PDFs migrate existing annotations non-destructively via snapshots; and external agents propose into append-only Staging without overwriting human coding.

## Operating Context

- Extended desktop reading and cross-source synthesis across PDFs (original-page view with figure/table region selection and Reflow view), Word documents, Markdown, plain text, and local AI transcripts (Alt Theory, Codex, Antigravity, ZCode).
- Multi-view workbench comprising Reading (single and dual-trace), Analysis Sheet (segments table, per-source, single-code focus), Code Organizer (free canvas and side-by-side layout), and Analytical Memos (WYSIWYG and Markdown source), plus an optional right-side local Agent bridge (Alt Theory / Codex) and Staging review rail.
- Fully offline reading, coding, and single-file interactive HTML export for sharing with collaborators.

## Capabilities and Constraints

- **Languages:** Full English and Chinese (`en` / `zh`) UI switching.
- **Navigation and shell invariants:** Zero permanent top bar for Markdown/conversation reading; persistent `44px` far-left `ActivitySpine`; collapsible side rails (`LeftSourceNav`, `LeftCodeTree`, `RightRail`); collapsible `32px` icon-first `PdfSlimBar` mounted only for PDF sources; zero blocking browser dialogs (`window.prompt`, `window.confirm`, `window.alert`).
- **AI layer zero-footprint when off:** When AI suggestions are disabled, render zero AI placeholders, badges, or empty rails.
- **Performance guardrails:** Never use `CSS.highlights` for persistent annotations (use React `<mark>` slicing); never attach global `button { transition: ... }` to dense lists, rails, or tick bars; preserve `TurnRow` `React.memo` stability and `.turn-row` `content-visibility: auto`.
- **Scope boundary:** Visual redesign covers the main workbench (`packages/web`) and aligns the single-file offline HTML export (`packages/core/src/export-html.ts`). Keep Alt Review general across projects—never hardcode personal dataset paths or private taxonomies.

## Brand Commitments

- Public name: **Alt Review** (Apache-2.0 companion to Alt Theory).
- Do not default to Alt Theory's visual identity; Alt Review's aesthetic is open and independent.
- Binding anti-references to avoid: stereotypical "academic = warm cream/yellowed paper", stark dead-white with flat dead-gray, heavy rigid box borders, high-saturation rainbow strips, excessive pill/badge clutter, generic corporate office-suite feel, and noisy developer-debugger aesthetics.

## Evidence on Hand

- Public `v0.4.0` pre-release on GitHub (`syuan-research/alt-review`) for Windows x64 and macOS Apple Silicon, with trilingual `README` and `CHANGELOG`.
- Reusable CC-BY 3.0 open-access PDF demonstration fixture (`mobility-public-space-demo`) for live UI calibration and screenshots.
- Absence to respect: Do not fabricate user testimonials, commercial claims, or unshipped roadmap features (such as multimodal audio/video timelines or `.qdpx` import).

## Product Principles

1. **Reading first, structure without friction:** Annotation, coding, and memo writing serve close reading rather than interrupting it with heavy dialogs or permanent chrome.
2. **Evidence stays anchored and untouched:** Every code, Key Case, memo, and agent suggestion traces back to an exact source location while original files remain unaltered.
3. **One unified workflow, not two bolted-on modes:** Everyday margin review, QDA organization, and local agent assistance operate on the same plain-file primitives.
4. **Human agency over AI output:** Local agents read via CLI and stage proposals separately; the researcher always approves, reassigns, or dismisses.
