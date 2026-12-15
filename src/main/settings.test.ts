import { spawn, type ChildProcess } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { parseSettings, readSettings, writeSettings, type SettingsFile } from "./settings";
import { configureAppStore } from "./store";

const MODULE_DIR = dirname(fileURLToPath(import.meta.url));

let tempDirs: string[] = [];

function makeStoreDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "reviewer-settings-"));
  tempDirs.push(dir);
  configureAppStore({ directory: dir });
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs) {
    chmodSync(dir, 0o700);
    rmSync(dir, { recursive: true, force: true });
  }
  tempDirs = [];
  configureAppStore();
});

function settingsPath(dir: string): string {
  return join(dir, "settings.json");
}

function readFile(dir: string): Record<string, unknown> {
  return JSON.parse(readFileSync(settingsPath(dir), "utf8")) as Record<string, unknown>;
}

function writeFile(dir: string, contents: string): void {
  writeFileSync(settingsPath(dir), contents);
}

function restart(dir: string): void {
  configureAppStore({ directory: dir });
}

describe("parseSettings", () => {
  it("parses a valid settings file", () => {
    expect(parseSettings({ theme: "dracula" })).toEqual({ theme: "dracula" });
  });

  it("leaves the theme unset when the field is missing", () => {
    expect(parseSettings({})).toEqual({});
  });

  it("falls back to defaults on a shape that is not a settings object", () => {
    expect(parseSettings(null)).toEqual({});
    expect(parseSettings("dracula")).toEqual({});
  });

  it("carries the first-run flag, and leaves it unset when absent", () => {
    expect(parseSettings({ onboarded: true })).toEqual({ onboarded: true });
    expect(parseSettings({ theme: "dracula" })).toEqual({ theme: "dracula" });
  });

  it("falls back to an unset theme on an unknown or removed value", () => {
    expect(parseSettings({ theme: "solarized" })).toEqual({});
    expect(parseSettings({ theme: "system" })).toEqual({});
  });

  it("ignores keys another owner put in the same file", () => {
    expect(parseSettings({ theme: "nord", window: { width: 1280 } })).toEqual({ theme: "nord" });
  });

  it("loses one hand-edited value, not the file", () => {
    expect(parseSettings({ theme: "nord", diffFontSize: "big", onboarded: "yes" })).toEqual({
      theme: "nord",
    });
  });
});

describe("readSettings / writeSettings", () => {
  it("round-trips the theme and the first-run flag across a restart", () => {
    const dir = makeStoreDir();
    writeSettings({ theme: "dracula", onboarded: true });

    restart(dir);
    expect(readSettings()).toEqual({ theme: "dracula", onboarded: true });
  });

  it("adopts a settings.json written by the pre-store build", () => {
    const dir = makeStoreDir();
    writeFile(dir, `${JSON.stringify({ theme: "nord", onboarded: true }, null, 2)}\n`);

    expect(readSettings()).toEqual({ theme: "nord", onboarded: true });

    writeSettings({ ...readSettings(), theme: "dracula" });
    restart(dir);
    expect(readSettings()).toEqual({ theme: "dracula", onboarded: true });
  });

  it("starts from defaults on a corrupt file, and repairs it on the next write", () => {
    const dir = makeStoreDir();
    writeFile(dir, '{"theme":"dra');

    expect(readSettings()).toEqual({});

    writeSettings({ theme: "nord" });
    restart(dir);
    expect(readSettings()).toEqual({ theme: "nord" });
    expect(readFile(dir)).toEqual({ theme: "nord" });
  });

  it("creates the settings directory when it does not exist yet", () => {
    const dir = join(makeStoreDir(), "nested", "userData");
    configureAppStore({ directory: dir });

    expect(readSettings()).toEqual({});

    writeSettings({ onboarded: true });
    restart(dir);
    expect(readSettings()).toEqual({ onboarded: true });
  });

  it("keeps the choice in memory when the filesystem refuses the write", () => {
    if (process.getuid?.() === 0) {
      return;
    }
    const dir = makeStoreDir();
    writeSettings({ theme: "nord" });
    chmodSync(dir, 0o500);

    expect(() => writeSettings({ theme: "dracula", onboarded: true })).toThrow();
    expect(readSettings()).toEqual({ theme: "dracula", onboarded: true });

    chmodSync(dir, 0o700);
    expect(readFile(dir)).toEqual({ theme: "nord" });
    writeSettings(readSettings());
    restart(dir);
    expect(readSettings()).toEqual({ theme: "dracula", onboarded: true });
  });

  it("reads the file once and answers later calls from memory", () => {
    const dir = makeStoreDir();
    writeSettings({ theme: "dracula" });
    expect(readSettings()).toEqual({ theme: "dracula" });

    writeFile(dir, JSON.stringify({ theme: "nord" }));
    expect(readSettings()).toEqual({ theme: "dracula" });

    restart(dir);
    expect(readSettings()).toEqual({ theme: "nord" });
  });

  it("carries through keys owned by another part of the app", () => {
    const dir = makeStoreDir();
    writeFile(dir, JSON.stringify({ theme: "nord", window: { width: 1440, maximized: true } }));

    writeSettings({ ...readSettings(), onboarded: true });

    expect(readFile(dir)).toEqual({
      theme: "nord",
      onboarded: true,
      window: { width: 1440, maximized: true },
    });
  });

  it("drops a preference that the written value no longer carries", () => {
    const dir = makeStoreDir();
    writeSettings({ theme: "nord", onboarded: true });

    writeSettings({ theme: "nord" });

    expect(readFile(dir)).toEqual({ theme: "nord" });
  });
});

const PADDING = "x".repeat(1024 * 1024);

function writerScript(dir: string): string {
  return [
    `import { configureAppStore } from ${JSON.stringify(join(MODULE_DIR, "store.ts"))};`,
    `import { writeSettings } from ${JSON.stringify(join(MODULE_DIR, "settings.ts"))};`,
    `configureAppStore({ directory: ${JSON.stringify(dir)} });`,
    `const themes = ["dracula", "nord"];`,
    `let n = 0;`,
    `writeSettings({ theme: "dracula", onboarded: true });`,
    `process.stdout.write("ready\\n");`,
    `for (;;) {`,
    `  writeSettings({ theme: themes[n++ % themes.length], onboarded: true });`,
    `}`,
  ].join("\n");
}

type Writer = { process: ChildProcess; failure: () => string };

async function startWriter(dir: string, index: number): Promise<Writer> {
  const script = join(dir, `writer-${index}.ts`);
  writeFileSync(script, writerScript(dir));
  const child = spawn("bun", [script], { stdio: ["ignore", "pipe", "pipe"] });
  let stderr = "";
  child.stderr?.setEncoding("utf8");
  child.stderr?.on("data", (chunk: string) => {
    stderr += chunk;
  });
  await new Promise<void>((resolve, reject) => {
    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      if (chunk.includes("ready")) {
        resolve();
      }
    });
    child.on("exit", () =>
      reject(new Error(`settings writer died before its first write:\n${stderr}`)),
    );
    child.on("error", reject);
  });
  return { process: child, failure: () => `settings writer died mid-run:\n${stderr}` };
}

async function expectStillWriting(writer: Writer): Promise<void> {
  await delay(0);
  expect(writer.process.exitCode, writer.failure()).toBeNull();
}

function kill({ process: child }: Writer): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    child.on("exit", () => resolve());
    child.kill("SIGKILL");
  });
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function expectIntact(dir: string): void {
  const raw = readFileSync(settingsPath(dir), "utf8");
  let parsed: unknown;
  expect(() => {
    parsed = JSON.parse(raw);
  }, `settings.json was left unparseable (${raw.length} bytes)`).not.toThrow();
  const settings: SettingsFile = parseSettings(parsed);
  expect(settings.onboarded).toBe(true);
  expect(settings.theme === "dracula" || settings.theme === "nord").toBe(true);
  expect((parsed as Record<string, unknown>).padding).toBe(PADDING);
}

describe("settings durability", () => {
  it("replaces the file instead of truncating it in place", () => {
    const dir = makeStoreDir();
    writeSettings({ theme: "nord" });
    const first = statSync(settingsPath(dir)).ino;

    writeSettings({ theme: "dracula" });

    expect(statSync(settingsPath(dir)).ino).not.toBe(first);
  });

  it("survives a SIGKILL landing mid-write", async () => {
    const dir = makeStoreDir();
    writeFile(dir, JSON.stringify({ padding: PADDING }));

    for (let attempt = 0; attempt < 6; attempt++) {
      const writer = await startWriter(dir, attempt);
      const deadline = Date.now() + 100;
      while (Date.now() < deadline) {
        expectIntact(dir);
      }
      await expectStillWriting(writer);
      await kill(writer);
      expectIntact(dir);
    }
  }, 30_000);

  it("stays readable while several processes write it at once", async () => {
    const dir = makeStoreDir();
    writeFile(dir, JSON.stringify({ padding: PADDING }));

    const writers = await Promise.all([0, 1, 2].map((index) => startWriter(dir, index)));
    try {
      for (let sample = 0; sample < 40; sample++) {
        expectIntact(dir);
        await delay(5);
      }
      for (const writer of writers) {
        await expectStillWriting(writer);
      }
    } finally {
      await Promise.all(writers.map((writer) => kill(writer)));
    }
    expectIntact(dir);
  }, 30_000);
});
