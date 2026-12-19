import { translate, useI18n } from "../i18n/index.js";
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { marked } from "marked";
import { getDesktopBridge } from "../desktop.js";
import { detectInlineFilePath, parseAgentLink, selectionMarkdown, type AgentContentLink } from "../lib/contentLinks.js";

marked.setOptions({
  breaks: true,
  gfm: true,
});

function escapeHtml(value: string): string {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function sanitizeAndEnhanceHtml(html: string): string {
  const template = document.createElement("template");
  template.innerHTML = html;

  template.content.querySelectorAll("*").forEach((node) => {
    const tag = node.tagName;
    if (tag === "SCRIPT" || tag === "STYLE" || tag === "IFRAME" || tag === "OBJECT" || tag === "EMBED") {
      node.remove();
      return;
    }
    if (tag === "A") {
      const href = node.getAttribute("href") || "";
      const link = parseAgentLink(href);
      if (!link) {
        node.removeAttribute("href");
      } else {
        node.setAttribute("data-link-kind", link.kind);
        if (link.kind === "web") {
          node.setAttribute("target", "_blank");
        } else {
          node.removeAttribute("target");
        }
        node.setAttribute("rel", "noreferrer noopener");
        if (link.kind === "file") {
          node.setAttribute("title", translate("k0192", { v0: link.address }));
        }
      }
    }
    for (const attr of [...node.attributes]) {
      if (/^on/i.test(attr.name) || attr.name === "style") {
        node.removeAttribute(attr.name);
      }
    }
  });

  // Wrap tables so wide GFM tables scroll cleanly inside the narrow right rail
  template.content.querySelectorAll("table").forEach((table) => {
    if (table.parentElement?.classList.contains("agent-md-table-wrap")) return;
    const wrap = document.createElement("div");
    wrap.className = "agent-md-table-wrap";
    table.parentNode?.insertBefore(wrap, table);
    wrap.appendChild(table);
  });

  // Wrap fenced <pre><code> with language label + 1-click Copy button
  template.content.querySelectorAll("pre").forEach((pre) => {
    if (pre.parentElement?.classList.contains("agent-md-code-block")) return;
    const code = pre.querySelector("code");
    const langMatch = code?.className.match(/language-([^\s]+)/);
    const lang = langMatch ? langMatch[1] : "";
    const wrap = document.createElement("div");
    wrap.className = "agent-md-code-block";
    const head = document.createElement("div");
    head.className = "agent-md-code-head";
    const langSpan = document.createElement("span");
    langSpan.className = "agent-md-code-lang";
    langSpan.textContent = lang || "code";
    const copyBtn = document.createElement("button");
    copyBtn.type = "button";
    copyBtn.className = "agent-md-code-copy";
    copyBtn.setAttribute("data-copy-code", "1");
    copyBtn.textContent = translate("k0193");
    head.append(langSpan, copyBtn);
    pre.parentNode?.insertBefore(wrap, pre);
    wrap.append(head, pre);
  });

  // Annotate inline <code> containing absolute local paths so right-click menu works on them too
  template.content.querySelectorAll("code").forEach((codeEl) => {
    if (codeEl.closest("pre") || codeEl.closest("a")) return;
    const detected = detectInlineFilePath(codeEl.textContent ?? "");
    if (detected) {
      codeEl.setAttribute("data-file-path", detected);
      codeEl.classList.add("agent-file-code");
      codeEl.setAttribute("title", translate("k0194", { v0: detected }));
    }
  });

  return template.innerHTML;
}

function renderAgentMarkdown(text: string): string {
  const renderer = new marked.Renderer();
  renderer.html = ({ text: raw }) => escapeHtml(raw);
  const rawHtml = marked.parse(text, { renderer }) as string;
  return sanitizeAndEnhanceHtml(rawHtml);
}

/**
 * Split on blank lines so finished blocks stay DOM-frozen during streaming
 * (preventing flicker and preserving user text selection).
 */
function splitFinishedAndTail(text: string): { finished: string; tail: string } {
  const cut = text.lastIndexOf("\n\n");
  if (cut < 0) return { finished: "", tail: text };
  return { finished: text.slice(0, cut + 2), tail: text.slice(cut + 2) };
}

interface CtxMenuItem {
  label: string;
  onSelect: () => void;
  separatorBefore?: boolean;
}

interface CtxMenuState {
  x: number;
  y: number;
  items: CtxMenuItem[];
}

export interface AgentMarkdownProps {
  text: string;
  streaming?: boolean;
  onToast: (msg: string) => void;
}

export const AgentMarkdown: React.FC<AgentMarkdownProps> = React.memo(
  ({ text, streaming = false, onToast }) => {
  const { t: __t } = useI18n();
    const finishedRef = useRef<HTMLDivElement | null>(null);
    const tailRef = useRef<HTMLDivElement | null>(null);
    const frozenFinishedRef = useRef("");
    const menuRef = useRef<HTMLDivElement | null>(null);
    const [ctxMenu, setCtxMenu] = useState<CtxMenuState | null>(null);

    useLayoutEffect(() => {
      if (!streaming) {
        frozenFinishedRef.current = "";
        return;
      }
      const finishedEl = finishedRef.current;
      const tailEl = tailRef.current;
      if (!finishedEl || !tailEl) return;
      const { finished, tail } = splitFinishedAndTail(text);
      if (finished !== frozenFinishedRef.current) {
        frozenFinishedRef.current = finished;
        finishedEl.innerHTML = finished ? renderAgentMarkdown(finished) : "";
      }
      tailEl.innerHTML = tail ? renderAgentMarkdown(tail) : "";
    }, [text, streaming]);

    const settledHtml = useMemo(
      () => (streaming ? "" : renderAgentMarkdown(text)),
      [text, streaming],
    );
    const innerHtml = useMemo(() => ({ __html: settledHtml }), [settledHtml]);

    useEffect(() => {
      if (!ctxMenu) return;
      const onDown = (e: MouseEvent) => {
        if (!menuRef.current?.contains(e.target as Node)) setCtxMenu(null);
      };
      const onKey = (e: KeyboardEvent) => {
        if (e.key === "Escape") setCtxMenu(null);
      };
      const onScroll = () => setCtxMenu(null);
      document.addEventListener("mousedown", onDown);
      document.addEventListener("keydown", onKey);
      window.addEventListener("scroll", onScroll, true);
      return () => {
        document.removeEventListener("mousedown", onDown);
        document.removeEventListener("keydown", onKey);
        window.removeEventListener("scroll", onScroll, true);
      };
    }, [ctxMenu]);

    const copyText = useCallback(
      async (val: string, label: string) => {
        try {
          await navigator.clipboard.writeText(val);
          onToast(__t("k0195", { v0: label }));
        } catch {
          onToast(__t("k0196"));
        }
      },
      [onToast],
    );

    const openLink = useCallback(
      async (link: AgentContentLink) => {
        const bridge = getDesktopBridge();
        if (link.kind === "anchor") return;
        if (link.kind === "web") {
          if (bridge) {
            await bridge.openExternal(link.address);
          } else {
            window.open(link.address, "_blank", "noopener,noreferrer");
          }
          return;
        }
        if (!bridge?.openPath) {
          await copyText(link.address, __t("k0197"));
          return;
        }
        const res = await bridge.openPath(link.address);
        if (res.revealedOnly && res.error) {
          onToast(res.error);
        } else if (!res.ok) {
          onToast(__t("k0198", { v0: res.error ?? link.address }));
        }
      },
      [copyText, onToast],
    );

    const openInEditor = useCallback(
      async (filePath: string) => {
        const bridge = getDesktopBridge();
        if (!bridge?.openInEditor) {
          await copyText(filePath, __t("k0199"));
          return;
        }
        const res = await bridge.openInEditor(filePath);
        if (!res.ok) {
          onToast(__t("k0200", { v0: res.error ?? filePath }));
        }
      },
      [copyText, onToast],
    );

    const revealInExplorer = useCallback(
      async (filePath: string) => {
        const bridge = getDesktopBridge();
        if (!bridge?.revealPath) {
          await copyText(filePath, __t("k0201"));
          return;
        }
        const ok = await bridge.revealPath(filePath);
        if (!ok) onToast(__t("k0202"));
      },
      [copyText, onToast],
    );

    const handleClick = useCallback(
      (e: React.MouseEvent<HTMLDivElement>) => {
        const target = e.target as HTMLElement;
        // 1-click Copy button on fenced code blocks
        const copyBtn = target.closest<HTMLButtonElement>("button[data-copy-code]");
        if (copyBtn) {
          e.preventDefault();
          const codeEl = copyBtn.closest(".agent-md-code-block")?.querySelector("pre code");
          const codeText = codeEl?.textContent ?? "";
          void copyText(codeText, __t("k0203"));
          const prev = copyBtn.textContent;
          copyBtn.textContent = __t("k0204");
          window.setTimeout(() => {
            if (copyBtn.isConnected) copyBtn.textContent = prev || __t("k0193");
          }, 1200);
          return;
        }

        const anchor = target.closest<HTMLAnchorElement>("a[href]");
        const href = anchor?.getAttribute("href");
        if (!href) return;
        const link = parseAgentLink(href);
        if (!link || link.kind === "anchor") return;
        e.preventDefault();
        void openLink(link);
      },
      [copyText, openLink],
    );

    const handleAuxClick = useCallback(
      (e: React.MouseEvent<HTMLDivElement>) => {
        if (e.button !== 1) return;
        const anchor = (e.target as HTMLElement).closest<HTMLAnchorElement>("a[href]");
        const href = anchor?.getAttribute("href");
        if (!href) return;
        const link = parseAgentLink(href);
        if (link?.kind === "file") {
          e.preventDefault();
          void openLink(link);
        }
      },
      [openLink],
    );

    const handleContextMenu = useCallback(
      (e: React.MouseEvent<HTMLDivElement>) => {
        const target = e.target as HTMLElement;
        const anchor = target.closest<HTMLAnchorElement>("a[href]");
        const fileCode = !anchor ? target.closest<HTMLElement>("code[data-file-path]") : null;

        let items: CtxMenuItem[] | null = null;
        if (anchor) {
          const href = anchor.getAttribute("href") ?? "";
          const link = parseAgentLink(href);
          if (!link || link.kind === "anchor") return;
          if (link.kind === "file") {
            items = [
              { label: __t("k0205"), onSelect: () => void openLink(link) },
              { label: __t("k0206"), onSelect: () => void openInEditor(link.address) },
              { label: __t("k0207"), onSelect: () => void revealInExplorer(link.address) },
              { label: __t("k0208"), separatorBefore: true, onSelect: () => void copyText(link.address, __t("k0209")) },
              ...(href !== link.address
                ? [{ label: __t("k0210"), onSelect: () => void copyText(href, __t("k0211")) }]
                : []),
            ];
          } else {
            items = [
              { label: __t("k0212"), onSelect: () => void openLink(link) },
              { label: __t("k0213"), onSelect: () => void copyText(link.address, __t("k0211")) },
            ];
          }
        } else if (fileCode) {
          const filePath = fileCode.getAttribute("data-file-path");
          if (!filePath) return;
          items = [
            { label: __t("k0205"), onSelect: () => void openLink({ kind: "file", address: filePath }) },
            { label: __t("k0206"), onSelect: () => void openInEditor(filePath) },
            { label: __t("k0207"), onSelect: () => void revealInExplorer(filePath) },
            { label: __t("k0208"), separatorBefore: true, onSelect: () => void copyText(filePath, __t("k0209")) },
          ];
        } else {
          const selText = window.getSelection()?.toString() ?? "";
          items = [
            ...(selText ? [{ label: __t("k0214"), onSelect: () => void copyText(selText, __t("k0215")) }] : []),
            { label: __t("k0216"), onSelect: () => void copyText(text, __t("k0217")) },
          ];
        }

        if (!items || items.length === 0) return;
        e.preventDefault();
        e.stopPropagation();
        const menuW = 188;
        const menuH = items.length * 30 + 16;
        const x = Math.min(Math.max(8, e.clientX), Math.max(8, window.innerWidth - menuW - 8));
        const y = Math.min(Math.max(8, e.clientY), Math.max(8, window.innerHeight - menuH - 8));
        setCtxMenu({ x, y, items });
      },
      [copyText, openInEditor, openLink, revealInExplorer],
    );

    const handleCopy = useCallback((e: React.ClipboardEvent<HTMLDivElement>) => {
      const sel = window.getSelection();
      if (!sel?.rangeCount || sel.isCollapsed) return;
      const range = sel.getRangeAt(0);
      if (!e.currentTarget.contains(range.commonAncestorContainer)) return;
      const fragment = range.cloneContents();
      const ancestor =
        range.commonAncestorContainer instanceof Element
          ? range.commonAncestorContainer
          : range.commonAncestorContainer.parentElement;
      const enclosingLink = ancestor?.closest<HTMLAnchorElement>("a[href]");
      if (!fragment.querySelector("a[href]") && !enclosingLink) return;
      const host = document.createElement("div");
      if (enclosingLink) {
        const a = document.createElement("a");
        a.setAttribute("href", enclosingLink.getAttribute("href") ?? "");
        a.append(fragment);
        host.append(a);
      } else {
        host.append(fragment);
      }
      e.preventDefault();
      e.clipboardData.setData("text/plain", selectionMarkdown(host).trimEnd());
      e.clipboardData.setData("text/html", host.innerHTML);
    }, []);

    return (
      <>
        {streaming ? (
          <div
            className="agent-md"
            onClick={handleClick}
            onAuxClick={handleAuxClick}
            onContextMenu={handleContextMenu}
            onCopy={handleCopy}
          >
            <div ref={finishedRef} />
            <div ref={tailRef} />
          </div>
        ) : (
          <div
            className="agent-md"
            onClick={handleClick}
            onAuxClick={handleAuxClick}
            onContextMenu={handleContextMenu}
            onCopy={handleCopy}
            dangerouslySetInnerHTML={innerHtml}
          />
        )}

        {ctxMenu && (
          <div
            ref={menuRef}
            className="agent-ctx-menu"
            data-testid="agent-link-context-menu"
            style={{ left: ctxMenu.x, top: ctxMenu.y }}
            onContextMenu={(e) => e.preventDefault()}
          >
            {ctxMenu.items.map((item, idx) => (
              <React.Fragment key={idx}>
                {item.separatorBefore && <div className="agent-ctx-sep" />}
                <button
                  type="button"
                  className="agent-ctx-item"
                  onClick={() => {
                    setCtxMenu(null);
                    item.onSelect();
                  }}
                >
                  {item.label}
                </button>
              </React.Fragment>
            ))}
          </div>
        )}
      </>
    );
  },
);
