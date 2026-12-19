import { createHash } from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const integration = require("../local-integration.cjs");

let tempRoot: string;
let homeDir: string;
let appExecutable: string;
let cliMain: string;
let skillSource: string;
let sourceSkill: string;

function createFakePathAdapter(initial = "") {
  let current = initial;
  let writes = 0;
  return {
    kind: "REG_EXPAND_SZ",
    readPath() {
      return current;
    },
    writePath(value: string) {
      writes += 1;
      current = value;
    },
    get current() {
      return current;
    },
    get writes() {
      return writes;
    },
  };
}

function expectedSkill(invocation: string) {
  return sourceSkill.replace("**CLI command:** `alt-review`", () => "**CLI command:** `" + invocation + "`");
}

function snapshotRealUserState() {
  const realHome = os.homedir();
  const targets = [
    path.join(realHome, ".local", "bin", "alt-review.cmd"),
    path.join(realHome, ".local", "bin", "alt-review"),
    path.join(realHome, ".agents", "skills", "alt-review"),
  ];
  return targets.map((target) => {
    try {
      const stat = fs.lstatSync(target);
      const record: Record<string, unknown> = {
        target,
        exists: true,
        isSymlink: stat.isSymbolicLink(),
        isDirectory: stat.isDirectory(),
        mtimeMs: stat.mtimeMs,
      };
      if (stat.isDirectory()) {
        const skillFile = path.join(target, "SKILL.md");
        record.skill = fs.existsSync(skillFile) ? fs.readFileSync(skillFile, "utf8") : null;
      } else if (stat.isFile()) {
        record.hash = createHash("sha256").update(fs.readFileSync(target)).digest("hex");
      }
      return record;
    } catch {
      return { target, exists: false };
    }
  });
}

beforeEach(() => {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "alt-review-integration-test-"));
  homeDir = path.join(tempRoot, "home");
  appExecutable = path.join(tempRoot, "Alt Review", "Alt Review.exe");
  cliMain = path.join(tempRoot, "runtime", "node_modules", "@alt-review", "cli", "dist", "main.js");
  skillSource = path.join(tempRoot, "bundled", "skills", "alt-review", "SKILL.md");
  fs.mkdirSync(path.dirname(appExecutable), { recursive: true });
  fs.writeFileSync(appExecutable, "fake packaged executable", "utf8");
  fs.mkdirSync(path.dirname(cliMain), { recursive: true });
  fs.writeFileSync(cliMain, "// fake cli entry", "utf8");
  fs.mkdirSync(path.dirname(skillSource), { recursive: true });
  sourceSkill =
    "---\nname: alt-review\ndescription: test\n---\n\n# Alt Review\n\n**CLI command:** `alt-review`\n\nBody.\n";
  fs.writeFileSync(skillSource, sourceSkill, "utf8");
});

afterEach(() => {
  fs.rmSync(tempRoot, { recursive: true, force: true });
});

describe("local-integration wrappers", () => {
  it("builds quiet ELECTRON_RUN_AS_NODE wrappers for Windows and POSIX shells", () => {
    const wrappers = integration.buildCliWrappers({ appExecutable, cliMain });
    expect(wrappers.cmd).toContain("rem managed-by=alt-review-desktop");
    expect(wrappers.cmd).toContain('set "ELECTRON_RUN_AS_NODE=1"');
    expect(wrappers.cmd).toContain("--no-warnings=ExperimentalWarning");
    expect(wrappers.cmd).toContain("%*");
    expect(wrappers.cmd).toContain(appExecutable);
    expect(wrappers.cmd).toContain(cliMain);
    expect(wrappers.cmd).toContain("exit /b %ERRORLEVEL%");

    expect(wrappers.sh.startsWith("#!/bin/sh")).toBe(true);
    expect(wrappers.sh).toContain("# managed-by=alt-review-desktop");
    expect(wrappers.sh).toContain("ELECTRON_RUN_AS_NODE=1 exec");
    expect(wrappers.sh).toContain("--no-warnings=ExperimentalWarning");
    expect(wrappers.sh).toContain('"$@"');
    expect(wrappers.sh).not.toContain("\\");
    expect(() => integration.buildCliWrappers({ appExecutable: "", cliMain })).toThrow();
  });

  it("parses and merges Windows user PATH entries idempotently", () => {
    const regOutput =
      "\r\nHKEY_CURRENT_USER\\Environment\r\n    Path    REG_EXPAND_SZ    C:\\Tools;%USERPROFILE%\\bin\r\n\r\n";
    expect(integration.parseRegQueryPathOutput(regOutput)).toBe("C:\\Tools;%USERPROFILE%\\bin");
    expect(integration.parseRegQueryPathOutput("")).toBe("");

    const env = { USERPROFILE: "C:\\Users\\Tester" };
    expect(integration.pathEntryPresent("C:\\Tools;%USERPROFILE%\\.local\\bin", integration.PATH_ENTRY, env)).toBe(true);
    expect(integration.pathEntryPresent("C:\\Tools;C:\\Users\\Tester\\.local\\bin", integration.PATH_ENTRY, env)).toBe(true);
    expect(integration.pathEntryPresent("%userprofile%\\.local\\bin", integration.PATH_ENTRY, env)).toBe(true);
    expect(integration.pathEntryPresent("C:\\Windows\\System32", integration.PATH_ENTRY, env)).toBe(false);

    expect(integration.appendWindowsPathEntry("C:\\Windows\\System32;", integration.PATH_ENTRY, env)).toBe(
      "C:\\Windows\\System32;%USERPROFILE%\\.local\\bin",
    );
    expect(integration.appendWindowsPathEntry("", integration.PATH_ENTRY, env)).toBe("%USERPROFILE%\\.local\\bin");
    expect(integration.appendWindowsPathEntry("C:\\Tools;%USERPROFILE%\\.local\\bin", integration.PATH_ENTRY, env)).toBeNull();
  });

  it("resolves the integration home from explicit option, env override, then real home", () => {
    expect(integration.resolveIntegrationHome({ homeDir })).toBe(path.resolve(homeDir));
    expect(
      integration.resolveIntegrationHome({ env: { ALT_REVIEW_INTEGRATION_HOME: path.join(tempRoot, "isolated") } }),
    ).toBe(path.resolve(path.join(tempRoot, "isolated")));
    expect(integration.resolveIntegrationHome({ homeDir, env: { ALT_REVIEW_INTEGRATION_HOME: "ignored" } })).toBe(
      path.resolve(homeDir),
    );
    expect(integration.resolveIntegrationHome({ env: {} })).toBe(os.homedir());
  });
});

describe("local-integration skill destinations", () => {
  it("discovers optional harness skill destinations only when their skills directory exists", () => {
    const realBefore = snapshotRealUserState();
    const options = { platform: "darwin", homeDir, skillSource };
    const agentsOnly = integration.listSkillDestinations(homeDir, options);
    expect(agentsOnly.map((item: { id: string }) => item.id)).toEqual(["agents"]);
    expect(agentsOnly[0].status).toBe("missing");
    expect(agentsOnly[0].installed).toBe(false);

    for (const folder of [".claude", ".codex", ".gemini"]) {
      fs.mkdirSync(path.join(homeDir, folder, "skills"), { recursive: true });
    }
    const all = integration.listSkillDestinations(homeDir, options);
    expect(all.map((item: { id: string }) => item.id)).toEqual(["agents", "claude", "codex", "gemini"]);
    expect(all.map((item: { label: string }) => item.label)).toEqual([
      "~/.agents/skills",
      "Claude Code",
      "Codex",
      "Gemini CLI",
    ]);
    expect(all.every((item: { status: string }) => item.status === "missing")).toBe(true);
    expect(all.map((item: { path: string }) => item.path)).toEqual([
      path.join(homeDir, ".agents", "skills", "alt-review"),
      path.join(homeDir, ".claude", "skills", "alt-review"),
      path.join(homeDir, ".codex", "skills", "alt-review"),
      path.join(homeDir, ".gemini", "skills", "alt-review"),
    ]);
    expect(snapshotRealUserState()).toEqual(realBefore);
  });

  it("writes the real runtime CLI invocation into SKILL.md and refreshes installed targets after moving the folder", () => {
    const realBefore = snapshotRealUserState();
    fs.mkdirSync(path.join(homeDir, ".claude", "skills"), { recursive: true });
    fs.mkdirSync(path.join(homeDir, ".codex", "skills"), { recursive: true });
    const adapter = createFakePathAdapter("%USERPROFILE%\\.local\\bin");
    const baseOptions = {
      platform: "win32",
      homeDir,
      appExecutable,
      cliMain,
      skillSource,
      pathAdapter: adapter,
      env: { ...process.env, USERPROFILE: homeDir },
    };

    const first = integration.installLocalIntegration(baseOptions);
    expect(first.ok).toBe(true);
    expect(first.errors).toEqual([]);
    const inv1 = integration.skillInvocationFor(baseOptions);
    const rootCmd1 = path.join(path.dirname(appExecutable), "alt-review.cmd");
    expect(inv1).toBe("& '" + rootCmd1 + "'");
    const agentsFile = path.join(homeDir, ".agents", "skills", "alt-review", "SKILL.md");
    const claudeFile = path.join(homeDir, ".claude", "skills", "alt-review", "SKILL.md");
    const codexFile = path.join(homeDir, ".codex", "skills", "alt-review", "SKILL.md");
    const agentsText = fs.readFileSync(agentsFile, "utf8");
    expect(agentsText).toBe(expectedSkill(inv1));
    expect(agentsText).not.toBe(sourceSkill);
    expect(agentsText).toContain("**CLI command:** `& '");
    expect(fs.existsSync(claudeFile)).toBe(false);
    expect(fs.existsSync(codexFile)).toBe(false);

    const claudeInstall = integration.installSkillDestination(baseOptions, "claude");
    expect(claudeInstall.ok).toBe(true);
    expect(claudeInstall.changed).toContain(claudeFile);
    expect(fs.readFileSync(claudeFile, "utf8")).toBe(expectedSkill(inv1));
    const statusAfter = integration.getIntegrationStatus(baseOptions);
    expect(
      statusAfter.skills.map((item: { id: string; status: string }) => [item.id, item.status]),
    ).toEqual([
      ["agents", "installed"],
      ["claude", "installed"],
      ["codex", "missing"],
    ]);

    const movedExecutable = path.join(tempRoot, "Moved", "AltReview", "Alt Review.exe");
    fs.mkdirSync(path.dirname(movedExecutable), { recursive: true });
    fs.writeFileSync(movedExecutable, "moved executable", "utf8");
    const movedRootCmd = path.join(path.dirname(movedExecutable), "alt-review.cmd");
    fs.writeFileSync(movedRootCmd, "@echo off\r\n", "utf8");
    const movedOptions = {
      ...baseOptions,
      appExecutable: movedExecutable,
      pathAdapter: createFakePathAdapter(adapter.current),
    };
    const inv2 = integration.skillInvocationFor(movedOptions);
    expect(inv2).toBe("& '" + movedRootCmd + "'");
    expect(inv2).not.toBe(inv1);

    const refresh = integration.installLocalIntegration(movedOptions);
    expect(refresh.ok).toBe(true);
    expect(refresh.changed).toEqual(expect.arrayContaining([agentsFile, claudeFile]));
    expect(fs.readFileSync(agentsFile, "utf8")).toBe(expectedSkill(inv2));
    expect(fs.readFileSync(claudeFile, "utf8")).toBe(expectedSkill(inv2));
    expect(fs.existsSync(codexFile)).toBe(false);
    const movedWrapper = path.join(homeDir, ".local", "bin", "alt-review.cmd");
    expect(fs.readFileSync(movedWrapper, "utf8")).toContain(movedExecutable);

    const statusMoved = integration.getIntegrationStatus(movedOptions);
    expect(statusMoved.cli).toEqual({
      path: movedRootCmd,
      invocation: inv2,
      exists: true,
    });
    for (const dest of statusMoved.skills) {
      if (dest.status === "installed") expect(dest.matchesSource).toBe(true);
    }
    expect(snapshotRealUserState()).toEqual(realBefore);
  });

  it("installs Windows wrappers, PATH entry and Skill into an isolated home without touching real user files", () => {
    const realBefore = snapshotRealUserState();
    const adapter = createFakePathAdapter("C:\\Windows\\System32");
    const options = {
      platform: "win32",
      homeDir,
      appExecutable,
      cliMain,
      skillSource,
      pathAdapter: adapter,
      env: { ...process.env, USERPROFILE: homeDir },
    };

    const first = integration.installLocalIntegration(options);
    expect(first.ok).toBe(true);
    expect(first.errors).toEqual([]);
    const binDir = path.join(homeDir, ".local", "bin");
    const cmdPath = path.join(binDir, "alt-review.cmd");
    const shPath = path.join(binDir, "alt-review");
    const skillFile = path.join(homeDir, ".agents", "skills", "alt-review", "SKILL.md");
    expect(first.changed).toEqual(expect.arrayContaining([cmdPath, shPath, "HKCU\\Environment\\Path", skillFile]));
    expect(adapter.writes).toBe(1);
    expect(adapter.current).toBe("C:\\Windows\\System32;%USERPROFILE%\\.local\\bin");
    const wrappers = integration.buildCliWrappers({ appExecutable, cliMain });
    expect(fs.readFileSync(cmdPath, "utf8")).toBe(wrappers.cmd);
    expect(fs.readFileSync(shPath, "utf8")).toBe(wrappers.sh);
    const invocation = integration.skillInvocationFor(options);
    expect(fs.readFileSync(skillFile, "utf8")).toBe(expectedSkill(invocation));
    expect(first.status.installed).toBe(true);
    expect(first.status.wrappers.cmd.managed).toBe(true);
    expect(first.status.wrappers.sh.managed).toBe(true);
    expect(first.status.path.present).toBe(true);
    expect(first.status.skill.matchesSource).toBe(true);

    const secondAdapter = createFakePathAdapter(adapter.current);
    const second = integration.installLocalIntegration({ ...options, pathAdapter: secondAdapter });
    expect(second.ok).toBe(true);
    expect(second.changed).toEqual([]);
    expect(second.unchanged).toEqual(expect.arrayContaining([cmdPath, shPath, skillFile]));
    expect(second.skipped).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ target: "HKCU\\Environment\\Path", reason: "already-present" }),
      ]),
    );
    expect(secondAdapter.writes).toBe(0);
    expect(snapshotRealUserState()).toEqual(realBefore);
  });

  it("preserves unmanaged wrappers and developer Skill junctions", () => {
    const realBefore = snapshotRealUserState();
    const binDir = path.join(homeDir, ".local", "bin");
    fs.mkdirSync(binDir, { recursive: true });
    const cmdPath = path.join(binDir, "alt-review.cmd");
    fs.writeFileSync(cmdPath, "rem developer wrapper pointing to source checkout\r\n", "utf8");

    const devSkillDir = path.join(tempRoot, "dev-skill");
    fs.mkdirSync(devSkillDir, { recursive: true });
    const devSkillFile = path.join(devSkillDir, "SKILL.md");
    fs.writeFileSync(devSkillFile, "# developer linked skill\n", "utf8");
    const skillsParent = path.join(homeDir, ".agents", "skills");
    fs.mkdirSync(skillsParent, { recursive: true });
    const skillDir = path.join(skillsParent, "alt-review");
    fs.symlinkSync(devSkillDir, skillDir, process.platform === "win32" ? "junction" : "dir");

    const adapter = createFakePathAdapter("%USERPROFILE%\\.local\\bin");
    const report = integration.installLocalIntegration({
      platform: "win32",
      homeDir,
      appExecutable,
      cliMain,
      skillSource,
      pathAdapter: adapter,
      env: { ...process.env, USERPROFILE: homeDir },
    });
    expect(report.ok).toBe(true);
    expect(report.skipped).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ target: cmdPath, reason: "existing-unmanaged-file" }),
        expect.objectContaining({ target: skillDir, reason: "symlink-or-junction" }),
        expect.objectContaining({ target: "HKCU\\Environment\\Path", reason: "already-present" }),
      ]),
    );
    expect(fs.readFileSync(cmdPath, "utf8")).toBe("rem developer wrapper pointing to source checkout\r\n");
    expect(fs.readFileSync(devSkillFile, "utf8")).toBe("# developer linked skill\n");
    expect(fs.lstatSync(skillDir).isSymbolicLink()).toBe(true);
    expect(fs.readFileSync(path.join(binDir, "alt-review"), "utf8")).toContain("managed-by=alt-review-desktop");
    expect(adapter.writes).toBe(0);
    expect(report.status.installed).toBe(false);
    expect(report.status.skill.status).toBe("linked");
    expect(snapshotRealUserState()).toEqual(realBefore);
  });

  it("skips symlinked harness destinations instead of overwriting them", () => {
    const realBefore = snapshotRealUserState();
    const devDir = path.join(tempRoot, "dev-linked-skill");
    fs.mkdirSync(devDir, { recursive: true });
    const devSkillFile = path.join(devDir, "SKILL.md");
    fs.writeFileSync(devSkillFile, "# developer shared skill\n", "utf8");
    const linkType = process.platform === "win32" ? "junction" : "dir";
    const linkedDirs: string[] = [];
    for (const folder of [".claude", ".codex"]) {
      const skillsRoot = path.join(homeDir, folder, "skills");
      fs.mkdirSync(skillsRoot, { recursive: true });
      const linkedDir = path.join(skillsRoot, "alt-review");
      fs.symlinkSync(devDir, linkedDir, linkType);
      linkedDirs.push(linkedDir);
    }
    const options = {
      platform: "win32",
      homeDir,
      appExecutable,
      cliMain,
      skillSource,
      pathAdapter: createFakePathAdapter("%USERPROFILE%\\.local\\bin"),
      env: { ...process.env, USERPROFILE: homeDir },
    };
    const listed = integration.listSkillDestinations(homeDir, options);
    expect(listed.find((item: { id: string }) => item.id === "claude").status).toBe("linked");
    expect(listed.find((item: { id: string }) => item.id === "codex").status).toBe("linked");

    const claudeInstall = integration.installSkillDestination(options, "claude");
    expect(claudeInstall.ok).toBe(true);
    expect(claudeInstall.changed).toEqual([]);
    expect(claudeInstall.skipped).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ target: linkedDirs[0], reason: "symlink-or-junction" }),
      ]),
    );

    const report = integration.installLocalIntegration(options);
    expect(report.ok).toBe(true);
    expect(report.skipped).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ target: linkedDirs[0], reason: "symlink-or-junction" }),
        expect.objectContaining({ target: linkedDirs[1], reason: "symlink-or-junction" }),
      ]),
    );
    expect(fs.readFileSync(devSkillFile, "utf8")).toBe("# developer shared skill\n");
    for (const dir of linkedDirs) {
      expect(fs.lstatSync(dir).isSymbolicLink()).toBe(true);
      expect(fs.readFileSync(path.join(dir, "SKILL.md"), "utf8")).toBe("# developer shared skill\n");
    }
    const agentsFile = path.join(homeDir, ".agents", "skills", "alt-review", "SKILL.md");
    expect(fs.readFileSync(agentsFile, "utf8")).toBe(expectedSkill(integration.skillInvocationFor(options)));
    expect(snapshotRealUserState()).toEqual(realBefore);
  });

  it("installs a POSIX shell wrapper and Skill for macOS/Linux", () => {
    const realBefore = snapshotRealUserState();
    const options = {
      platform: "darwin",
      homeDir,
      appExecutable: "/Applications/Alt Review.app/Contents/MacOS/Alt Review",
      cliMain: "/Applications/Alt Review.app/Contents/Resources/runtime/node_modules/@alt-review/cli/dist/main.js",
      skillSource,
    };
    const report = integration.installLocalIntegration(options);
    expect(report.ok).toBe(true);
    const binDir = path.join(homeDir, ".local", "bin");
    expect(fs.existsSync(path.join(binDir, "alt-review.cmd"))).toBe(false);
    const shPath = path.join(binDir, "alt-review");
    const content = fs.readFileSync(shPath, "utf8");
    expect(content).toContain('exec "/Applications/Alt Review.app/Contents/MacOS/Alt Review"');
    expect(content).toContain("--no-warnings=ExperimentalWarning");
    expect(content).toContain('"$@"');
    if (process.platform !== "win32") {
      expect(fs.statSync(shPath).mode & 0o111).toBeGreaterThan(0);
    }
    const skillFile = path.join(homeDir, ".agents", "skills", "alt-review", "SKILL.md");
    const expectedCli = path.resolve("/Applications/Alt Review.app/Contents/Resources/bin/alt-review");
    const invocation = integration.skillInvocationFor(options);
    expect(invocation).toBe("'" + expectedCli + "'");
    expect(fs.readFileSync(skillFile, "utf8")).toBe(expectedSkill(invocation));
    expect(report.status.installed).toBe(true);
    expect(report.status.path.present).toBeNull();
    expect(report.status.cli.path).toBe(expectedCli);
    expect(snapshotRealUserState()).toEqual(realBefore);
  });
});
