import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  home: "",
  appPath: "",
  calls: [] as { bin: string; argv: readonly string[] }[],
  refuseUnprivileged: false,
}));

vi.mock("node:child_process", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:child_process")>()),
  execFile: (bin: string, argv: readonly string[], done: (error: Error | null) => void) => {
    mocks.calls.push({ bin, argv });
    const elevated = bin.endsWith("osascript");
    done(mocks.refuseUnprivileged && !elevated ? new Error("Permission denied") : null);
  },
}));
vi.mock("node:os", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:os")>()),
  homedir: () => mocks.home,
}));
vi.mock("electron", () => ({
  app: { isPackaged: false, getAppPath: () => mocks.appPath },
  BrowserWindow: { getFocusedWindow: () => null },
  dialog: { showMessageBox: vi.fn().mockResolvedValue({}) },
}));

const { cliStatus, installCli } = await import("./cli-install");

let root = "";

function makeHome(name: string): void {
  mocks.home = join(root, name);
  mocks.appPath = join(mocks.home, "Reviewer");
  mkdirSync(join(mocks.appPath, "dist"), { recursive: true });
  writeFileSync(
    join(mocks.appPath, "dist", "rvw.js"),
    `process.stdout.write("bundle " + process.argv.slice(2).join(" "));\n`,
  );
}

function plantRival(): string {
  const rival = join(mocks.home, ".local", "bin", "rvw");
  mkdirSync(dirname(rival), { recursive: true });
  writeFileSync(rival, "#!/bin/sh\necho some other rvw\n");
  return rival;
}

function stagedShim(): string {
  const copy = mocks.calls.find((call) => call.bin.endsWith("/cp"));
  return copy?.argv[1] ?? "";
}

function elevatedScripts(): string[] {
  return mocks.calls
    .filter((call) => call.bin.endsWith("osascript"))
    .map((call) =>
      /^do shell script "(.*)" with administrator privileges$/su.exec(call.argv[1] ?? ""),
    )
    .map((match) => (match?.[1] ?? "").replaceAll(/\\(.)/gsu, "$1"));
}

function runElevatedForReal(): void {
  const script = elevatedScripts().find((candidate) => candidate.includes(root));
  expect(script).toBeDefined();
  execFileSync("/bin/sh", ["-c", script ?? ""]);
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "reviewer-cli-install-"));
  mocks.calls = [];
  mocks.refuseUnprivileged = false;
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  const staged = stagedShim();
  if (staged) {
    rmSync(dirname(staged), { recursive: true, force: true });
  }
});

describe("installing the rvw launcher", () => {
  it("hands each step to the OS as argv, with no shell to re-read the paths", async () => {
    makeHome("plain");

    await installCli();

    expect(mocks.calls.slice(0, 3)).toEqual([
      { bin: "/bin/mkdir", argv: ["-p", "/usr/local/bin"] },
      { bin: "/bin/cp", argv: ["-f", stagedShim(), "/usr/local/bin/rvw"] },
      { bin: "/bin/chmod", argv: ["755", "/usr/local/bin/rvw"] },
    ]);
    for (const call of mocks.calls) {
      expect(call.argv).not.toContain("-c");
    }
  });

  it("stages a shim a real shell runs, from a home directory with an apostrophe in it", async () => {
    makeHome("O'Brien");

    await installCli();

    const output = execFileSync("/bin/sh", [stagedShim(), "hello"], { encoding: "utf8" });
    expect(output).toBe("bundle hello");
  });

  it("quotes the admin prompt's command so the shell reads the paths back whole", async () => {
    makeHome("O'Brien");
    const rival = plantRival();
    mocks.refuseUnprivileged = true;

    await installCli();
    runElevatedForReal();

    expect(readFileSync(rival, "utf8")).toBe(readFileSync(stagedShim(), "utf8"));
  });

  it("knows its own shim again once installed, so a second run has nothing to take over", async () => {
    makeHome("O'Brien");
    plantRival();
    mocks.refuseUnprivileged = true;

    await installCli();
    runElevatedForReal();

    expect(cliStatus().shadowedBy).toBeNull();
  });
});
