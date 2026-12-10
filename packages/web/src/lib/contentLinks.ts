export type AgentContentLink =
  | { kind: "web"; address: string }
  | { kind: "file"; address: string }
  | { kind: "anchor"; address: string };

/**
 * Parse a Markdown link destination into a safe web, local-file, or anchor target.
 * Modeled directly on Alt Theory's contentLinks.ts (blocks javascript:/data: and UNC network shares).
 */
export function parseAgentLink(href: string): AgentContentLink | null {
  const raw = href.trim();
  if (!raw) return null;
  if (raw.startsWith("#")) return { kind: "anchor", address: raw };
  if (/^https?:\/\//i.test(raw)) {
    try {
      const url = new URL(raw);
      return { kind: "web", address: url.href };
    } catch {
      return null;
    }
  }
  if (/^mailto:/i.test(raw)) return { kind: "web", address: raw };
  if (/^file:\/\//i.test(raw)) {
    try {
      const url = new URL(raw);
      // Block network-host file:// URLs (would trigger SMB/credentials on Windows)
      if (url.hostname) return null;
      let address = decodeURIComponent(url.pathname);
      if (/^\/[a-z]:\//i.test(address)) address = address.slice(1);
      // Strip optional #L10 or :10:2 line suffix for OS open
      address = address.replace(/:\d+(?::\d+)?$/, "");
      return { kind: "file", address };
    } catch {
      return null;
    }
  }
  // Reject unknown URI schemes except Windows drive letters (C:\... or D:/...)
  if (/^[a-z][a-z\d+.-]*:/i.test(raw) && !/^[a-z]:[\\/]/i.test(raw)) return null;
  const withoutHash = raw.split("#", 1)[0].replace(/:\d+(?::\d+)?$/, "");
  // Reject UNC network paths (\\server\share or //server/share)
  if (/^[\\/]{2}/.test(withoutHash)) return null;
  try {
    return { kind: "file", address: decodeURIComponent(withoutHash) };
  } catch {
    return { kind: "file", address: withoutHash };
  }
}

/**
 * Detect when an inline `<code>` span contains a clean absolute local path
 * (e.g. `<private-workspace>\...\foo.md` or `/Users/.../bar.md`), so right-click file actions work
 * even when the Agent cites a path in backticks instead of a Markdown link.
 */
export function detectInlineFilePath(text: string): string | null {
  const trimmed = text.trim();
  if (!trimmed || trimmed.includes("\n") || trimmed.length > 360) return null;
  if (/^[\\/]{2}/.test(trimmed)) return null;
  const cleaned = trimmed.replace(/:\d+(?::\d+)?$/, "");
  // Windows drive path (D:\... or D:/...)
  if (/^[a-z]:[\\/][^\0<>|"?*]+$/i.test(cleaned)) {
    return cleaned;
  }
  // POSIX absolute path (/Users/..., /home/..., /opt/..., /etc/..., /var/..., /tmp/...)
  if (/^\/(?:Users|home|opt|etc|var|tmp|Volumes)\/[^\0\n]+$/.test(cleaned)) {
    return cleaned;
  }
  return null;
}

/** Preserve Markdown link destinations in plain-text clipboard copies. */
export function selectionMarkdown(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? "";
  const body = Array.from(node.childNodes).map(selectionMarkdown).join("");
  if (!(node instanceof Element)) return body;
  if (node.tagName === "A" && node.getAttribute("href")) {
    return `[${body}](${node.getAttribute("href")})`;
  }
  if (node.tagName === "BR") return "\n";
  return /^(P|DIV|LI|PRE|BLOCKQUOTE|TR|H[1-6])$/.test(node.tagName) ? `${body}\n` : body;
}
