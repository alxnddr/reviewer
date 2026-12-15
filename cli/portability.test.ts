import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  installBundle,
  minimalRepo,
  REPO_ROOT,
  rvw,
  SPAWN_SUITE_TIMEOUT_MS,
  type InstalledCli,
  type RvwResult,
} from "./fixtures";

vi.setConfig({ testTimeout: SPAWN_SUITE_TIMEOUT_MS, hookTimeout: SPAWN_SUITE_TIMEOUT_MS });

let cli: InstalledCli;
const roots: string[] = [];

function repo(): ReturnType<typeof minimalRepo> {
  const created = minimalRepo();
  roots.push(created.path);
  return created;
}

function output(result: RvwResult): string {
  return `${result.stdout}${result.stderr}`;
}

function extraResources(): Record<string, string> {
  const config = readFileSync(join(REPO_ROOT, "electron-builder.yml"), "utf8");
  const block = /^extraResources:[ \t]*\n((?:[ \t#-].*\n|[ \t]*\n)*)/mu.exec(config)?.[1] ?? "";
  const copies: Record<string, string> = {};
  for (const [, from, to] of block.matchAll(
    /^\s*- from: "?([^"\s]+)"?\n\s+to: "?([^"\s]+)"?$/gmu,
  )) {
    if (from !== undefined && to !== undefined) {
      copies[from] = to;
    }
  }
  return copies;
}

const NO_DETECT = "--no-experimental-detect-module";
const detectionCanBeDisabled = spawnSync("node", [NO_DETECT, "-e", ""]).status === 0;

beforeAll(() => {
  cli = installBundle();
  roots.push(cli.root);
  expect(existsSync(cli.bundle)).toBe(true);
  expect(existsSync(join(dirname(dirname(cli.bundle)), "node_modules"))).toBe(false);
});

afterAll(() => {
  for (const root of roots) {
    rmSync(root, { recursive: true, force: true });
  }
});

describe("the distributed bundle declares what it is", () => {
  it("ships a `type: module` beside the bundle rather than relying on Node to guess", () => {
    const manifest: unknown = JSON.parse(
      readFileSync(join(dirname(cli.bundle), "package.json"), "utf8"),
    );
    expect(manifest).toEqual({ type: "module" });
  });

  it("packages that manifest into the app, not only into this suite's install", () => {
    const copies = extraResources();
    expect(copies["dist/rvw.js"]).toBe("cli/rvw.js");
    expect(copies["dist/package.json"]).toBe("cli/package.json");
  });

  it.runIf(detectionCanBeDisabled)("runs on a Node that refuses to guess for it", () => {
    const declared = spawnSync("node", [NO_DETECT, cli.bundle, "schema", "--json"], {
      encoding: "utf8",
    });
    expect(declared.status, declared.stderr).toBe(0);

    const orphan = join(cli.root, "rvw.js");
    cpSync(cli.bundle, orphan);
    const guessed = spawnSync("node", [NO_DETECT, orphan, "schema", "--json"], {
      encoding: "utf8",
    });
    expect(guessed.status, guessed.stdout).toBe(1);
    expect(guessed.stderr).toContain("Cannot use import statement outside a module");
  });

  it("carries a node shebang, not bun's", () => {
    const firstLine = readFileSync(cli.bundle, "utf8").split("\n", 1)[0];
    expect(firstLine).toBe("#!/usr/bin/env node");
  });
});

describe("rvw runs from a repo that is not the Reviewer checkout", () => {
  it("resolves the bundled @pierre/diffs to report a real changed-line universe", () => {
    const foreign = repo();
    expect(existsSync(join(foreign.path, "node_modules"))).toBe(false);

    const result = rvw(cli, foreign, ["diff", "--base", foreign.base, "--json"]);
    expect(result.status, output(result)).toBe(0);
    const files = JSON.parse(result.stdout) as {
      file: string;
      coverable: boolean;
      spans?: { side: string; startLine: number; endLine: number }[];
    }[];
    expect(files.map((file) => file.file)).toEqual(["a.txt"]);
    expect(files[0]?.spans).toEqual([
      { side: "deletions", startLine: 2, endLine: 2 },
      { side: "additions", startLine: 2, endLine: 2 },
      { side: "additions", startLine: 4, endLine: 4 },
    ]);
  });

  it("emits an artifact, then checks it — the authoring loop, entirely outside the checkout", () => {
    const foreign = repo();
    const out = join(foreign.path, "change.reviewer");

    const steps: [readonly string[], string?][] = [
      [["init", "--base", foreign.base]],
      [["add", "overview", "--title", "Capitalise two"], "Two is shouted now."],
      [["add", "finding", "a.txt:2"], "why"],
      [["add", "layer", "All", "a.txt:2-4", "a.txt:2@deletions"]],
      [["emit", "--no-open", "--out", out]],
    ];
    for (const [args, input] of steps) {
      const ran = rvw(cli, foreign, args, input);
      expect(ran.status, `${args.join(" ")}: ${output(ran)}`).toBe(0);
    }

    const checked = rvw(cli, foreign, ["check", out, "--require-complete"]);
    expect(checked.status, output(checked)).toBe(0);
    expect(checked.stdout).toContain("ready to hand over");
  });

  it("prints the schema and the skills it shipped with, not the foreign repo's", () => {
    const foreign = repo();
    mkdirSync(join(foreign.path, "skills", "decoy"), { recursive: true });
    writeFileSync(
      join(foreign.path, "skills", "decoy", "SKILL.md"),
      "---\nname: decoy\ndescription: must never be listed\n---\n",
    );

    const skills = rvw(cli, foreign, ["skills", "--json"]);
    expect(skills.status, output(skills)).toBe(0);
    const listed = JSON.parse(skills.stdout) as { name: string }[];
    expect(listed.map((skill) => skill.name)).toContain("present-review");
    expect(listed.map((skill) => skill.name)).not.toContain("decoy");

    const schema = rvw(cli, foreign, ["schema", "--json"]);
    expect(schema.status, output(schema)).toBe(0);
    expect(JSON.parse(schema.stdout)).toMatchObject({ title: "Reviewer review folder", format: 2 });
  });

  it("reports its version and the file it is running out of, with no package.json anywhere near it", () => {
    const foreign = repo();
    const { version } = JSON.parse(readFileSync(join(REPO_ROOT, "package.json"), "utf8")) as {
      version: string;
    };
    const result = rvw(cli, foreign, ["--version"]);
    expect(result.status, output(result)).toBe(0);
    expect(result.stdout.trim()).toBe(`${version} (${cli.bundle})`);
  });

  it("keeps the 0/1/2 exit contract across the bundle boundary", () => {
    const foreign = repo();
    expect(rvw(cli, foreign, ["frobnicate"]).status).toBe(2);
    expect(rvw(cli, foreign, ["check", join(foreign.path, "missing.reviewer.zip")]).status).toBe(2);
    expect(rvw(cli, foreign, ["open", join(foreign.path, "not-a-review.txt")]).status).toBe(2);

    const unreadable = join(foreign.path, "bad.reviewer");
    mkdirSync(unreadable);
    writeFileSync(join(unreadable, "review.md"), "no front matter\n");
    expect(rvw(cli, foreign, ["check", unreadable]).status).toBe(1);
  });
});
