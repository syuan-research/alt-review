import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const platform = process.argv[2] || (process.platform === "win32" ? "win" : "mac");

function fail(message, extra) {
  console.error("[smoke] FAILED: " + message);
  if (extra) console.error(extra);
  process.exit(1);
}

const candidates =
  platform === "win"
    ? [
        {
          exe: path.join(root, "dist", "win-unpacked", "Alt Review.exe"),
          cli: path.join(
            root,
            "dist",
            "win-unpacked",
            "resources",
            "runtime",
            "node_modules",
            "@alt-review",
            "cli",
            "dist",
            "main.js",
          ),
        },
      ]
    : [
        {
          exe: path.join(root, "dist", "mac-arm64", "Alt Review.app", "Contents", "MacOS", "Alt Review"),
          cli: path.join(
            root,
            "dist",
            "mac-arm64",
            "Alt Review.app",
            "Contents",
            "Resources",
            "runtime",
            "node_modules",
            "@alt-review",
            "cli",
            "dist",
            "main.js",
          ),
        },
        {
          exe: path.join(root, "dist", "mac", "Alt Review.app", "Contents", "MacOS", "Alt Review"),
          cli: path.join(
            root,
            "dist",
            "mac",
            "Alt Review.app",
            "Contents",
            "Resources",
            "runtime",
            "node_modules",
            "@alt-review",
            "cli",
            "dist",
            "main.js",
          ),
        },
      ];

const located = candidates.find((candidate) => fs.existsSync(candidate.exe) && fs.existsSync(candidate.cli));
if (!located) fail("Packaged executable/CLI not found. Run build:desktop:win or build:desktop:mac first.");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "alt-review-packaged-smoke-"));
const dataDir = path.join(tmp, "data");
const indexPath = path.join(tmp, "index.sqlite");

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
  for (const args of commands) {
    console.log("[smoke] packaged CLI: " + args.join(" "));
    const result = spawnSync(
      located.exe,
      ["--no-warnings=ExperimentalWarning", located.cli, ...args],
      { encoding: "utf8", timeout: 120000, env: cliEnv },
    );
    if (result.error) fail("CLI could not start: " + result.error.message);
    if (result.status !== 0) {
      fail("CLI exited with " + result.status + " for " + args.join(" "), "stdout: " + result.stdout + "\nstderr: " + result.stderr);
    }
    const text = (result.stdout || "").trim();
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch (error) {
      fail("CLI stdout is not clean JSON for " + args.join(" "), "stdout: " + text + "\nstderr: " + result.stderr);
    }
    if (parsed === null || typeof parsed !== "object") fail("CLI JSON is not an object for " + args.join(" "));
    console.log(text);
  }
  console.log("[smoke] ALL PACKAGED SMOKE CHECKS PASSED (" + platform + ")");
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
