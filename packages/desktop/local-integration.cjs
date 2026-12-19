"use strict";

/**
 * Alt Review local CLI + Agent Skill integration.
 *
 * Creates user-scoped, admin-free wrappers in <home>/.local/bin that launch the
 * packaged Alt Review Electron executable with ELECTRON_RUN_AS_NODE=1 (no
 * external Node.js required), and installs the bundled Agent Skill into the
 * Agent harness skill directories with the real runtime CLI command baked in.
 *
 * Every side effect is injectable via options (homeDir, platform, pathAdapter,
 * appExecutable, resourcesPath, skillSource) so unit tests can exercise the
 * full flow without touching the real user home directory, user PATH registry
 * value, or developer skill junctions.
 */

const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const WRAPPER_MARKER = "managed-by=alt-review-desktop";
const PATH_ENTRY = "%USERPROFILE%\\.local\\bin";
const SKILL_NAME = "alt-review";
const SKILL_COMMAND_ANCHOR = "**CLI command:** `alt-review`";
const SKILL_DESTINATIONS = [
  { id: "agents", folder: ".agents", label: "~/.agents/skills" },
  { id: "claude", folder: ".claude", label: "Claude Code" },
  { id: "codex", folder: ".codex", label: "Codex" },
  { id: "gemini", folder: ".gemini", label: "Gemini CLI" },
];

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

function resolveResourcesPath(options, platform, appExecutable) {
  if (options.resourcesPath) return path.resolve(options.resourcesPath);
  if (platform === "darwin" && appExecutable) {
    return path.resolve(path.dirname(appExecutable), "..", "Resources");
  }
  return typeof process.resourcesPath === "string" && process.resourcesPath ? process.resourcesPath : "";
}

function resolveCliCommand(options = {}) {
  const platform = options.platform || process.platform;
  const appExecutable = options.appExecutable || options.execPath || process.execPath;
  if (options.packaged === false) return "alt-review";
  if (platform === "win32") return path.join(path.dirname(appExecutable), "alt-review.cmd");
  const resourcesPath = resolveResourcesPath(options, platform, appExecutable);
  return path.join(resourcesPath, "bin", "alt-review");
}

function quoteSkillInvocation(command, platform) {
  return "'" + String(command).replaceAll("'", platform === "win32" ? "''" : "'\\''") + "'";
}

function skillInvocationFor(options = {}) {
  if (typeof options.invocation === "string" && options.invocation.trim()) return options.invocation.trim();
  const platform = options.platform || process.platform;
  const command = resolveCliCommand(options);
  if (options.packaged === false) return command;
  const quoted = quoteSkillInvocation(command, platform);
  return platform === "win32" ? "& " + quoted : quoted;
}

function renderSkillContent(sourceContent, invocation) {
  if (!String(sourceContent).includes(SKILL_COMMAND_ANCHOR)) {
    throw new Error("The bundled skill is missing its CLI command anchor.");
  }
  return String(sourceContent).replace(
    SKILL_COMMAND_ANCHOR,
    () => "**CLI command:** `" + invocation + "`",
  );
}

function inspectSkillTarget(skillFile, skillSource, expectedContent) {
  const dir = path.dirname(skillFile);
  const info = {
    dir,
    file: skillFile,
    dirExists: false,
    dirIsSymlink: false,
    dirIsDirectory: false,
    exists: false,
    isSymlink: false,
    isFile: false,
    matchesSource: null,
    sourceExists: false,
  };
  try {
    const stat = fs.lstatSync(dir);
    info.dirExists = true;
    info.dirIsSymlink = stat.isSymbolicLink();
    info.dirIsDirectory = stat.isDirectory();
  } catch {
    // missing target directory is expected before first install
  }
  try {
    const stat = fs.lstatSync(skillFile);
    info.exists = true;
    info.isSymlink = stat.isSymbolicLink();
    info.isFile = stat.isFile();
  } catch {
    // missing skill file is expected before first install
  }
  if (skillSource) {
    info.sourceExists = fs.existsSync(skillSource);
  }
  let expected = null;
  if (typeof expectedContent === "string") {
    expected = expectedContent;
  } else if (skillSource && info.sourceExists) {
    try {
      expected = renderSkillContent(fs.readFileSync(skillSource, "utf8"), "alt-review");
    } catch {
      expected = null;
    }
  }
  if (expected !== null && info.exists && !info.isSymlink && info.isFile) {
    try {
      info.matchesSource = fs.readFileSync(skillFile, "utf8") === expected;
    } catch {
      info.matchesSource = false;
    }
  }
  return info;
}

function expectedSkillContent(options = {}) {
  if (!options.skillSource || !fs.existsSync(options.skillSource)) return null;
  return renderSkillContent(fs.readFileSync(options.skillSource, "utf8"), skillInvocationFor(options));
}

function listSkillDestinations(home, options = {}) {
  const homeDir = home ? path.resolve(home) : resolveIntegrationHome(options);
  let expected = null;
  try {
    expected = expectedSkillContent(options);
  } catch {
    expected = null;
  }
  return SKILL_DESTINATIONS.flatMap(({ id, folder, label }) => {
    const root = path.join(homeDir, folder, "skills");
    if (id !== "agents") {
      const rootStat = fs.statSync(root, { throwIfNoEntry: false });
      if (!rootStat || !rootStat.isDirectory()) return [];
    }
    const skillDir = path.join(root, SKILL_NAME);
    const skillFile = path.join(skillDir, "SKILL.md");
    const info = inspectSkillTarget(skillFile, options.skillSource, expected);
    const linked = info.dirIsSymlink || info.isSymlink;
    const status = linked ? "linked" : info.exists && !info.isSymlink && info.isFile ? "installed" : "missing";
    return [
      {
        id,
        label,
        path: skillDir,
        file: skillFile,
        ...info,
        linked,
        status,
        installed: status === "installed",
      },
    ];
  });
}

function integrationPaths(options = {}) {
  const homeDir = resolveIntegrationHome(options);
  const binDir = path.join(homeDir, ".local", "bin");
  const skillDir = path.join(homeDir, ".agents", "skills", SKILL_NAME);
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
  let skillDestinations = [];
  let skillSourceError = null;
  try {
    skillDestinations = listSkillDestinations(paths.homeDir, options);
    if (options.skillSource && !fs.existsSync(options.skillSource)) {
      skillSourceError = "Bundled SKILL.md not found: " + options.skillSource;
    }
  } catch (error) {
    skillSourceError = error instanceof Error ? error.message : String(error);
  }
  const agentsSkill = skillDestinations.find((item) => item.id === "agents") || null;
  const skill =
    agentsSkill ||
    {
      ...inspectSkillTarget(paths.skillFile, options.skillSource, null),
      id: "agents",
      label: "~/.agents/skills",
      path: paths.skillDir,
      linked: false,
      status: "missing",
      installed: false,
    };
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
  const wrappersReady =
    platform === "win32"
      ? Boolean(cmd && cmd.exists && cmd.managed && sh.exists && sh.managed)
      : Boolean(sh.exists && sh.managed);
  const skillReady = Boolean(skill && skill.status === "installed" && skill.matchesSource !== false);
  const cliPath = resolveCliCommand(options);
  const invocation = skillInvocationFor(options);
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
    skills: skillDestinations,
    cli: {
      path: cliPath,
      invocation,
      exists: Boolean(cliPath && fs.existsSync(cliPath)),
    },
    installed: wrappersReady && skillReady,
    ...(skillSourceError ? { skillSourceError } : {}),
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

function installSkillIntoDestination(destination, expectedContent) {
  if (destination.dirIsSymlink) {
    return { skipped: { target: destination.path, reason: "symlink-or-junction" } };
  }
  if (destination.isSymlink) {
    return { skipped: { target: destination.file, reason: "symlink" } };
  }
  if (destination.dirExists && !destination.dirIsDirectory) {
    return { skipped: { target: destination.path, reason: "not-a-directory" } };
  }
  if (destination.exists && !destination.isFile) {
    return { skipped: { target: destination.file, reason: "not-a-regular-file" } };
  }
  if (destination.exists) {
    const existing = fs.readFileSync(destination.file, "utf8");
    if (existing === expectedContent) return { unchanged: destination.file };
  }
  writeFileAtomic(destination.file, expectedContent);
  return { changed: destination.file };
}

function installSkillDestination(options = {}, id) {
  const definition = SKILL_DESTINATIONS.find((item) => item.id === id);
  if (!definition) throw new Error("Unknown skill destination: " + id);
  if (!options.skillSource) throw new Error("A bundled SKILL.md source is required.");
  if (!fs.existsSync(options.skillSource)) {
    throw new Error("Bundled SKILL.md not found: " + options.skillSource);
  }
  const platform = options.platform || process.platform;
  const homeDir = resolveIntegrationHome(options);
  const destination = listSkillDestinations(homeDir, options).find((item) => item.id === id);
  if (!destination) throw new Error("That skill destination is unavailable.");
  const expected = renderSkillContent(fs.readFileSync(options.skillSource, "utf8"), skillInvocationFor(options));
  const changed = [];
  const unchanged = [];
  const skipped = [];
  const errors = [];
  try {
    const outcome = installSkillIntoDestination(destination, expected);
    if (outcome.changed) changed.push(outcome.changed);
    else if (outcome.unchanged) unchanged.push(outcome.unchanged);
    else if (outcome.skipped) skipped.push(outcome.skipped);
  } catch (error) {
    errors.push({ target: destination.file, message: error instanceof Error ? error.message : String(error) });
  }
  return {
    ok: errors.length === 0,
    id,
    platform,
    homeDir,
    changed,
    unchanged,
    skipped,
    errors,
    status: getIntegrationStatus(options),
  };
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

  if (!options.skillSource) {
    skipped.push({ target: paths.skillFile, reason: "no-skill-source-provided" });
  } else if (!fs.existsSync(options.skillSource)) {
    errors.push({ target: paths.skillFile, message: "Bundled SKILL.md not found: " + options.skillSource });
  } else {
    let expected = null;
    try {
      expected = renderSkillContent(fs.readFileSync(options.skillSource, "utf8"), skillInvocationFor(options));
    } catch (error) {
      errors.push({
        target: options.skillSource,
        message: error instanceof Error ? error.message : String(error),
      });
    }
    if (expected !== null) {
      const destinations = listSkillDestinations(paths.homeDir, options);
      for (const destination of destinations) {
        const isAgents = destination.id === "agents";
        if (!isAgents && !destination.installed) {
          if (destination.linked) {
            skipped.push({
              target: destination.dirIsSymlink ? destination.path : destination.file,
              reason: destination.dirIsSymlink ? "symlink-or-junction" : "symlink",
            });
          }
          continue;
        }
        if (destination.linked) {
          skipped.push({
            target: destination.dirIsSymlink ? destination.path : destination.file,
            reason: destination.dirIsSymlink ? "symlink-or-junction" : "symlink",
          });
          continue;
        }
        try {
          const outcome = installSkillIntoDestination(destination, expected);
          if (outcome.changed) changed.push(outcome.changed);
          else if (outcome.unchanged) unchanged.push(outcome.unchanged);
          else if (outcome.skipped) skipped.push(outcome.skipped);
        } catch (error) {
          errors.push({
            target: destination.file,
            message: error instanceof Error ? error.message : String(error),
          });
        }
      }
    }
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
  SKILL_COMMAND_ANCHOR,
  SKILL_DESTINATIONS,
  appendWindowsPathEntry,
  buildCliWrappers,
  createWindowsPathAdapter,
  expandWindowsEnv,
  getIntegrationStatus,
  inspectSkillTarget,
  installLocalIntegration,
  installSkillDestination,
  integrationPaths,
  listSkillDestinations,
  parseRegQueryPathOutput,
  pathEntryPresent,
  renderSkillContent,
  resolveCliCommand,
  resolveIntegrationHome,
  skillInvocationFor,
};
