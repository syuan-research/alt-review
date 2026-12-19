"use strict";

const fs = require("node:fs");
const path = require("node:path");

const root = __dirname;

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function detectElectronVersion() {
  const candidates = [
    path.join(root, "packages", "desktop", "node_modules", "electron", "package.json"),
    path.join(root, "node_modules", "electron", "package.json"),
  ];
  for (const candidate of candidates) {
    const pkg = readJson(candidate);
    if (pkg && typeof pkg.version === "string") return pkg.version;
  }
  return undefined;
}

const electronVersion = detectElectronVersion();

module.exports = {
  appId: "com.altreview.app",
  productName: "Alt Review",
  copyright: "Copyright © 2026 Shuai Yuan",
  ...(electronVersion ? { electronVersion } : {}),
  directories: {
    app: path.join(root, ".desktop-runtime", "app"),
    output: path.join(root, "dist"),
    buildResources: path.join(root, "packages", "desktop", "assets"),
  },
  files: ["main.cjs", "preload.cjs", "local-integration.cjs", "package.json"],
  extraResources: [
    {
      from: path.join(root, ".desktop-runtime", "runtime", "node_modules"),
      to: "runtime/node_modules",
      filter: ["**/*"],
    },
    {
      from: path.join(root, ".desktop-runtime", "runtime", "skills"),
      to: "runtime/skills",
      filter: ["**/*"],
    },
    { from: path.join(root, ".desktop-runtime", "bin"), to: "bin", filter: ["**/*"] },
  ],
  asar: true,
  npmRebuild: false,
  artifactName: "Alt-Review-${version}-${os}-${arch}.${ext}",
  win: {
    icon: path.join(root, "packages", "desktop", "assets", "icon.ico"),
    target: [
      { target: "nsis", arch: ["x64"] },
      { target: "zip", arch: ["x64"] },
    ],
  },
  nsis: {
    oneClick: false,
    perMachine: false,
    allowElevation: false,
    allowToChangeInstallationDirectory: true,
    createDesktopShortcut: true,
    createStartMenuShortcut: true,
    shortcutName: "Alt Review",
    deleteAppDataOnUninstall: false,
    runAfterFinish: true,
  },
  mac: {
    icon: path.join(root, "packages", "desktop", "assets", "icon.icns"),
    identity: null,
    category: "public.app-category.education",
    hardenedRuntime: false,
    gatekeeperAssess: false,
    target: [
      { target: "dmg", arch: ["arm64"] },
      { target: "zip", arch: ["arm64"] },
    ],
  },
  dmg: {
    title: "Alt Review ${version}",
  },
  afterPack: async (context) => {
    const resourcesDir =
      context.electronPlatformName === "darwin"
        ? path.join(context.appOutDir, "Alt Review.app", "Contents", "Resources")
        : path.join(context.appOutDir, "resources");
    const wrapper = path.join(resourcesDir, "bin", "alt-review");
    try {
      fs.chmodSync(wrapper, 0o755);
    } catch {
      // POSIX execute bit is best-effort; Windows has no chmod semantics
    }
  },
};
