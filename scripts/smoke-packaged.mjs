import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
let platform = process.platform === "win32" ? "win" : "mac";
let rootArg = null;
for (let i = 0; i < args.length; i++) {
  const arg = args[i];
  if (arg === "--root") {
    rootArg = args[i + 1] || "";
    i += 1;
  } else if (arg.startsWith("--root=")) {
    rootArg = arg.slice("--root=".length);
  } else if (arg === "win" || arg === "mac") {
    platform = arg;
  }
}

function fail(message, extra) {
  console.error("[smoke] FAILED: " + message);
  if (extra) console.error(extra);
  process.exit(1);
}

function makeWinCandidate(baseDir, extracted) {
  return {
    baseDir,
    extracted,
    exe: path.join(baseDir, "Alt Review.exe"),
    cli: path.join(
      baseDir,
      "resources",
      "runtime",
      "node_modules",
      "@alt-review",
      "cli",
      "dist",
      "main.js",
    ),
    rootCmd: extracted ? path.join(baseDir, "alt-review.cmd") : null,
    required: extracted
      ? [
          "Alt Review.exe",
          "alt-review.cmd",
          "README-How-to-Install-安装指南-Windows.md",
          "resources/runtime/node_modules/@alt-review/cli/dist/main.js",
        ]
      : [],
  };
}

function makeMacCandidate(baseDir, extracted) {
  const app = path.join(baseDir, "Alt Review.app");
  return {
    baseDir,
    extracted,
    appDir: app,
    exe: path.join(app, "Contents", "MacOS", "Alt Review"),
    cli: path.join(
      app,
      "Contents",
      "Resources",
      "runtime",
      "node_modules",
      "@alt-review",
      "cli",
      "dist",
      "main.js",
    ),
    rootCmd: extracted ? path.join(app, "Contents", "Resources", "bin", "alt-review") : null,
    required: extracted
      ? [
          "Alt Review.app/Contents/MacOS/Alt Review",
          "Alt Review.app/Contents/Resources/runtime/node_modules/@alt-review/cli/dist/main.js",
          "Alt Review.app/Contents/Resources/bin/alt-review",
          "Fix-Open.command",
          "README-How-to-Install-安装指南-macOS.md",
        ]
      : [],
  };
}

let candidates;
if (rootArg) {
  const extractedRoot = path.resolve(rootArg);
  if (!fs.existsSync(extractedRoot) || !fs.statSync(extractedRoot).isDirectory()) {
    fail("Extracted package root does not exist: " + extractedRoot);
  }
  if (path.basename(extractedRoot) !== "AltReview") {
    fail("Extracted package root must be the single top-level AltReview folder: " + extractedRoot);
  }
  candidates =
    platform === "win"
      ? [makeWinCandidate(extractedRoot, true)]
      : [makeMacCandidate(extractedRoot, true)];
} else {
  candidates =
    platform === "win"
      ? [makeWinCandidate(path.join(root, "dist", "win-unpacked"), false)]
      : [
          makeMacCandidate(path.join(root, "dist", "mac-arm64"), false),
          makeMacCandidate(path.join(root, "dist", "mac"), false),
        ];
}

const located = candidates.find((candidate) => fs.existsSync(candidate.exe) && fs.existsSync(candidate.cli));
if (!located) fail("Packaged executable/CLI not found. Run build:desktop:win or build:desktop:mac first.");
if (located.required && located.required.length > 0) {
  const missing = located.required.filter((rel) => !fs.existsSync(path.join(located.baseDir, rel)));
  if (missing.length > 0) fail("Extracted package is missing required files: " + missing.join(", "));
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "alt-review-packaged-smoke-"));
const dataDir = path.join(tmp, "data");
const indexPath = path.join(tmp, "index.sqlite");

function assertCliJson(argsList, stdout, stderr, label) {
  const text = (stdout || "").trim();
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    fail("CLI stdout is not clean JSON for " + label, "stdout: " + text + "\nstderr: " + (stderr || ""));
  }
  if (parsed === null || typeof parsed !== "object") fail("CLI JSON is not an object for " + label);
  console.log(text);
}

function runNoNodeWrapper(cmdArgs) {
  if (!located.rootCmd || !fs.existsSync(located.rootCmd)) return;
  console.log("[smoke] extracted CLI wrapper (no Node in PATH): " + cmdArgs.join(" "));
  const env = { ...process.env, ALT_REVIEW_DATA_DIR: dataDir, ALT_REVIEW_INDEX_PATH: indexPath };
  delete env.ELECTRON_RUN_AS_NODE;
  let result;
  if (process.platform === "win32") {
    env.PATH = "C:\\Windows\\System32";
    const quotedArgs = cmdArgs.map((arg) => '"' + String(arg).replaceAll('"', '""') + '"').join(" ");
    const line = '"' + located.rootCmd + '" ' + quotedArgs;
    result = spawnSync(process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", '"' + line + '"'], {
      encoding: "utf8",
      timeout: 120000,
      env,
      windowsVerbatimArguments: true,
    });
  } else {
    env.PATH = "/usr/bin:/bin:/usr/sbin:/sbin";
    result = spawnSync(located.rootCmd, cmdArgs, { encoding: "utf8", timeout: 120000, env });
  }
  if (result.error) fail("Extracted CLI wrapper could not start: " + result.error.message);
  if (result.status !== 0) {
    fail(
      "Extracted CLI wrapper exited with " + result.status + " for " + cmdArgs.join(" "),
      "stdout: " + result.stdout + "\nstderr: " + result.stderr,
    );
  }
  assertCliJson(cmdArgs, result.stdout, result.stderr, "root wrapper " + cmdArgs.join(" "));
}

try {
  console.log("[smoke] desktop smoke: " + located.exe);
  const desktop = spawnSync(located.exe, [], {
    encoding: "utf8",
    timeout: 180000,
    env: {
      ...process.env,
      ALT_REVIEW_DESKTOP_SMOKE: "1",
      ALT_REVIEW_DATA_DIR: dataDir,
      ALT_REVIEW_INDEX_PATH: indexPath,
    },
  });
  if (desktop.error) fail("Desktop smoke could not start: " + desktop.error.message);
  if (desktop.status !== 0) {
    fail("Desktop smoke exited with " + desktop.status, "stdout: " + desktop.stdout + "\nstderr: " + desktop.stderr);
  }
  const smokeOut = (desktop.stdout || "").trim();
  if (!smokeOut.includes("ALT_REVIEW_DESKTOP_SMOKE_OK")) {
    fail("Desktop smoke output missing ALT_REVIEW_DESKTOP_SMOKE_OK", "stdout: " + smokeOut + "\nstderr: " + desktop.stderr);
  }
  console.log("[smoke] " + smokeOut);

  const cliEnv = {
    ...process.env,
    ELECTRON_RUN_AS_NODE: "1",
    ALT_REVIEW_DATA_DIR: dataDir,
    ALT_REVIEW_INDEX_PATH: indexPath,
  };
  const commands = [["status"], ["init", "Packaged Smoke"], ["projects"]];
  for (const cmdArgs of commands) {
    console.log("[smoke] packaged CLI: " + cmdArgs.join(" "));
    const result = spawnSync(
      located.exe,
      ["--no-warnings=ExperimentalWarning", located.cli, ...cmdArgs],
      { encoding: "utf8", timeout: 120000, env: cliEnv },
    );
    if (result.error) fail("CLI could not start: " + result.error.message);
    if (result.status !== 0) {
      fail(
        "CLI exited with " + result.status + " for " + cmdArgs.join(" "),
        "stdout: " + result.stdout + "\nstderr: " + result.stderr,
      );
    }
    assertCliJson(cmdArgs, result.stdout, result.stderr, cmdArgs.join(" "));
  }
  for (const cmdArgs of [["status"], ["projects"]]) {
    runNoNodeWrapper(cmdArgs);
  }
  console.log("[smoke] ALL PACKAGED SMOKE CHECKS PASSED (" + platform + ")");
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
