/**
 * Alt Review Electron preload bridge (contextIsolation = true).
 * Exposes native filesystem path resolution for drag-and-drop (`webUtils.getPathForFile`),
 * native file/folder dialogs, and OS file reveal/external URL open.
 */
const { contextBridge, ipcRenderer, webUtils } = require("electron");

contextBridge.exposeInMainWorld("altReviewDesktop", {
  isDesktop: true,
  writeClipboardImage: (pngBase64) => ipcRenderer.invoke("tc:writeClipboardImage", pngBase64),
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
  openPath: (target) => ipcRenderer.invoke("tc:openPath", target),
  openInEditor: (target) => ipcRenderer.invoke("tc:openInEditor", target),
  openExternal: (url) => ipcRenderer.invoke("tc:openExternal", url),
  getIntegrationStatus: () => ipcRenderer.invoke("ar:getIntegrationStatus"),
  installLocalIntegration: () => ipcRenderer.invoke("ar:installLocalIntegration"),
  listSkillDestinations: () => ipcRenderer.invoke("ar:listSkillDestinations"),
  installSkillDestination: (id) => ipcRenderer.invoke("ar:installSkillDestination", id),
});
