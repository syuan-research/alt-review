export interface SkillDestinationStatus {
  id: string;
  label: string;
  path: string;
  file?: string;
  installed: boolean;
  linked: boolean;
  status: "installed" | "missing" | "linked";
  matchesSource?: boolean | null;
}

export interface IntegrationCliStatus {
  path: string;
  invocation: string;
  exists: boolean;
}

export interface IntegrationStatus {
  platform?: string;
  homeDir?: string;
  binDir?: string;
  cli?: IntegrationCliStatus;
  skills?: SkillDestinationStatus[];
  installed?: boolean;
  error?: string;
  skillSourceError?: string;
  [key: string]: unknown;
}

export interface IntegrationActionResult {
  ok?: boolean;
  error?: string;
  changed?: string[];
  unchanged?: string[];
  skipped?: Array<{ target?: string; reason?: string } | string>;
  errors?: Array<{ target?: string; message?: string } | string>;
  [key: string]: unknown;
}

export interface AltReviewDesktopBridge {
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
  getIntegrationStatus?: () => Promise<IntegrationStatus | null>;
  installLocalIntegration?: () => Promise<IntegrationActionResult | null>;
  listSkillDestinations?: () => Promise<SkillDestinationStatus[] | { error?: string }>;
  installSkillDestination?: (id: string) => Promise<IntegrationActionResult | null>;
}

declare global {
  interface Window {
    altReviewDesktop?: AltReviewDesktopBridge;
  }
}

export function getDesktopBridge(): AltReviewDesktopBridge | null {
  if (typeof window === "undefined") return null;
  const b = window.altReviewDesktop;
  return b && b.isDesktop ? b : null;
}

/**
 * In Electron Desktop, extract real absolute filesystem paths from dropped/selected File objects
 * so Alt Review preserves `raw_ref.original_path` (enabling `检查更新` & Obsidian update detection).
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
