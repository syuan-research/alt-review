import { execSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);

function getArg(name) {
  const eq = args.find((arg) => arg.startsWith("--" + name + "="));
  if (eq) return eq.slice(name.length + 3);
  const index = args.indexOf("--" + name);
  return index >= 0 ? args[index + 1] : undefined;
}

const target = getArg("target") || "dir";
if (!["dir", "win", "mac"].includes(target)) {
  console.error("[build-desktop] Unknown --target=" + target + " (expected dir | win | mac)");
  process.exit(1);
}
if (target === "mac" && process.platform !== "darwin") {
  console.error("[build-desktop] macOS DMG/zip must be built on macOS (e.g. GitHub Actions macos-14 arm64 runner).");
  process.exit(1);
}

function fail(message) {
  console.error("[build-desktop] " + message);
  process.exit(1);
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function copyDirDeref(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    if (entry.name === "node_modules") continue;
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    let stat;
    try {
      stat = fs.statSync(srcPath);
    } catch {
      continue;
    }
    if (stat.isDirectory()) copyDirDeref(srcPath, destPath);
    else if (stat.isFile()) fs.copyFileSync(srcPath, destPath);
  }
}

function resolvePackageDir(fromDir, name) {
  let dir = fromDir;
  while (true) {
    const candidate = path.join(dir, "node_modules", ...name.split("/"));
    if (fs.existsSync(path.join(candidate, "package.json"))) return fs.realpathSync(candidate);
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

console.log("[build-desktop] target=" + target);
console.log("[build-desktop] 1/4 cleaning stale dist outputs and rebuilding all packages...");
for (const name of ["core", "adapters", "cli", "web"]) {
  const pkgDir = path.join(root, "packages", name);
  fs.rmSync(path.join(pkgDir, "dist"), { recursive: true, force: true });
  for (const entry of fs.readdirSync(pkgDir)) {
    if (entry.endsWith(".tsbuildinfo")) fs.rmSync(path.join(pkgDir, entry), { force: true });
  }
}
const rootTsbuildinfo = path.join(root, "tsconfig.tsbuildinfo");
if (fs.existsSync(rootTsbuildinfo)) fs.rmSync(rootTsbuildinfo, { force: true });
const stagingRoot = path.join(root, ".desktop-runtime");
fs.rmSync(stagingRoot, { recursive: true, force: true });

try {
  execSync("pnpm build", { cwd: root, stdio: "inherit" });
} catch (error) {
  fail("pnpm build failed");
}

const requiredBuilds = [
  path.join(root, "packages", "core", "dist", "index.js"),
  path.join(root, "packages", "adapters", "dist", "index.js"),
  path.join(root, "packages", "cli", "dist", "main.js"),
  path.join(root, "packages", "cli", "dist", "server.js"),
  path.join(root, "packages", "web", "dist", "index.html"),
];
for (const file of requiredBuilds) {
  if (!fs.existsSync(file)) fail("Missing expected build output: " + file);
}

console.log("[build-desktop] 2/4 assembling self-contained runtime...");
const runtimeDir = path.join(stagingRoot, "runtime");
const modulesDir = path.join(runtimeDir, "node_modules");
const altReviewScope = path.join(modulesDir, "@alt-review");
fs.mkdirSync(altReviewScope, { recursive: true });

const rootPkg = readJson(path.join(root, "package.json")) || { version: "0.0.0" };

function copyWorkspacePackage(name) {
  const srcDir = path.join(root, "packages", name);
  const destDir = path.join(altReviewScope, name);
  fs.mkdirSync(destDir, { recursive: true });
  const pkgJson = path.join(srcDir, "package.json");
  if (!fs.existsSync(pkgJson)) fail("Missing package.json: " + pkgJson);
  fs.copyFileSync(pkgJson, path.join(destDir, "package.json"));
  copyDirDeref(path.join(srcDir, "dist"), path.join(destDir, "dist"));
  for (const extra of ["LICENSE", "README.md"]) {
    const extraPath = path.join(srcDir, extra);
    if (fs.existsSync(extraPath) && fs.statSync(extraPath).isFile()) {
      fs.copyFileSync(extraPath, path.join(destDir, extra));
    }
  }
}

for (const name of ["core", "adapters", "cli"]) copyWorkspacePackage(name);

const webDest = path.join(altReviewScope, "web");
fs.mkdirSync(path.join(webDest, "dist"), { recursive: true });
copyDirDeref(path.join(root, "packages", "web", "dist"), path.join(webDest, "dist"));
fs.writeFileSync(
  path.join(webDest, "package.json"),
  JSON.stringify(
    {
      name: "@alt-review/web",
      version: rootPkg.version,
      private: true,
      type: "module",
    },
    null,
    2,
  ) + "\n",
  "utf8",
);

const skillsDest = path.join(runtimeDir, "skills", "alt-review");
fs.mkdirSync(skillsDest, { recursive: true });
fs.copyFileSync(path.join(root, "skills", "alt-review", "SKILL.md"), path.join(skillsDest, "SKILL.md"));

const topLevel = new Map();
function copyExternalPackage(realDir, destDir, visiting) {
  const key = realDir + "->" + destDir;
  if (visiting.has(key)) return;
  visiting.add(key);
  copyDirDeref(realDir, destDir);
  const pkg = readJson(path.join(realDir, "package.json"));
  const deps = Object.keys(pkg && pkg.dependencies ? pkg.dependencies : {});
  for (const depName of deps) {
    if (depName.startsWith("@alt-review/")) continue;
    const depReal = resolvePackageDir(realDir, depName);
    if (!depReal) fail("Cannot resolve production dependency " + depName + " from " + realDir);
    const existing = topLevel.get(depName);
    if (!existing) {
      topLevel.set(depName, depReal);
      copyExternalPackage(depReal, path.join(modulesDir, ...depName.split("/")), visiting);
    } else if (existing !== depReal) {
      const nestedDest = path.join(destDir, "node_modules", ...depName.split("/"));
      if (!fs.existsSync(path.join(nestedDest, "package.json"))) {
        copyExternalPackage(depReal, nestedDest, visiting);
      }
    }
  }
  visiting.delete(key);
}

for (const name of ["core", "adapters", "cli"]) {
  const srcDir = path.join(root, "packages", name);
  const pkg = readJson(path.join(srcDir, "package.json")) || {};
  const deps = Object.keys(pkg.dependencies || {});
  for (const depName of deps) {
    if (depName.startsWith("@alt-review/")) continue;
    const depReal = resolvePackageDir(srcDir, depName);
    if (!depReal) fail("Cannot resolve production dependency " + depName + " from " + srcDir);
    const existing = topLevel.get(depName);
    if (!existing) {
      topLevel.set(depName, depReal);
      copyExternalPackage(depReal, path.join(modulesDir, ...depName.split("/")), new Set());
    } else if (existing !== depReal) {
      fail("Unexpected workspace-level dependency version conflict for " + depName);
    }
  }
}

const binDir = path.join(stagingRoot, "bin");
fs.mkdirSync(binDir, { recursive: true });
if (target === "mac") {
  const macWrapper = [
    "#!/bin/sh",
    "# managed-by=alt-review-desktop",
    'DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"',
    'ELECTRON_RUN_AS_NODE=1 exec "$DIR/../../MacOS/Alt Review" --no-warnings=ExperimentalWarning "$DIR/../runtime/node_modules/@alt-review/cli/dist/main.js" "$@"',
    "",
  ].join("\n");
  fs.writeFileSync(path.join(binDir, "alt-review"), macWrapper, { encoding: "utf8", mode: 0o755 });
  try {
    fs.chmodSync(path.join(binDir, "alt-review"), 0o755);
  } catch {
    // best effort on platforms without chmod semantics
  }
} else {
  const winCmd = [
    "@echo off",
    "rem managed-by=alt-review-desktop",
    "setlocal",
    'set "ELECTRON_RUN_AS_NODE=1"',
    '"%~dp0..\\..\\Alt Review.exe" --no-warnings=ExperimentalWarning "%~dp0..\\runtime\\node_modules\\@alt-review\\cli\\dist\\main.js" %*',
    "exit /b %ERRORLEVEL%",
    "",
  ].join("\r\n");
  const winSh = [
    "#!/bin/sh",
    "# managed-by=alt-review-desktop",
    'DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"',
    'ELECTRON_RUN_AS_NODE=1 exec "$DIR/../../Alt Review.exe" --no-warnings=ExperimentalWarning "$DIR/../runtime/node_modules/@alt-review/cli/dist/main.js" "$@"',
    "",
  ].join("\n");
  fs.writeFileSync(path.join(binDir, "alt-review.cmd"), winCmd, "utf8");
  fs.writeFileSync(path.join(binDir, "alt-review"), winSh, { encoding: "utf8", mode: 0o755 });
}

const appDir = path.join(stagingRoot, "app");
fs.mkdirSync(appDir, { recursive: true });
for (const file of ["main.cjs", "preload.cjs", "local-integration.cjs"]) {
  fs.copyFileSync(path.join(root, "packages", "desktop", file), path.join(appDir, file));
}
fs.writeFileSync(
  path.join(appDir, "package.json"),
  JSON.stringify(
    {
      name: "alt-review-desktop",
      productName: "Alt Review",
      version: rootPkg.version,
      description: "Alt Review desktop shell (in-process local server + CLI integration)",
      author: "Shuai Yuan",
      license: "Apache-2.0",
      private: true,
      main: "main.cjs",
    },
    null,
    2,
  ) + "\n",
  "utf8",
);

const externalCount = topLevel.size;
console.log(
  "[build-desktop] runtime assembled: " + externalCount + " external packages + core/adapters/cli/web + skills",
);

console.log("[build-desktop] 3/4 running electron-builder (" + target + ")...");
const electronBuilderCli = path.join(root, "node_modules", "electron-builder", "cli.js");
if (!fs.existsSync(electronBuilderCli)) fail("electron-builder is not installed. Run pnpm install first.");
const ebArgs = [];
if (target === "dir") ebArgs.push("--dir", "--publish", "never");
else if (target === "win") ebArgs.push("--win", "--x64", "--publish", "never");
else ebArgs.push("--mac", "--arm64", "--publish", "never");
ebArgs.push("--config", path.join(root, "electron-builder.config.cjs"));
const result = spawnSync(process.execPath, [electronBuilderCli, ...ebArgs], {
  cwd: root,
  stdio: "inherit",
  env: { ...process.env, CSC_IDENTITY_AUTO_DISCOVERY: "false" },
});
if (result.error) fail("Failed to launch electron-builder: " + result.error.message);
if (result.status !== 0) process.exit(result.status === null ? 1 : result.status);

console.log("[build-desktop] 4/4 verifying outputs...");
const outDir = path.join(root, "dist");
if (!fs.existsSync(outDir)) fail("electron-builder did not create dist/");
if (target === "dir") {
  const unpackedCandidates = ["win-unpacked", "linux-unpacked", "mac-arm64", "mac", "mac-universal"].map((name) => path.join(outDir, name));
  const unpacked = unpackedCandidates.find((dir) => fs.existsSync(dir));
  if (!unpacked) fail("No unpacked app directory found under dist/");
  const exeCandidates = ["Alt Review.exe", "Alt Review.app"].map((name) => path.join(unpacked, name));
  if (!exeCandidates.some((candidate) => fs.existsSync(candidate))) {
    fail("No packaged executable found under " + unpacked);
  }
  console.log("[build-desktop] unpacked output: " + unpacked);
} else {
  const artifacts = fs
    .readdirSync(outDir)
    .filter((name) => /\.(exe|zip|dmg)$/i.test(name))
    .map((name) => {
      const full = path.join(outDir, name);
      return { name, path: full, size: fs.statSync(full).size };
    });
  if (artifacts.length === 0) fail("No installer/archive artifacts found under dist/");
  for (const artifact of artifacts) {
    console.log(
      "[build-desktop] artifact: " + artifact.path + " (" + (artifact.size / (1024 * 1024)).toFixed(1) + " MB)",
    );
  }
}
console.log("[build-desktop] DONE target=" + target);
