/**
 * Tracecraft Electron desktop entry.
 *
 * Runs the Tracecraft local HTTP server & WorkspaceStore IN-PROCESS inside
 * Electron's embedded Node 22+/24 runtime (built-in `node:sqlite`), so there is
 * no separate terminal window and never a stale backend version mismatch.
 */
const { app, BrowserWindow, dialog, ipcMain, Menu, shell } = require("electron");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

// Proven Win11 25H2 Chromium sandbox startup workaround (matching Alt Theory desktop).
app.commandLine.appendSwitch("no-sandbox");

const isMac = process.platform === "darwin";
const isSmokeTest = process.env.TRACECRAFT_DESKTOP_SMOKE === "1";
const allowMulti = process.env.TRACECRAFT_ALLOW_MULTI_INSTANCE === "1" || isSmokeTest;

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

async function startInProcessBackend() {
  const repoRoot = path.resolve(__dirname, "..", "..");
  const coreEntry = pathToFileURL(path.join(repoRoot, "packages", "core", "dist", "index.js")).href;
  const serverEntry = pathToFileURL(path.join(repoRoot, "packages", "cli", "dist", "server.js")).href;

  const { WorkspaceStore, resolveDefaultIndexPath } = await import(coreEntry);
  const { createTracecraftServer } = await import(serverEntry);

  // Match CLI openStore() resolution verbatim so Desktop & CLI share one OneDrive workspace + index
  const research = [
    process.env.OneDriveConsumer,
    process.env.OneDrive,
    process.env.OneDriveCommercial,
    path.join(os.homedir(), "Library", "CloudStorage", "OneDrive-Personal"),
  ]
    .filter((candidate) => Boolean(candidate))
    .map((candidate) => path.join(candidate, "<private-workspace>", "<research-workspace>"))
    .find((candidate) => fs.statSync(candidate, { throwIfNoEntry: false })?.isDirectory());
  const defaultRoot = path.resolve(research ?? os.homedir(), "tracecraft-data-collection");
  const dataRoot = path.resolve(process.env.TRACECRAFT_DATA_DIR || defaultRoot);
  const defaultIndex = resolveDefaultIndexPath();
  const rootKey = createHash("sha256").update(dataRoot).digest("hex").slice(0, 16);
  const indexPath =
    process.env.TRACECRAFT_INDEX_PATH ||
    (dataRoot === defaultRoot ? defaultIndex : path.join(path.dirname(defaultIndex), `index-${rootKey}.sqlite`));

  const store = new WorkspaceStore({ dataRoot, indexPath });
  storeInstance = store;

  const server = createTracecraftServer(store);
  httpServer = server;

  const requestedPort = Number.parseInt(process.env.TRACECRAFT_PORT || "", 10);
  const preferredPort = isSmokeTest
    ? 0
    : Number.isInteger(requestedPort) && requestedPort >= 0
      ? requestedPort
      : DEFAULT_PORT;

  activePort = await listenWithFallback(server, preferredPort);
  return activePort;
}

function registerIpcHandlers() {
  ipcMain.handle("tc:pickDirectory", async (event) => {
    if (!isTrustedOrigin(event)) return { cancelled: true, path: null };
    const res = await dialog.showOpenDialog(mainWindow, {
      title: "选择要导入的文件夹",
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
      title: "选择要导入的对话或 Markdown 文件",
      properties: ["openFile", "multiSelections"],
      filters: [
        { name: "对话与笔记", extensions: ["md", "markdown", "jsonl", "zst", "json", "txt"] },
        { name: "所有文件", extensions: ["*"] },
      ],
    });
    if (res.canceled || res.filePaths.length === 0) {
      return { cancelled: true, paths: [] };
    }
    return { cancelled: false, paths: res.filePaths };
  });

  ipcMain.handle("tc:revealPath", async (event, targetPath) => {
    if (!isTrustedOrigin(event) || typeof targetPath !== "string" || !targetPath.trim()) return false;
    shell.showItemInFolder(targetPath);
    return true;
  });

  ipcMain.handle("tc:openExternal", async (event, url) => {
    if (!isTrustedOrigin(event) || typeof url !== "string") return false;
    if (!/^https?:\/\//i.test(url)) return false;
    await shell.openExternal(url);
    return true;
  });
}

function createWindow(port) {
  const bounds = loadWindowBounds();
  mainWindow = new BrowserWindow({
    ...bounds,
    minWidth: 900,
    minHeight: 620,
    show: !isSmokeTest,
    title: "Tracecraft",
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
            const bridgeOk = Boolean(window.tracecraftDesktop && window.tracecraftDesktop.isDesktop === true && typeof window.tracecraftDesktop.getPathForFile === "function");
            const res = await fetch("/api/projects");
            return { bridgeOk, status: res.status, title: document.title };
          })()
        `);
        if (result && result.bridgeOk && result.status === 200) {
          console.log(`TRACECRAFT_DESKTOP_SMOKE_OK port=${port} status=${result.status}`);
          app.quit();
        } else {
          console.error("TRACECRAFT_DESKTOP_SMOKE_FAILED", result);
          app.exit(1);
        }
      } catch (err) {
        console.error("TRACECRAFT_DESKTOP_SMOKE_ERROR", err);
        app.exit(1);
      }
    });
  }
}

app.on("second-instance", () => {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.focus();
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
});

app.whenReady().then(async () => {
  try {
    const port = await startInProcessBackend();
    registerIpcHandlers();
    createWindow(port);
  } catch (err) {
    console.error("[tracecraft-desktop] Failed to start:", err);
    if (!isSmokeTest) {
      dialog.showErrorBox(
        "Tracecraft 启动失败",
        err instanceof Error ? `${err.message}\n\n${err.stack ?? ""}` : String(err),
      );
    }
    app.exit(1);
  }
});
