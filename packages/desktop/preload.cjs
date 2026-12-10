/**
 * Tracecraft Electron preload bridge (contextIsolation = true).
 * Exposes native filesystem path resolution for drag-and-drop (`webUtils.getPathForFile`),
 * native file/folder dialogs, and OS file reveal/external URL open.
 */
const { contextBridge, ipcRenderer, webUtils } = require("electron");

contextBridge.exposeInMainWorld("tracecraftDesktop", {
  isDesktop: true,
  platform: process.platform,
  getPathForFile: (file) => {
    try {
      return webUtils.getPathForFile(file) || "";
    } catch {
      return "";
    }
  },
  pickDirectory: () => ipcRenderer.invoke("tc:pickDirectory"),
  pickFiles: () => ipcRenderer.invoke("tc:pickFiles"),
  revealPath: (target) => ipcRenderer.invoke("tc:revealPath", target),
  openExternal: (url) => ipcRenderer.invoke("tc:openExternal", url),
});
