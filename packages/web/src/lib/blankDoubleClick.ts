/**
 * Alt Theory-style blocker-list blank-double-click guard (`lib/blankDoubleClick.ts`).
 * Instead of fragile container whitelists, any non-interactive blank area inside a panel
 * can be double-clicked to fold it, while interactive controls and readable text surfaces
 * are explicitly excluded. Also clears Chrome's accidental nearest-word selection.
 */
const BLANK_DOUBLE_CLICK_BLOCKERS = [
  "button",
  "input",
  "textarea",
  "select",
  "a",
  "label",
  "summary",
  "[role='button']",
  "[role='tab']",
  "[role='menuitem']",
  "[contenteditable='true']",
  ".f-row",
  ".wc-note",
  ".eg-row",
  ".inline-panel-box",
  ".agent-msg",
  ".agent-md",
  ".agent-approval-box",
  ".agent-composer",
  ".memo-body-scroll",
  ".code-filter-chip",
  ".ctx-menu",
  ".agent-ctx-menu",
  ".src-group-head",
].join(", ");

export function isBlankDoubleClick(e: React.MouseEvent): boolean {
  const target = e.target as HTMLElement | null;
  if (!target) return false;
  if (target.closest(BLANK_DOUBLE_CLICK_BLOCKERS)) return false;
  // Clear Chrome's accidental nearest-word selection caused by double-clicking blank space
  window.getSelection()?.removeAllRanges();
  return true;
}
