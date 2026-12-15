import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { allowedGhShapes, ghShapesIn } from "../../../test-support/source-scan/gh";
import { ENGINE_FILE, GH_FILE, GITHUB_DIR, ROOT } from "../../../test-support/source-scan/paths";
import {
  restrictedImportsIn,
  spawnShapesIn,
  SPAWNING_FILES,
} from "../../../test-support/source-scan/spawns";

vi.setConfig({ testTimeout: 60_000 });

const RUNNER_FILE = join(ROOT, "src/main/git/runner.ts");
const CLI_INSTALL_FILE = join(ROOT, "src/main/cli-install.ts");

const PLANT_Q_LAUNCHER = `import { spawn } from "node:child_process";
import { createProcessRunner } from "../git/process-runner";
export const viaGh = (gh: string) =>
  createProcessRunner((args, { cwd, env, detached }) =>
    spawn(gh, [...args], { cwd, env, detached, stdio: ["ignore", "pipe", "pipe"] }),
  );`;
const PLANT_R = `
export function plantR(query: string, gh: string): void {
  execFile(gh, ["api", "graphql", "-f", \`query=\${query}\`], () => {});
}`;

describe("never submit: each spawn is its file's one shape", () => {
  const at = (name: string): string => join(GITHUB_DIR, `${name}.ts`);

  it("refuses child_process outside the files that spawn a fixed binary, however it is reached", () => {
    expect(
      ghShapesIn('import { spawn } from "node:child_process";\nspawn("gh", ["pr", "review"]);'),
    ).toEqual(["childProcess"]);
    expect(ghShapesIn('import * as cp from "child_process";')).toEqual(["childProcess"]);
    expect(ghShapesIn('const cp = require("node:child_process");')).toEqual(["childProcess"]);
    expect(ghShapesIn('const cp = await import("child_process");')).toEqual(["childProcess"]);
    expect(ghShapesIn('import { type ChildProcess, spawn } from "node:child_process";')).toEqual([
      "childProcess",
    ]);
    expect(ghShapesIn('import type { ChildProcess } from "node:child_process";')).toEqual([]);
    expect(ghShapesIn('import { type ChildProcess } from "node:child_process";')).toEqual([]);
    expect(allowedGhShapes(join(ROOT, "src/main/github/rest.ts")).has("childProcess")).toBe(false);
  });

  it("refuses a second program through the engine, wherever the launcher is written", () => {
    expect(ghShapesIn(PLANT_Q_LAUNCHER, at("plant-q"))).toContain("childProcess");
    expect(restrictedImportsIn(PLANT_Q_LAUNCHER, at("plant-q"))).toEqual([
      "src/main/git/process-runner.ts: createProcessRunner",
    ]);
    const runner = readFileSync(RUNNER_FILE, "utf8");
    expect(spawnShapesIn(runner, RUNNER_FILE)).toEqual([]);
    expect(
      spawnShapesIn(
        `${runner}\nexport const viaGh = (ghPath: string) =>\n  createProcessRunner((args, { cwd, env, detached }) =>\n    spawn(ghPath, [...args], { cwd, env, detached, stdio: ["ignore", "pipe", "pipe"] }),\n  );`,
        RUNNER_FILE,
      ),
    ).toEqual(["spawns ghPath with [...args]"]);
    expect(spawnShapesIn(runner.replace("[...args]", '["api", ...args]'), RUNNER_FILE)).toEqual([
      'spawns git with ["api", ...args]',
    ]);
  });

  it("refuses a spawn in an allowed file of a program that is not on its list", () => {
    const installer = readFileSync(CLI_INSTALL_FILE, "utf8");
    expect(spawnShapesIn(installer, CLI_INSTALL_FILE)).toEqual([]);
    expect(spawnShapesIn(`${installer}${PLANT_R}`, CLI_INSTALL_FILE)).toEqual([
      'spawns gh with ["api", "graphql", "-f", `query=${query}`]',
    ]);
    expect(
      spawnShapesIn(
        `${installer}\nexecFile(OSASCRIPT, ["-e", "do shell script \\"gh api\\""], () => {});`,
        CLI_INSTALL_FILE,
      ),
    ).toEqual(['spawns /usr/bin/osascript with ["-e", "do shell script \\"gh api\\""]']);
    expect(
      spawnShapesIn(
        installer.replace('rm: "/bin/rm",', 'rm: "/bin/rm",\n  gh: "/opt/homebrew/bin/gh",'),
        CLI_INSTALL_FILE,
      ),
    ).toEqual(["spawns /opt/homebrew/bin/gh with argv"]);
    for (const [planted, problem] of [
      [
        'import * as cp from "node:child_process";\ncp.spawn("gh", ["api"]);',
        "child_process taken as import of *",
      ],
      [
        'import { exec } from "child_process";\nexec("gh api user");',
        "child_process taken as import of exec",
      ],
      ['const cp = await import("node:child_process");', "child_process taken as call of *"],
      ['export { spawn } from "node:child_process";', "child_process taken as export of spawn"],
      [
        'import { execFile } from "node:child_process";\nconst run = execFile;',
        "a spawn passed as a value: execFile",
      ],
      [
        'import { execFile } from "node:child_process";\nexecFile("/bin/rm", argv, { ...options });',
        "options it cannot read",
      ],
      [
        'import { execFile } from "node:child_process";\nexecFile("/bin/rm", argv, { shell: true });',
        "a shell option",
      ],
    ] as const) {
      expect(spawnShapesIn(planted, CLI_INSTALL_FILE), planted).toContain(problem);
    }
  });

  it("holds gh's spawn to ghArgv(call) and the shell's to its one script", () => {
    const gh = readFileSync(GH_FILE, "utf8");
    expect(spawnShapesIn(gh, GH_FILE)).toEqual([]);
    expect(spawnShapesIn(gh.replace("[...ghArgv(call)]", '["api", "-f", body]'), GH_FILE)).toEqual([
      'spawns target.path with ["api", "-f", body]',
    ]);
    const shellFile = join(GITHUB_DIR, "gh", "shell-env.ts");
    const shell = readFileSync(shellFile, "utf8");
    expect(spawnShapesIn(shell, shellFile)).toEqual([]);
    expect(
      spawnShapesIn(shell.replace("spawn(options.shell,", "spawn(options.gh,"), shellFile),
    ).toEqual(['spawns options.gh with ["-ilc", SHELL_SCRIPT]']);
  });

  it("knows no spawning file it has no shapes for", () => {
    expect(
      spawnShapesIn(
        'import { spawnSync } from "node:child_process";\nspawnSync("git", ["status"]);',
        ENGINE_FILE,
      ),
    ).toEqual(['spawns git with ["status"]']);
  });

  it("starts, in each file that may import child_process, only that file's spawns", () => {
    for (const file of SPAWNING_FILES) {
      expect(spawnShapesIn(readFileSync(file, "utf8"), file), relative(ROOT, file)).toEqual([]);
    }
    expect(ghShapesIn(readFileSync(ENGINE_FILE, "utf8"), ENGINE_FILE)).not.toContain(
      "childProcess",
    );
  });
});
