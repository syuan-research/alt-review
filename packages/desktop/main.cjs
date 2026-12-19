/**
 * Alt Review Electron desktop entry.
 *
 * Runs the Alt Review local HTTP server & WorkspaceStore IN-PROCESS inside
 * Electron's embedded Node 22+/24 runtime (built-in `node:sqlite`), so there is
 * no separate terminal window and never a stale backend version mismatch.
 */
const { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeImage, shell } = require("electron");
const { spawn } = require("node:child_process");
const { createHash, randomBytes } = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const localIntegration = require("./local-integration.cjs");

// Proven Win11 25H2 Chromium sandbox startup workaround (matching Alt Theory desktop).
app.commandLine.appendSwitch("no-sandbox");

const isMac = process.platform === "darwin";
const isSmokeTest = process.env.ALT_REVIEW_DESKTOP_SMOKE === "1";
const allowMulti = process.env.ALT_REVIEW_ALLOW_MULTI_INSTANCE === "1" || isSmokeTest;

if (!allowMulti) {
  const gotLock = app.requestSingleInstanceLock();
  if (!gotLock) {
    app.quit();
    process.exit(0);
  }
}

if (!isMac) {
  Menu.setApplicationMenu(null);
}

const DEFAULT_PORT = 4318;
let mainWindow = null;
let httpServer = null;
let storeInstance = null;
let activePort = null;
let workspaceLockFile = null;
let smokeTempRoot = null;

function isTrustedOrigin(event) {
  const frame = event.senderFrame;
  const contents = mainWindow?.webContents;
  return Boolean(
    frame &&
      contents &&
      event.sender === contents &&
      frame === contents.mainFrame &&
      activePort !== null &&
      frame.url.startsWith(`http://127.0.0.1:${activePort}/`),
  );
}

function prefersChineseLocale() {
  try {
    const locale = typeof app.getLocale === "function" ? app.getLocale() : "";
    if (locale) return /^zh/i.test(locale);
  } catch {
    // ignore locale lookup errors before ready
  }
  return /^zh/i.test(process.env.LC_ALL || process.env.LANG || "");
}

function uiText(zh, en) {
  return prefersChineseLocale() ? zh : en;
}

function resolveRuntimeLayout() {
  const packaged = app.isPackaged === true;
  const runtimeRoot = packaged
    ? path.join(process.resourcesPath, "runtime")
    : path.resolve(__dirname, "..", "..");
  const packagesRoot = packaged
    ? path.join(runtimeRoot, "node_modules", "@alt-review")
    : path.join(runtimeRoot, "packages");
  return {
    packaged,
    runtimeRoot,
    packagesRoot,
    coreEntry: pathToFileURL(path.join(packagesRoot, "core", "dist", "index.js")).href,
    serverEntry: pathToFileURL(path.join(packagesRoot, "cli", "dist", "server.js")).href,
    cliMain: path.join(packagesRoot, "cli", "dist", "main.js"),
    webDist: path.join(packagesRoot, "web", "dist"),
    skillSource: path.join(runtimeRoot, "skills", "alt-review", "SKILL.md"),
  };
}

function canRunLocalIntegration() {
  return app.isPackaged === true || Boolean(process.env.ALT_REVIEW_INTEGRATION_HOME);
}

function getIntegrationOptions() {
  const layout = resolveRuntimeLayout();
  return {
    packaged: layout.packaged,
    platform: process.platform,
    appExecutable: process.execPath,
    cliMain: layout.cliMain,
    skillSource: layout.skillSource,
    resourcesPath: process.resourcesPath,
    version: app.getVersion(),
  };
}

function runManualIntegration() {
  if (!canRunLocalIntegration()) {
    return {
      ok: false,
      error: uiText(
        "仅在已打包安装的 Alt Review 中可用。",
        "Only available in an installed packaged build of Alt Review.",
      ),
    };
  }
  return localIntegration.installLocalIntegration(getIntegrationOptions());
}

async function runAutoIntegrationOnce() {
  if (app.isPackaged !== true || isSmokeTest) return;
  try {
    const version = app.getVersion();
    const stateDir = app.getPath("userData");
    const stateFile = path.join(stateDir, "integration-state.json");
    let previous = null;
    try {
      previous = JSON.parse(fs.readFileSync(stateFile, "utf8"));
    } catch {
      previous = null;
    }
    if (previous && previous.version === version && previous.execPath === process.execPath && previous.ok === true) return;
    const report = localIntegration.installLocalIntegration(getIntegrationOptions());
    fs.mkdirSync(stateDir, { recursive: true });
    fs.writeFileSync(
      stateFile,
      JSON.stringify(
        {
          version,
          execPath: process.execPath,
          ok: report.ok,
          changed: report.changed,
          skipped: report.skipped,
          errors: report.errors,
          ran_at: new Date().toISOString(),
        },
        null,
        2,
      ) + "\n",
      "utf8",
    );
    if (!report.ok) {
      console.warn("[alt-review-desktop] Local integration incomplete:", report.errors);
    }
  } catch (err) {
    console.warn(
      "[alt-review-desktop] Local integration auto-install failed:",
      err instanceof Error ? err.message : String(err),
    );
  }
}

function setupMacMenu() {
  if (!isMac) return;
  const template = [
    {
      label: app.name,
      submenu: [
        { role: "about" },
        { type: "separator" },
        {
          label: uiText("安装命令行工具与 Agent Skill…", "Install CLI & Agent Skill…"),
          enabled: canRunLocalIntegration(),
          click: async () => {
            try {
              const report = runManualIntegration();
              const ok = Boolean(report && report.ok);
              const home = localIntegration.resolveIntegrationHome();
              await dialog.showMessageBox({
                type: ok ? "info" : "warning",
                title: uiText("本机集成", "Local Integration"),
                message: ok
                  ? uiText(
                      "已配置 alt-review 命令行工具与 Agent Skill。",
                      "alt-review CLI and Agent Skill are configured.",
                    )
                  : uiText("本机集成未完全完成。", "Local integration did not complete."),
                detail:
                  report && report.error
                    ? report.error
                    : uiText(
                        `CLI 目录：${path.join(home, ".local", "bin")}\nAgent Skill：${path.join(home, ".agents", "skills", "alt-review", "SKILL.md")}`,
                        `CLI folder: ${path.join(home, ".local", "bin")}\nAgent Skill: ${path.join(home, ".agents", "skills", "alt-review", "SKILL.md")}`,
                      ),
              });
            } catch (err) {
              await dialog.showMessageBox({
                type: "error",
                title: uiText("本机集成失败", "Local integration failed"),
                message: err instanceof Error ? err.message : String(err),
              });
            }
          },
        },
        { type: "separator" },
        { role: "hide" },
        { role: "hideOthers" },
        { role: "unhide" },
        { type: "separator" },
        { role: "quit" },
      ],
    },
    { role: "editMenu" },
    { role: "windowMenu" },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function loadWindowBounds() {
  try {
    const file = path.join(app.getPath("userData"), "window-state.json");
    if (!fs.existsSync(file)) return { width: 1440, height: 900 };
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    const width = Number(parsed?.width);
    const height = Number(parsed?.height);
    if (Number.isFinite(width) && width >= 800 && Number.isFinite(height) && height >= 560) {
      return {
        width: Math.round(width),
        height: Math.round(height),
        ...(Number.isFinite(Number(parsed.x)) && Number.isFinite(Number(parsed.y))
          ? { x: Math.round(Number(parsed.x)), y: Math.round(Number(parsed.y)) }
          : {}),
      };
    }
  } catch {
    // ignore corrupt state
  }
  return { width: 1440, height: 900 };
}

function saveWindowBounds(win) {
  if (!win || win.isDestroyed() || win.isMinimized() || win.isMaximized()) return;
  try {
    const bounds = win.getBounds();
    const file = path.join(app.getPath("userData"), "window-state.json");
    fs.writeFileSync(file, JSON.stringify(bounds, null, 2) + "\n", "utf8");
  } catch {
    // ignore
  }
}

function listenWithFallback(server, preferredPort) {
  return new Promise((resolve, reject) => {
    const onError = (err) => {
      if (err && err.code === "EADDRINUSE" && preferredPort !== 0) {
        server.off("error", onError);
        server.listen(0, "127.0.0.1", () => {
          const addr = server.address();
          resolve(typeof addr === "object" && addr ? addr.port : 0);
        });
        return;
      }
      reject(err);
    };
    server.once("error", onError);
    server.listen(preferredPort, "127.0.0.1", () => {
      server.off("error", onError);
      const addr = server.address();
      resolve(typeof addr === "object" && addr ? addr.port : preferredPort);
    });
  });
}

function isPidAlive(pid) {
  if (!Number.isSafeInteger(pid) || pid < 1) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err && err.code === "EPERM";
  }
}

async function probeVerifiedAltReviewServer(lockRecord, expectedDataRoot) {
  const port = Number(lockRecord?.port);
  const pid = Number(lockRecord?.pid);
  const token = typeof lockRecord?.instance_token === "string" ? lockRecord.instance_token : "";
  if (!Number.isInteger(port) || port < 1 || port > 65535 || !token || !isPidAlive(pid)) return false;
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/health`, {
      signal: AbortSignal.timeout(1200),
    });
    if (!res.ok) return false;
    const data = await res.json();
    if (!data || data.ok !== true || data.pid !== pid || data.instance_token !== token) return false;
    if (typeof data.data_root !== "string") return false;
    const actual = path.resolve(data.data_root);
    const expected = path.resolve(expectedDataRoot);
    return process.platform === "win32"
      ? actual.toLowerCase() === expected.toLowerCase()
      : actual === expected;
  } catch {
    return false;
  }
}

async function isLegacyAltReviewServer(port) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) return false;
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/projects`, {
      signal: AbortSignal.timeout(1200),
    });
    if (!res.ok) return false;
    const data = await res.json();
    if (!Array.isArray(data)) return false;
    // Empty array or Alt Review ProjectSummary[] objects (slug + name + created_at)
    return (
      data.length === 0 ||
      data.every((p) => p && typeof p === "object" && typeof p.slug === "string" && typeof p.name === "string")
    );
  } catch {
    return false;
  }
}

async function startInProcessBackend() {
  const layout = resolveRuntimeLayout();
  const { WorkspaceStore, resolveWorkspacePaths } = await import(layout.coreEntry);
  const { createAltReviewServer } = await import(layout.serverEntry);

  if (isSmokeTest && (!process.env.ALT_REVIEW_DATA_DIR || !process.env.ALT_REVIEW_INDEX_PATH)) {
    smokeTempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "alt-review-desktop-smoke-"));
  }

  const resolved = resolveWorkspacePaths();
  const dataRoot = process.env.ALT_REVIEW_DATA_DIR
    ? path.resolve(process.env.ALT_REVIEW_DATA_DIR)
    : isSmokeTest
      ? path.join(smokeTempRoot, "data")
      : resolved.dataRoot;
  const indexPath = process.env.ALT_REVIEW_INDEX_PATH
    ? path.resolve(process.env.ALT_REVIEW_INDEX_PATH)
    : isSmokeTest
      ? path.join(smokeTempRoot, "index.sqlite")
      : resolved.indexPath;
  const rootKey = createHash("sha256").update(dataRoot).digest("hex").slice(0, 16);

  const requestedPort = Number.parseInt(process.env.ALT_REVIEW_PORT || "", 10);
  const preferredPort = isSmokeTest
    ? 0
    : Number.isInteger(requestedPort) && requestedPort >= 0
      ? requestedPort
      : DEFAULT_PORT;

  // Prevent two Alt Review backends from writing the same dataRoot concurrently AND
  // never trust an unverified listener with desktop preload IPC:
  // only reuse an existing backend if its per-workspace lockfile's random instance_token + pid match `/api/health`.
  const lockFile = path.join(path.dirname(indexPath), `server-${rootKey}.json`);
  if (!isSmokeTest) {
    try {
      if (fs.existsSync(lockFile)) {
        const record = JSON.parse(fs.readFileSync(lockFile, "utf8"));
        if (await probeVerifiedAltReviewServer(record, dataRoot)) {
          activePort = Number(record.port);
          return activePort;
        }
      }
    } catch {
      // ignore corrupt or stale lock file
    }
    if (preferredPort > 0 && (await isLegacyAltReviewServer(preferredPort))) {
      throw new Error(
        uiText(
          `检测到旧版 Alt Review 后台正在端口 ${preferredPort} 运行。请先关闭旧窗口或终端里的 alt-review serve 再启动，以避免双后端同时写入同一工作区。`,
          `An older Alt Review backend is already running on port ${preferredPort}. Close the old window or stop "alt-review serve" in the terminal before launching, so two backends do not write to the same workspace.`,
        ),
      );
    }
  }

  const instanceToken = randomBytes(32).toString("hex");
  const store = new WorkspaceStore({ dataRoot, indexPath });
  storeInstance = store;

  const server = createAltReviewServer(store, layout.webDist, undefined, instanceToken);
  httpServer = server;

  activePort = await listenWithFallback(server, preferredPort);
  if (!isSmokeTest) {
    try {
      fs.mkdirSync(path.dirname(lockFile), { recursive: true });
      fs.writeFileSync(
        lockFile,
        JSON.stringify(
          {
            pid: process.pid,
            port: activePort,
            data_root: dataRoot,
            instance_token: instanceToken,
            started_at: new Date().toISOString(),
          },
          null,
          2,
        ) + "\n",
        "utf8",
      );
      workspaceLockFile = lockFile;
    } catch {
      // non-fatal
    }
  }
  return activePort;
}

function registerIpcHandlers() {
  ipcMain.handle("tc:writeClipboardImage", (event, base64) => {
    if (!isTrustedOrigin(event) || typeof base64 !== "string" || base64.length > 96 * 1024 * 1024) return false;
    const png = Buffer.from(base64, "base64");
    if (png.length < 24 || png.toString("hex", 0, 8) !== "89504e470d0a1a0a" ||
        png.readUInt32BE(16) * png.readUInt32BE(20) > 16_000_000) return false;
    const image = nativeImage.createFromBuffer(png);
    if (image.isEmpty()) return false;
    clipboard.writeImage(image);
    return true;
  });
  ipcMain.handle("tc:pickDirectory", async (event) => {
    if (!isTrustedOrigin(event)) return { cancelled: true, path: null };
    const res = await dialog.showOpenDialog(mainWindow, {
      title: uiText("选择要导入的文件夹", "Choose a folder to import"),
      properties: ["openDirectory"],
    });
    if (res.canceled || res.filePaths.length === 0) {
      return { cancelled: true, path: null };
    }
    return { cancelled: false, path: res.filePaths[0] };
  });

  ipcMain.handle("tc:pickFiles", async (event) => {
    if (!isTrustedOrigin(event)) return { cancelled: true, paths: [] };
    const res = await dialog.showOpenDialog(mainWindow, {
      title: uiText("选择要导入的对话或文档文件", "Choose conversation or document files to import"),
      properties: ["openFile", "multiSelections"],
      filters: [
        { name: uiText("对话与文档", "Conversations & Documents"), extensions: ["md", "markdown", "txt", "docx", "pdf", "jsonl", "zst", "json"] },
        { name: uiText("文档（DOCX / PDF / MD / TXT）", "Documents (DOCX / PDF / MD / TXT)"), extensions: ["docx", "pdf", "md", "markdown", "txt"] },
        { name: uiText("所有文件", "All Files"), extensions: ["*"] },
      ],
    });
    if (res.canceled || res.filePaths.length === 0) {
      return { cancelled: true, paths: [] };
    }
    return { cancelled: false, paths: res.filePaths };
  });

  ipcMain.handle("tc:revealPath", async (event, targetPath) => {
    if (!isTrustedOrigin(event) || typeof targetPath !== "string" || !targetPath.trim()) return false;
    const cleaned = targetPath.trim();
    if (/^[\\/]{2}/.test(cleaned)) return false;
    shell.showItemInFolder(path.normalize(cleaned));
    return true;
  });

  // Match Alt Theory's safety guard: never execute agent-mentioned scripts/binaries on open.
  const RUNS_ON_OPEN = new Set([
    ".app", ".command", ".sh", ".tool", ".terminal", ".workflow", ".scpt", ".pkg", ".jar",
    ".exe", ".bat", ".cmd", ".com", ".ps1", ".vbs", ".vbe", ".js", ".jse", ".wsf", ".wsh",
    ".msi", ".msp", ".scr", ".pif", ".cpl", ".hta", ".reg", ".lnk",
  ]);
  function runsOnOpen(target) {
    const ext = path.extname(target).toLowerCase();
    if (ext && RUNS_ON_OPEN.has(ext)) return true;
    if (ext || process.platform === "win32") return false;
    try {
      const st = fs.statSync(target);
      return st.isFile() && (st.mode & 0o111) !== 0;
    } catch {
      return false;
    }
  }

  ipcMain.handle("tc:openPath", async (event, targetPath) => {
    if (!isTrustedOrigin(event) || typeof targetPath !== "string" || !targetPath.trim()) {
      return { ok: false, error: uiText("无效路径", "Invalid path") };
    }
    const cleaned = targetPath.trim();
    if (/^[\\/]{2}/.test(cleaned)) {
      return { ok: false, error: uiText("出于安全原因禁止直接打开网络共享路径", "Network share paths cannot be opened directly for security reasons") };
    }
    const normalized = path.normalize(cleaned);
    if (!fs.existsSync(normalized)) {
      return { ok: false, error: uiText(`本地文件不存在：${normalized}`, `Local file does not exist: ${normalized}`) };
    }
    if (runsOnOpen(normalized)) {
      shell.showItemInFolder(normalized);
      return { ok: true, revealedOnly: true, error: uiText("该文件为可执行类型，已在文件浏览器中定位而非直接运行", "This file is executable and was revealed in the file browser instead of being run directly") };
    }
    const err = await shell.openPath(normalized);
    if (err) return { ok: false, error: err };
    return { ok: true };
  });

  ipcMain.handle("tc:openInEditor", async (event, targetPath) => {
    if (!isTrustedOrigin(event) || typeof targetPath !== "string" || !targetPath.trim()) {
      return { ok: false, error: uiText("无效路径", "Invalid path") };
    }
    const cleaned = targetPath.trim();
    if (/^[\\/]{2}/.test(cleaned)) {
      return { ok: false, error: uiText("出于安全原因禁止打开网络共享路径", "Network share paths cannot be opened for security reasons") };
    }
    const normalized = path.normalize(cleaned);
    if (!fs.existsSync(normalized)) {
      return { ok: false, error: uiText(`本地文件不存在：${normalized}`, `Local file does not exist: ${normalized}`) };
    }
    try {
      if (process.platform === "win32") {
        const candidates = [
          process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, "Programs", "Microsoft VS Code", "Code.exe"),
          "C:\\Program Files\\Microsoft VS Code\\Code.exe",
          process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, "Programs", "cursor", "Cursor.exe"),
          "C:\\Program Files\\Notepad++\\notepad++.exe",
        ].filter(Boolean);
        const editorExe = candidates.find((p) => fs.existsSync(p)) || "notepad.exe";
        const child = spawn(editorExe, [normalized], { detached: true, stdio: "ignore", windowsHide: true });
        child.unref();
      } else if (process.platform === "darwin") {
        const child = spawn("open", ["-t", normalized], { detached: true, stdio: "ignore" });
        child.unref();
      } else {
        if (runsOnOpen(normalized)) {
          shell.showItemInFolder(normalized);
          return { ok: true, revealedOnly: true, error: uiText("该文件为可执行类型，已在文件浏览器中定位而非直接打开", "This file is executable and was revealed in the file browser instead of being opened directly") };
        }
        const err = await shell.openPath(normalized);
        if (err) return { ok: false, error: err };
      }
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  ipcMain.handle("tc:openExternal", async (event, url) => {
    if (!isTrustedOrigin(event) || typeof url !== "string") return false;
    if (!/^(?:https?:\/\/|mailto:)/i.test(url)) return false;
    await shell.openExternal(url);
    return true;
  });

  ipcMain.handle("ar:getIntegrationStatus", (event) => {
    if (!isTrustedOrigin(event)) return null;
    try {
      return localIntegration.getIntegrationStatus(getIntegrationOptions());
    } catch (err) {
      return { error: err instanceof Error ? err.message : String(err) };
    }
  });

  ipcMain.handle("ar:installLocalIntegration", (event) => {
    if (!isTrustedOrigin(event)) return { ok: false, error: "Untrusted origin" };
    try {
      return runManualIntegration();
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  ipcMain.handle("ar:listSkillDestinations", (event) => {
    if (!isTrustedOrigin(event)) return [];
    try {
      return localIntegration.listSkillDestinations(undefined, getIntegrationOptions());
    } catch (err) {
      return { error: err instanceof Error ? err.message : String(err) };
    }
  });

  ipcMain.handle("ar:installSkillDestination", (event, id) => {
    if (!isTrustedOrigin(event)) return { ok: false, error: "Untrusted origin" };
    if (!["agents", "claude", "codex", "gemini"].includes(id)) {
      return { ok: false, error: "Unknown skill destination" };
    }
    if (!canRunLocalIntegration()) {
      return {
        ok: false,
        error: uiText(
          "仅在已打包安装的 Alt Review 中可用。",
          "Only available in an installed packaged build of Alt Review.",
        ),
      };
    }
    try {
      return localIntegration.installSkillDestination(getIntegrationOptions(), id);
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });
}

function createWindow(port) {
  const bounds = loadWindowBounds();
  mainWindow = new BrowserWindow({
    ...bounds,
    minWidth: 900,
    minHeight: 620,
    show: !isSmokeTest,
    title: "Alt Review",
    backgroundColor: "#f8f8f9",
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      preload: path.join(__dirname, "preload.cjs"),
    },
  });

  // Open external links in OS browser; allow same-origin HTML export preview popups cleanly
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith(`http://127.0.0.1:${port}/`) || url.startsWith("blob:")) {
      return { action: "allow" };
    }
    if (/^https?:\/\//i.test(url)) {
      void shell.openExternal(url);
    }
    return { action: "deny" };
  });

  // Never let an accidental file drop outside a dropzone navigate the app away to file:///
  mainWindow.webContents.on("will-navigate", (event, url) => {
    if (url.startsWith(`http://127.0.0.1:${port}/`)) return;
    event.preventDefault();
    if (/^https?:\/\//i.test(url)) {
      void shell.openExternal(url);
    }
  });

  // Zoom shortcuts (Ctrl+= / Ctrl+- / Ctrl+0) + DevTools (F12 / Ctrl+Shift+I)
  mainWindow.webContents.on("before-input-event", (event, input) => {
    if (input.type !== "keyDown") return;
    if (input.code === "F12" || ((input.control || input.meta) && input.shift && input.code === "KeyI")) {
      event.preventDefault();
      mainWindow?.webContents.toggleDevTools();
      return;
    }
    if (!(input.control || input.meta)) return;
    if (input.code === "Digit0") {
      event.preventDefault();
      mainWindow?.webContents.setZoomLevel(0);
    } else if (input.code === "Equal" || input.code === "NumpadAdd") {
      event.preventDefault();
      const cur = mainWindow?.webContents.getZoomLevel() ?? 0;
      mainWindow?.webContents.setZoomLevel(Math.min(3, cur + 0.5));
    } else if (input.code === "Minus" || input.code === "NumpadSubtract") {
      event.preventDefault();
      const cur = mainWindow?.webContents.getZoomLevel() ?? 0;
      mainWindow?.webContents.setZoomLevel(Math.max(-3, cur - 0.5));
    }
  });

  let saveBoundsTimer = null;
  const scheduleBoundsSave = () => {
    if (isSmokeTest) return;
    if (saveBoundsTimer) clearTimeout(saveBoundsTimer);
    saveBoundsTimer = setTimeout(() => saveWindowBounds(mainWindow), 300);
  };
  mainWindow.on("resize", scheduleBoundsSave);
  mainWindow.on("move", scheduleBoundsSave);
  mainWindow.on("closed", () => {
    mainWindow = null;
  });

  const url = `http://127.0.0.1:${port}/`;
  void mainWindow.loadURL(url);

  if (isSmokeTest) {
    mainWindow.webContents.once("did-finish-load", async () => {
      try {
        const result = await mainWindow.webContents.executeJavaScript(`
          (async () => {
            const bridgeOk = Boolean(window.altReviewDesktop && window.altReviewDesktop.isDesktop === true && typeof window.altReviewDesktop.getPathForFile === "function" && typeof window.altReviewDesktop.listSkillDestinations === "function" && typeof window.altReviewDesktop.installSkillDestination === "function");
            const res = await fetch("/api/projects");
            return { bridgeOk, status: res.status, title: document.title };
          })()
        `);
        if (result && result.bridgeOk && result.status === 200) {
          console.log(`ALT_REVIEW_DESKTOP_SMOKE_OK port=${port} status=${result.status}`);
          app.quit();
        } else {
          console.error("ALT_REVIEW_DESKTOP_SMOKE_FAILED", result);
          app.exit(1);
        }
      } catch (err) {
        console.error("ALT_REVIEW_DESKTOP_SMOKE_ERROR", err);
        app.exit(1);
      }
    });
  }
}

app.on("second-instance", () => {
  if (!mainWindow) {
    if (activePort !== null) createWindow(activePort);
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.focus();
});

app.on("activate", () => {
  if (!mainWindow && activePort !== null) {
    createWindow(activePort);
  }
});

app.on("window-all-closed", () => {
  if (!isMac) app.quit();
});

app.on("before-quit", () => {
  try {
    if (httpServer) httpServer.close();
  } catch {
    // ignore
  }
  try {
    if (storeInstance && typeof storeInstance.close === "function") {
      storeInstance.close();
    }
  } catch {
    // ignore
  }
  if (workspaceLockFile) {
    try {
      const current = JSON.parse(fs.readFileSync(workspaceLockFile, "utf8"));
      if (current?.pid === process.pid) fs.unlinkSync(workspaceLockFile);
    } catch {
      // ignore
    }
  }
  if (smokeTempRoot) {
    try {
      fs.rmSync(smokeTempRoot, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
});

app.whenReady().then(async () => {
  try {
    const port = await startInProcessBackend();
    registerIpcHandlers();
    if (isMac) setupMacMenu();
    createWindow(port);
    if (app.isPackaged === true && !isSmokeTest) {
      setImmediate(() => {
        void runAutoIntegrationOnce();
      });
    }
  } catch (err) {
    console.error("[alt-review-desktop] Failed to start:", err);
    if (!isSmokeTest) {
      dialog.showErrorBox(
        uiText("Alt Review 启动失败", "Alt Review failed to start"),
        err instanceof Error ? `${err.message}\n\n${err.stack ?? ""}` : String(err),
      );
    }
    app.exit(1);
  }
});
