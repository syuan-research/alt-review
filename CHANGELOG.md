# Alt Review — Release Notes

**English** · [简体中文](CHANGELOG.zh-Hans.md) · [繁體中文（香港）](CHANGELOG.zh-Hant-HK.md)

Release notes for public releases of Alt Review.

## v0.4.0 — 2026-12-20

This is the first public beta of Alt Review, a free and open-source desktop workbench for close review and qualitative coding. It provides the main workflow: reading and marking up source material, organizing codes and evidence, and working with local AI agents such as Alt Theory and Codex on the same project files.

### Desktop workbench

- Alt Review is distributed as a ZIP archive for Windows x64 and macOS Apple Silicon: extract it and run the app; there is no installer.
- The interface can be switched between English and Chinese.
- Projects are stored as ordinary readable files in a local data folder. The sources you add (documents or conversations), your annotations, and your analysis notes (memos) stay separate from the original files.

### Reading and annotation

- PDFs open either as original pages or in a Reflow view that wraps text to fit the window. Selecting text in either view marks the same source.
- You can mark a region on a figure, table, or scanned page. A region can be copied as an image or together with its source, and copied as text when the page has a text layer.
- Word documents, Markdown, plain text, and local conversations from Alt Theory, Codex, Antigravity, and ZCode can be imported into the same project.
- An update check reports when an original file or conversation has changed.
- A marked passage (a quotation) can carry several independent annotations, and it can be split into parts.
- When an original file is revised, or an older PDF is re-extracted so its text reads in the correct order, annotations can move to a new version while the old material stays available.

### Codes and analysis

- Codes form a hierarchy with colors and Code Memos, which are short working notes attached to each code.
- You can group, compare, and merge codes on a free canvas or in a side-by-side layout; a merged code can be undone later.
- Each code can keep typical, atypical, and close-but-not-quite Key Cases as reference examples.
- The Analysis Sheet collects annotated segments across sources in a segments table, a per-source view, and a single-code focus view.
- You can name each reading round to record which material has been reviewed, deferred, or set aside.
- Analytical memos are Markdown files that link back to the quotations they discuss.
- Snapshots save annotations, memos, and Key Cases for comparison or restore, with a safety backup taken before a restore or import.

### Local agents and interchange

- A side panel in the desktop app connects to local Alt Theory and Codex conversations, and you can attach the selected source, message, or quotation as evidence for a reply.
- Suggestions for codes from an agent wait in a review list called Staging until you approve them, move them to another code, or dismiss them.
- Alt Review includes an alt-review command for the terminal and an Agent Skill, an instruction file that teaches a coding agent (an AI assistant that works with local files and runs commands) to use the command in a project. The bottom-left ••• menu shows whether they are installed and installs or updates them.
- The command wrapper is placed in ~/.local/bin (on Windows, %USERPROFILE%\.local\bin). The Agent Skill is installed in ~/.agents/skills/alt-review and in the skill folders of Claude Code, Codex, and Gemini CLI when those folders already exist; a skill folder that links to another location is left untouched.
- Codebooks can be imported and exported as REFI-QDA .qdc files, the interchange standard used by qualitative analysis software, and projects can be exported as .qdpx project packages that include marked PDF regions.
- A project or a code selection can also be exported as a single offline HTML file with links between memos and quotations.
