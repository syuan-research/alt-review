# DESIGN.md — Alt Review v0.1 Neutral Consistency Baseline (Temporary)

> **Status:** Temporary neutral consistency baseline (`packages/web/src/styles.css`), updated for the `ActivitySpine` + `PdfSlimBar` shell layout.  
> **Scope boundary:** This file prevents CSS/token/typography drift and locks rendering performance guardrails until a dedicated visual redesign round replaces the aesthetic styling cleanly.

## 1. Visual Hierarchy & Layout Invariants

- **Zero permanent top bar:** Full-height shell (`100vh`) with a persistent `44px` far-left `ActivitySpine`, collapsible side rails (left col 1: Sources + Turn Outline; left col 2: Code Tree; right col: Margin / Criteria / Staging / Memo / Agent), edge resize-and-fold handles collapsing to `28px` vertical strips, `0px` top bar for Markdown/conversation reading, and a collapsible `32px` icon-first `PdfSlimBar` mounted only for PDF sources.
- **Flat prose reading stream:** No nested cards inside the main transcript stream. Keep content readable on `--canvas` (`#f8f8f9`); distinguish user turns with `--user-ground` (`#f1f1f3`) and focused turn with a subtle local cue (never heavy full-block dark highlight that fights user/assistant role distinction).
- **Strict left alignment & right-aligned telemetry:** Role labels (`用户 #1`, `助手 #2`) and prose share the exact same x-axis (multi-select checkbox sits in the left gutter); duration/token telemetry (`9.2s · 185 tok`) aligns on the right.
- **AI layer zero-footprint when OFF:** When AI suggestions are disabled, render zero AI placeholders, badges, or empty rails. When enabled, use muted pale blue (`--ai-ground: #eff4fa`, `--ai-border: #d7e3f0`, `--ai-ink: #35567b`) with no dashed vertical bar and no redundant internal IDs.
- **Zero blocking browser dialogs:** Never use `window.prompt`, `window.confirm`, or `window.alert`. All creation, code resolution, noise dismissal, snapshot actions, and working-doc config use lightweight inline/anchored popovers.

## 2. Token Contract (`packages/web/src/styles.css` `:root`)

All colors and font sizes outside `:root` must reference CSS custom properties (no stray hardcoded hex colors or fractional ad-hoc font sizes).

### Neutral Surfaces & Text
| Token | Value | Role |
| :--- | :--- | :--- |
| `--ink` / `--ink-soft` | `#1f1e1a` / `#2a2823` | Primary reading prose & headings |
| `--text-2` / `--text-3` | `#595752` / `#8a877f` | Secondary labels, telemetry, muted hints |
| `--canvas` | `#f8f8f9` | Main reading stage background |
| `--user-ground` | `#f1f1f3` | User message subtle tinted background |
| `--panel` / `--panel-soft` | `#ebebec` / `#f2f2f3` | Side rails & nested quiet form panels |
| `--surface` | `#ffffff` | Popovers, inputs, active tabs, note cards |
| `--hairline` / `--hairline-soft` / `--hairline-strong` | `#d9d9dc` / `#e6e6e8` / `#d4d4d8` | Structural dividers & borders |
| `--hover` / `--hover-soft` / `--active-row` | `#e4e4e7` / `#e7e7ea` / `#dfdfe2` | Row hover & active states |
| `--pill-bar` / `--muted-tick` / `--muted-tick-hover` | `#c2c1c5` / `#c5c5c9` / `#9b9a9f` | Fold handle & scrub-rail neutral ticks |

### Semantic & Code Accents
| Token | Value | Role |
| :--- | :--- | :--- |
| `--steel` / `--steel-hover` / `--steel-active` / `--steel-soft` | `#466a94` / `#3a5a7f` / `#31537a` / `rgba(70,106,148,0.10)` | Primary interactive accent |
| `--ai-ground` / `--ai-border` / `--ai-ink` | `#eff4fa` / `#d7e3f0` / `#35567b` | AI suggestion cards & active AI pill |
| `--hl-bg` / `--hl-line` / `--pending-hl` | `rgba(184,134,42,0.17)` / `#b8862a` / `rgba(70,106,148,0.24)` | Confirmed text-span `<mark>` & pending selection |
| `--c-red` / `--c-ochre` / `--c-green` / `--c-teal` / `--c-plum` / `--c-blue` | `#a84a42` / `#a87a28` / `#3f7d52` / `#3a7a75` / `#6e5688` / `#466a94` | Muted QDA code palette |

### 6-Step Typography Scale & Spacing Rhythm
- **Font families:** `--font-ui` (system sans + PingFang SC / Microsoft YaHei), `--font-mono` (system monospace for telemetry, IDs, and tool `<pre>`).
- **Type scale:** `--fs-xs` (`11px`, badges/micro-buttons/telemetry), `--fs-sm` (`12px`, rail items/notes/popovers), `--fs-base` (`13.5px`, primary reading prose, `line-height: 1.62`), `--fs-md` (`15px`, markdown subheadings), `--fs-lg` (`17px`, markdown H1/H2), `--fs-xl` (`19px`, document title).
- **Spacing scale:** `--sp-1` (`4px`) through `--sp-6` (`24px`).

## 3. Frontend Performance Guardrails (Mandatory)

1. **Never use `CSS.highlights` (Custom Highlight API)** for persistent annotations (known 50–100x full-document repaint regression); use pure React `<mark>` slicing.
2. **Never add global `button { transition: ... }`** across dense lists, rails, DSH strips, or tick bars. Animate `transform`/`opacity` only where genuinely needed.
3. **Keep `TurnRow` `React.memo` effective:** Never pass newly allocated `.filter()` arrays or inline arrow callbacks per turn in `App.tsx`; pass precomputed `Map` slices and stable `useCallback` handlers.
4. **Keep `.turn-row` offscreen paint skipped** via `content-visibility: auto; contain-intrinsic-size: auto 120px;`, and mount collapsed thinking/tool bodies on demand only (long `tool_result` rendered in plain scrollable `<pre>`, full content fetched via `/blocks/:blockId`).
