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
  fs.writeFileSync(skillSource, "---\nname: alt-review\ndescription: test\n---\n# Alt Review\n", "utf8");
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

describe("local-integration install", () => {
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
    expect(fs.readFileSync(skillFile, "utf8")).toBe(fs.readFileSync(skillSource, "utf8"));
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
    expect(snapshotRealUserState()).toEqual(realBefore);
  });

  it("installs a POSIX shell wrapper and Skill for macOS/Linux", () => {
    const realBefore = snapshotRealUserState();
    const report = integration.installLocalIntegration({
      platform: "darwin",
      homeDir,
      appExecutable: "/Applications/Alt Review.app/Contents/MacOS/Alt Review",
      cliMain: "/Applications/Alt Review.app/Contents/Resources/runtime/node_modules/@alt-review/cli/dist/main.js",
      skillSource,
    });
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
    expect(fs.readFileSync(skillFile, "utf8")).toBe(fs.readFileSync(skillSource, "utf8"));
    expect(report.status.installed).toBe(true);
    expect(report.status.path.present).toBeNull();
    expect(snapshotRealUserState()).toEqual(realBefore);
  });
});
