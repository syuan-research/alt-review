import { useEffect } from "react";

// The browser fills the entire line during a drag. Use the same text rectangles
// as the saved overlay so moving focus to the note editor preserves the ink.
export function useSelectionPreview(enabled: boolean) {
  useEffect(() => {
    if (!enabled) return;
    const preview = document.createElement("div");
    preview.className = "selection-preview";
    preview.setAttribute("aria-hidden", "true");
    document.body.appendChild(preview);
    let frame = 0;
    function clear() {
      cancelAnimationFrame(frame);
      preview.replaceChildren();
      document.body.classList.remove("previewing-text");
    }
    function paint() {
      clear();
      const selection = window.getSelection();
      const node = selection?.anchorNode;
      const container = node?.parentElement?.closest(".stage-scroll, .dual-pane-scroll, .pdf-scroll-stage");
      if (!container || !selection?.rangeCount || selection.isCollapsed || !container.contains(selection.focusNode)) return;
      if (node?.parentElement?.closest("input,textarea,[contenteditable],button")) return;
      const range = selection.getRangeAt(0);
      const root = range.commonAncestorContainer;
      const bounds = container.getBoundingClientRect();
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
        acceptNode: n => range.intersectsNode(n) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT,
      });
      const part = document.createRange();
      let current = root.nodeType === Node.TEXT_NODE ? root : walker.nextNode();
      while (current) {
        if (current.textContent?.trim() &&
            !current.parentElement?.closest("button, .pdf-page-overlay, .inline-code-badge")) {
          part.selectNodeContents(current);
          if (current === range.startContainer) part.setStart(current, range.startOffset);
          if (current === range.endContainer) part.setEnd(current, range.endOffset);
          for (const rect of part.getClientRects()) {
            const left = Math.max(rect.left, bounds.left), top = Math.max(rect.top, bounds.top);
            const width = Math.min(rect.right, bounds.right) - left;
            const height = Math.min(rect.bottom, bounds.bottom) - top;
            if (width <= 0 || height <= 0) continue;
            const mark = document.createElement("i");
            Object.assign(mark.style, {left:left+"px", top:top+"px", width:width+"px", height:height+"px"});
            preview.appendChild(mark);
          }
        }
        current = walker.nextNode();
      }
      document.body.classList.toggle("previewing-text", preview.childElementCount > 0);
    }
    function update() {
      if (!preview.childElementCount && window.getSelection()?.isCollapsed) return;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(paint);
    }
    document.addEventListener("selectionchange", update);
    document.addEventListener("scroll", update, true);
    window.addEventListener("mouseup", clear);
    return () => {
      document.removeEventListener("selectionchange", update);
      document.removeEventListener("scroll", update, true);
      window.removeEventListener("mouseup", clear);
      clear();
      preview.remove();
    };
  }, [enabled]);
}
