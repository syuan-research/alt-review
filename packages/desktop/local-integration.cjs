"use strict";

/**
 * Alt Review local CLI + Agent Skill integration.
 *
 * Creates user-scoped, admin-free wrappers in <home>/.local/bin that launch the
 * packaged Alt Review Electron executable with ELECTRON_RUN_AS_NODE=1 (no
 * external Node.js required), and mirrors the bundled Agent Skill into
 * <home>/.agents/skills/alt-review/SKILL.md.
 *
 * Every side effect is injectable via options (homeDir, platform, pathAdapter)
 * so unit tests can exercise the full flow without touching the real user home
 * directory, user PATH registry value, or developer skill junctions.
 */

const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const WRAPPER_MARKER = "managed-by=alt-review-desktop";
const PATH_ENTRY = "%USERPROFILE%\\.local\\bin";

function resolveIntegrationHome(options = {}) {
  if (options.homeDir) return path.resolve(options.homeDir);
  const env = options.env || process.env;
  const override = env.ALT_REVIEW_INTEGRATION_HOME;
  if (typeof override === "string" && override.trim()) return path.resolve(override.trim());
  return os.homedir();
}

function quoteForSh(value) {
  return String(value).replace(/\\/g, "/").replace(/"/g, '\\"');
}

function quoteForCmd(value) {
  return String(value).replace(/"/g, '""');
}

function buildCliWrappers({ appExecutable, cliMain }) {
  if (!appExecutable || !cliMain) {
    throw new Error("buildCliWrappers requires appExecutable and cliMain");
  }
  const cmd = [
    "@echo off",
    "rem " + WRAPPER_MARKER,
    "setlocal",
    'set "ELECTRON_RUN_AS_NODE=1"',
    '"' + quoteForCmd(appExecutable) + '" --no-warnings=ExperimentalWarning "' + quoteForCmd(cliMain) + '" %*',
    "exit /b %ERRORLEVEL%",
    "",
  ].join("\r\n");
  const sh = [
    "#!/bin/sh",
    "# " + WRAPPER_MARKER,
    'ELECTRON_RUN_AS_NODE=1 exec "' + quoteForSh(appExecutable) + '" --no-warnings=ExperimentalWarning "' + quoteForSh(cliMain) + '" "$@"',
    "",
  ].join("\n");
  return { cmd, sh };
}

function normalizePathEntry(value) {
  return String(value || "")
    .trim()
    .replace(/\//g, "\\")
    .replace(/\\+$/, "")
    .toLowerCase();
}

function expandWindowsEnv(value, env = process.env) {
  return String(value || "").replace(/%([^%]+)%/g, (match, name) => {
    const key = Object.keys(env).find((candidate) => candidate.toLowerCase() === String(name).toLowerCase());
    return key ? env[key] : match;
  });
}

function pathEntryPresent(currentPath, entry = PATH_ENTRY, env = process.env) {
  const wantExpanded = normalizePathEntry(expandWindowsEnv(entry, env));
  const wantRaw = normalizePathEntry(entry);
  return String(currentPath || "")
    .split(";")
    .map((part) => part.trim())
    .filter(Boolean)
    .some((part) => {
      const raw = normalizePathEntry(part);
      if (raw === wantRaw || raw === wantExpanded) return true;
      return normalizePathEntry(expandWindowsEnv(part, env)) === wantExpanded;
    });
}

function appendWindowsPathEntry(currentPath, entry = PATH_ENTRY, env = process.env) {
  if (pathEntryPresent(currentPath, entry, env)) return null;
  const current = String(currentPath || "").trim();
  if (!current) return entry;
  return current.replace(/;+$/, "") + ";" + entry;
}

function parseRegQueryPathOutput(output) {
  const lines = String(output || "").split(/\r?\n/);
  for (const line of lines) {
    const match = /^\s*Path\s+REG_[A-Z_]+\s*(.*)$/i.exec(line);
    if (match) {
      const value = match[1].trim();
      return value === "(value not set)" ? "" : value;
    }
  }
  return "";
}

function createWindowsPathAdapter(exec = execFileSync) {
  return {
    kind: "REG_EXPAND_SZ",
    readPath() {
      try {
        const output = exec("reg.exe", ["query", "HKCU\\Environment", "/v", "Path"], {
          encoding: "utf8",
          windowsHide: true,
          stdio: ["ignore", "pipe", "ignore"],
        });
        return parseRegQueryPathOutput(output);
      } catch (error) {
        if (error && (error.status === 1 || error.code === "ENOENT")) return "";
        throw error;
      }
    },
    writePath(value) {
      exec(
        "reg.exe",
        ["add", "HKCU\\Environment", "/v", "Path", "/t", "REG_EXPAND_SZ", "/d", value, "/f"],
        { encoding: "utf8", windowsHide: true, stdio: ["ignore", "pipe", "ignore"] },
      );
    },
  };
}

function inspectWrapperFile(filePath) {
  let stat;
  try {
    stat = fs.lstatSync(filePath);
  } catch {
    return { path: filePath, exists: false, isSymlink: false, managed: false };
  }
  if (stat.isSymbolicLink()) {
    return { path: filePath, exists: true, isSymlink: true, managed: false };
  }
  if (!stat.isFile()) {
    return { path: filePath, exists: true, isSymlink: false, managed: false, isDirectory: stat.isDirectory() };
  }
  let content = "";
  try {
    content = fs.readFileSync(filePath, "utf8");
  } catch {
    content = "";
  }
  return { path: filePath, exists: true, isSymlink: false, managed: content.includes(WRAPPER_MARKER) };
}

function inspectSkillTarget(skillFile, skillSource) {
  const dir = path.dirname(skillFile);
  const info = {
    dir,
    file: skillFile,
    dirExists: false,
    dirIsSymlink: false,
    exists: false,
    isSymlink: false,
    matchesSource: null,
    sourceExists: false,
  };
  try {
    const stat = fs.lstatSync(dir);
    info.dirExists = true;
    info.dirIsSymlink = stat.isSymbolicLink();
  } catch {
    // missing target directory is expected before first install
  }
  try {
    const stat = fs.lstatSync(skillFile);
    info.exists = true;
    info.isSymlink = stat.isSymbolicLink();
  } catch {
    // missing skill file is expected before first install
  }
  if (skillSource) {
    info.sourceExists = fs.existsSync(skillSource);
    if (info.sourceExists && info.exists && !info.isSymlink) {
      try {
        info.matchesSource = fs.readFileSync(skillFile, "utf8") === fs.readFileSync(skillSource, "utf8");
      } catch {
        info.matchesSource = false;
      }
    }
  }
  return info;
}

function integrationPaths(options = {}) {
  const homeDir = resolveIntegrationHome(options);
  const binDir = path.join(homeDir, ".local", "bin");
  const skillDir = path.join(homeDir, ".agents", "skills", "alt-review");
  return {
    homeDir,
    binDir,
    cmdPath: path.join(binDir, "alt-review.cmd"),
    shPath: path.join(binDir, "alt-review"),
    skillDir,
    skillFile: path.join(skillDir, "SKILL.md"),
  };
}

function getIntegrationStatus(options = {}) {
  const platform = options.platform || process.platform;
  const paths = integrationPaths(options);
  const cmd = platform === "win32" ? inspectWrapperFile(paths.cmdPath) : null;
  const sh = inspectWrapperFile(paths.shPath);
  const skill = inspectSkillTarget(paths.skillFile, options.skillSource);
  let pathStatus;
  if (platform === "win32") {
    const adapter = options.pathAdapter || createWindowsPathAdapter();
    try {
      const current = adapter.readPath();
      pathStatus = {
        entry: PATH_ENTRY,
        present: pathEntryPresent(current, PATH_ENTRY, options.env || process.env),
        error: null,
      };
    } catch (error) {
      pathStatus = {
        entry: PATH_ENTRY,
        present: null,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  } else {
    pathStatus = {
      entry: "~/.local/bin",
      present: null,
      note: "Add ~/.local/bin to PATH if your shell does not include it.",
    };
  }
  const wrappersReady = platform === "win32" ? Boolean(cmd && cmd.exists && cmd.managed && sh.exists && sh.managed) : Boolean(sh.exists && sh.managed);
  const skillReady = Boolean(skill.exists && !skill.isSymlink && skill.matchesSource !== false);
  return {
    platform,
    homeDir: paths.homeDir,
    binDir: paths.binDir,
    wrappers: {
      ...(platform === "win32" ? { cmd } : {}),
      sh,
    },
    path: pathStatus,
    skill,
    installed: wrappersReady && skillReady,
  };
}

function writeFileAtomic(targetPath, content, mode) {
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  const tempPath = targetPath + ".tmp-" + process.pid + "-" + Date.now();
  fs.writeFileSync(tempPath, content, "utf8");
  if (mode !== undefined && process.platform !== "win32") {
    try {
      fs.chmodSync(tempPath, mode);
    } catch {
      // best effort
    }
  }
  fs.renameSync(tempPath, targetPath);
  if (mode !== undefined && process.platform !== "win32") {
    try {
      fs.chmodSync(targetPath, mode);
    } catch {
      // best effort
    }
  }
}

function installLocalIntegration(options = {}) {
  if (!options.appExecutable || !options.cliMain) {
    throw new Error("installLocalIntegration requires appExecutable and cliMain");
  }
  const platform = options.platform || process.platform;
  const env = options.env || process.env;
  const paths = integrationPaths(options);
  const wrappers = buildCliWrappers({
    appExecutable: options.appExecutable,
    cliMain: options.cliMain,
  });
  const changed = [];
  const unchanged = [];
  const skipped = [];
  const errors = [];

  const wrapperTargets =
    platform === "win32"
      ? [
          { name: "alt-review.cmd", path: paths.cmdPath, content: wrappers.cmd, mode: undefined },
          { name: "alt-review", path: paths.shPath, content: wrappers.sh, mode: 0o755 },
        ]
      : [{ name: "alt-review", path: paths.shPath, content: wrappers.sh, mode: 0o755 }];

  for (const target of wrapperTargets) {
    try {
      let stat = null;
      try {
        stat = fs.lstatSync(target.path);
      } catch {
        stat = null;
      }
      if (stat) {
        if (stat.isSymbolicLink()) {
          skipped.push({ target: target.path, reason: "symlink" });
          continue;
        }
        if (!stat.isFile()) {
          skipped.push({ target: target.path, reason: "not-a-regular-file" });
          continue;
        }
        const existing = fs.readFileSync(target.path, "utf8");
        if (existing === target.content) {
          if (target.mode !== undefined && process.platform !== "win32") {
            try {
              if ((stat.mode & 0o111) === 0) {
                fs.chmodSync(target.path, target.mode);
                changed.push(target.path);
                continue;
              }
            } catch {
              // best effort
            }
          }
          unchanged.push(target.path);
          continue;
        }
        if (!existing.includes(WRAPPER_MARKER)) {
          skipped.push({ target: target.path, reason: "existing-unmanaged-file" });
          continue;
        }
        writeFileAtomic(target.path, target.content, target.mode);
        changed.push(target.path);
      } else {
        writeFileAtomic(target.path, target.content, target.mode);
        changed.push(target.path);
      }
    } catch (error) {
      errors.push({
        target: target.path,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  if (platform === "win32") {
    try {
      const adapter = options.pathAdapter || createWindowsPathAdapter();
      const current = adapter.readPath();
      const next = appendWindowsPathEntry(current, PATH_ENTRY, env);
      if (next === null) {
        skipped.push({ target: "HKCU\\Environment\\Path", reason: "already-present" });
      } else {
        adapter.writePath(next);
        changed.push("HKCU\\Environment\\Path");
      }
    } catch (error) {
      errors.push({
        target: "HKCU\\Environment\\Path",
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  if (options.skillSource) {
    try {
      if (!fs.existsSync(options.skillSource)) {
        errors.push({ target: paths.skillFile, message: "Bundled SKILL.md not found: " + options.skillSource });
      } else {
        let dirStat = null;
        try {
          dirStat = fs.lstatSync(paths.skillDir);
        } catch {
          dirStat = null;
        }
        if (dirStat && dirStat.isSymbolicLink()) {
          skipped.push({ target: paths.skillDir, reason: "symlink-or-junction" });
        } else {
          let fileStat = null;
          try {
            fileStat = fs.lstatSync(paths.skillFile);
          } catch {
            fileStat = null;
          }
          if (fileStat && fileStat.isSymbolicLink()) {
            skipped.push({ target: paths.skillFile, reason: "symlink" });
          } else {
            const sourceContent = fs.readFileSync(options.skillSource, "utf8");
            if (fileStat && fileStat.isFile()) {
              const existing = fs.readFileSync(paths.skillFile, "utf8");
              if (existing === sourceContent) {
                unchanged.push(paths.skillFile);
              } else {
                writeFileAtomic(paths.skillFile, sourceContent);
                changed.push(paths.skillFile);
              }
            } else {
              writeFileAtomic(paths.skillFile, sourceContent);
              changed.push(paths.skillFile);
            }
          }
        }
      }
    } catch (error) {
      errors.push({
        target: paths.skillFile,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  } else {
    skipped.push({ target: paths.skillFile, reason: "no-skill-source-provided" });
  }

  return {
    ok: errors.length === 0,
    platform,
    homeDir: paths.homeDir,
    binDir: paths.binDir,
    changed,
    unchanged,
    skipped,
    errors,
    status: getIntegrationStatus(options),
  };
}

module.exports = {
  WRAPPER_MARKER,
  PATH_ENTRY,
  appendWindowsPathEntry,
  buildCliWrappers,
  createWindowsPathAdapter,
  expandWindowsEnv,
  getIntegrationStatus,
  inspectSkillTarget,
  installLocalIntegration,
  integrationPaths,
  parseRegQueryPathOutput,
  pathEntryPresent,
  resolveIntegrationHome,
};
