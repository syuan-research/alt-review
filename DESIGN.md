# DESIGN.md — Alt Review Visual & Architectural Design System (v0.5.0 / WP-4b)

> **Status:** Production visual system (`packages/web/src/styles/wp4b-visual.css` layered over `styles.css`, aligned with `packages/core/src/export-html.ts`).  
> **Aesthetic Direction:** **Precision Drafting & Architectural Registration** — warm-neutral low-chroma stone surfaces, crisp `1px` hairlines, `0px` architectural corners, monospace tabular metadata `[N]`, single-layer active controls, and restrained hover-only gradient-fading L-corner registration marks.

## 1. Visual Hierarchy, Surface Planes & Layout Invariants

- **Zero permanent top bar:** Full-height shell (`100vh`) with a persistent `44px` far-left `ActivitySpine`, collapsible side rails (`LeftSourceNav`, `LeftCodeTree`, `RightRail`), edge resize-and-fold handles collapsing to `28px` vertical strips, `0px` top bar for Markdown/conversation reading, and a collapsible `36px` `PdfSlimBar` mounted only for PDF sources (tracking viewport page separately from `320px` prefetch).
- **Unbroken `36px` Top Datum Line:** All top-level panel headers (`.left-col-1` first `.mod-head`, `.left-col-2` first `.mod-head`, `.pdf-slim-bar`, `.right-tabs`, `.sheet-head`, `.sg-tools`, `.org-header`, `.dual-reader-toolbar`, `.memo-list-head`) lock to a single horizontal `36px` architectural datum line across the viewport.
- **No Gray/White Chrome Zebra Striping:** Stacked control bands at the top of any workspace (toolbar → filter/hint bar → table header / formatting bar) share one continuous `--panel-soft` surface separated only by `1px` hairlines (`--hairline-soft` internally, `--hairline` at the boundary to the content plane). Never alternate gray → white → gray strips above the main reading or data canvas.
- **44px `ActivitySpine`:** Light warm-gray architectural ground (`--panel`) with **one** solid near-black `0px` active square block (`--steel` / `--on-primary`), top-aligned (`Project` switcher → hairline separator → 4 peer workspaces: `Reader`, `Sheet`, `Organize`, `Memo`) and utility actions anchored at the bottom (`margin-top: auto`).
- **Semantic Component Grammar (Consistent Across All Workspaces):**
  1. **Color Discipline:** Code color appears **only** in calibrated `7px` parent / `6px` child `1px`-framed square swatches and text highlights — never as decorative top/left card stripes (`.org-card-bar`, `.org-detail-stripe` removed).
  2. **Pure Lists** (`LeftSourceNav`, Chapter Outline, `LeftCodeTree`, Analysis Sheet `.sg-facets`, Memo `.memo-list-item`, Code Organizer `.org-tree-row`): `--panel` warm-gray ground, `10.5px` muted section headers, **borderless flat `--surface` (pure white in light mode) band** when selected/active, bracketed tabular monospace `[N]` counts, zero L-corners or left color stripes. On `LeftCodeTree`, a continuous left hairline spine terminates cleanly at the center of the last row with zero dangling tail.
  3. **Drafting-Plate Cards** (`.wc-note`, `.org-card`, `.code-detail-card`, `.evidence-chip`): `--surface` plate, `0px` corners, quiet `1px solid var(--hairline-soft)` resting border, hover/active = ultra-fine `11px` **gradient-fading L-corner registration marks** (darkest at vertex, fading linearly to transparent along both arms; also subtle statically on `.seg-popover` and `.modal-card`). **Strictly forbidden** on central PDF pages, figures, images, or reading canvases.
  4. **Standalone Controls & Switches** (`当前段 | 全文`, `原页 | 重排`, `目录 | 页码`, `表格 | 对照`, `自由画布 | 多选对照`, `.tb-btn`, `.pdf-slim-btn`): Single-layer `0px` `--surface` active box with `1px solid var(--hairline-strong)` and zero outer double container border.
- **Code Organizer (`CodeOrganizeWorkbench`):**
  - High-density single-row `176×30px` tiles (`swatch + name + [count]`) with a full `0px` hover tooltip card displaying full name, parent, complete Code Memo / Definition, and interaction hints.
  - Smooth directional cubic Bézier parent–child connectors with subtle child-anchor dots.
  - Frequency-ordered header: left = title, primary `+ 新建编码`, search, `自动排布`, `Code Memo` drawer toggle (right inspector drawer closed by default); right = zoom (`35%–160%`, `Ctrl/Cmd + Wheel`, click `%` to Fit/Reset), low-frequency mode switch, and `?` shortcut tooltip.
  - Zero-popup direct drag-drop: drop onto another code = reparent immediately (undoable via `Ctrl+Z`); hold `Alt` + drop = merge confirmation; live floating drop-intent badge above target card.
- **Key Cases (`[data-is-exemplar="true"]`):** Restrained warm-sand paper plate (`--exemplar-bg` / `--exemplar-border`) with a `2px` left ink registration bar.
- **Vertical-by-Default Shared Coding Popover (`SegmentEditor`):** Compact vertical stack (`min(332px, calc(100vw - 16px))`) with click-outside dismissal, global `Escape`, and `×` close button to minimize horizontal occlusion of reading text.
- **Inline Evidence Chips in Memo WYSIWYG:** `[[quote:<qid>]]` tokens render visually as clickable monospace chips inside TipTap without mutating underlying Markdown syntax.
- **Offline HTML Export (`packages/core/src/export-html.ts`):** Aligned with the same neutral palette, `0px` corners, `--fs-reading: 14px`, warm-sand Key Cases, and `@media (prefers-color-scheme: dark)` support.
- **AI Layer Zero-Footprint When OFF:** When AI suggestions are disabled, render zero AI placeholders, badges, or empty rails.
- **Zero Blocking Browser Dialogs:** Never use `window.prompt`, `window.confirm`, or `window.alert`.

## 2. Semantic Token Contract (Light + Dark Mode Ready)

All component rules in `wp4b-visual.css` and `export-html.ts` reference semantic tokens (zero hardcoded hex inside component rules). Switching `html[data-theme="dark"]` flips the entire palette cleanly.

### Neutral Surfaces & Text
| Token | Light (`:root`) | Dark (`html[data-theme="dark"]`) | Role |
| :--- | :--- | :--- | :--- |
| `--canvas` | `#f8f8f7` | `#141413` | Main reading stage & canvas ground |
| `--panel` | `#f2f2f0` | `#191918` | Far-left `ActivitySpine` & collapsible rails |
| `--panel-soft` | `#f5f5f3` | `#1d1d1b` | Unified top control plane, headers, toolbars |
| `--surface` | `#ffffff` | `#21211f` | Active plates, selected list bands, table body, popovers |
| `--ink` / `--ink-soft` | `#141413` / `#2c2c2a` | `#ededeb` / `#d4d4cf` | Primary headings & reading prose |
| `--text-2` / `--text-3` | `#565652` / `#868680` | `#a2a29b` / `#73736d` | Secondary labels, muted hints, metadata |
| `--hairline` / `--hairline-soft` / `--hairline-strong` | `#e2e2df` / `#ecece9` / `#cacac5` | `#2d2d2a` / `#242422` / `#3f3f3a` | Structural `1px` dividers & control borders |
| `--steel` / `--on-primary` | `#181817` / `#ffffff` | `#ededeb` / `#141413` | Solid primary action & active spine block |
| `--exemplar-bg` / `--exemplar-border` | `#f8f4eb` / `#ddd3bd` | `#242018` / `#4a3f28` | Key Case warm-sand emphasis plate |

### Configurable Primary Reading Typography (`--fs-reading`)
- **Master Reading Token:** `--fs-reading: 14px` (configurable in Settings up/down without breaking `36px` UI chrome).
- **Bound Prose Surfaces:** Reading stream (`.t-body`), Memo WYSIWYG/Markdown (`.ProseMirror`), Analysis Sheet passages (`.sg-text`, `.sg-review .sg-text`), and margin notes (`.wc-memo`, scaled proportionally).
- **UI & Technical Metadata:** `--font-ui` (Inter / system sans / PingFang SC / Noto Sans SC) for interface; `--font-mono` (JetBrains Mono / Fira Code / monospace) with `font-variant-numeric: tabular-nums` for bracketed counts `[12]`, page numbers `p.1`, shortcuts `<kbd>`, and inline `[[quote:<qid>]]` chips.

## 3. Micro-Feedback (`delight`) & Performance Guardrails (Mandatory)

1. **Deliberate-action tactile feedback only:** Apply `scale(0.985)` press detents only to deliberate primary/toolbar buttons and `140ms` reveal animations only to popovers, modals, and toasts (all disabled under `prefers-reduced-motion: reduce`).
2. **Never add global `button { transition: ... }`** across dense lists, rails, DSH strips, or tick bars.
3. **Never use `CSS.highlights` (Custom Highlight API)** for persistent annotations; use pure React `<mark>` slicing.
4. **Keep `TurnRow` `React.memo` effective:** Pass precomputed `Map` slices and stable `useCallback` handlers.
5. **Keep `.turn-row` offscreen paint skipped** via `content-visibility: auto; contain-intrinsic-size: auto 120px;`.
