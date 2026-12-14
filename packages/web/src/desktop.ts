export interface TracecraftDesktopBridge {
  isDesktop: true;
  writeClipboardImage?: (base64: string) => Promise<boolean>;
  platform: string;
  getPathForFile: (file: File) => string;
  pickDirectory: () => Promise<{ cancelled: boolean; path: string | null }>;
  pickFiles: () => Promise<{ cancelled: boolean; paths: string[] }>;
  revealPath: (targetPath: string) => Promise<boolean>;
  openPath?: (targetPath: string) => Promise<{ ok: boolean; revealedOnly?: boolean; error?: string }>;
  openInEditor?: (targetPath: string) => Promise<{ ok: boolean; error?: string }>;
  openExternal: (url: string) => Promise<boolean>;
}

declare global {
  interface Window {
    tracecraftDesktop?: TracecraftDesktopBridge;
  }
}

export function getDesktopBridge(): TracecraftDesktopBridge | null {
  if (typeof window === "undefined") return null;
  const b = window.tracecraftDesktop;
  return b && b.isDesktop ? b : null;
}

/**
 * In Electron Desktop, extract real absolute filesystem paths from dropped/selected File objects
 * so Tracecraft preserves `raw_ref.original_path` (enabling `检查更新` & Obsidian update detection).
 * Returns empty array in plain browsers.
 */
export function extractDesktopFilePaths(files: FileList | File[] | null | undefined): string[] {
  const bridge = getDesktopBridge();
  if (!bridge || !files) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const f of Array.from(files)) {
    const p = bridge.getPathForFile(f)?.trim();
    if (p && !seen.has(p)) {
      seen.add(p);
      out.push(p);
    }
  }
  return out;
}
