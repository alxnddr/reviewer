import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseSettings, readSettings, writeSettings } from "./settings";
import { configureAppStore } from "./store";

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

  it("falls back to an unset theme on an unknown or removed value", () => {
    expect(parseSettings({ theme: "solarized" })).toEqual({});
    expect(parseSettings({ theme: "system" })).toEqual({});
  });

  it("ignores keys another owner put in the same file", () => {
    expect(parseSettings({ theme: "nord", window: { width: 1280 } })).toEqual({ theme: "nord" });
  });

  it("loses one hand-edited value, not the file", () => {
    expect(parseSettings({ theme: "nord", diffFontSize: "big", diffWrap: "yes" })).toEqual({
      theme: "nord",
    });
  });
});

describe("readSettings / writeSettings", () => {
  it("round-trips the settings across a restart", () => {
    const dir = makeStoreDir();
    writeSettings({ theme: "dracula", diffWrap: true });

    restart(dir);
    expect(readSettings()).toEqual({ theme: "dracula", diffWrap: true });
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

  it("keeps the choice in memory when the filesystem refuses the write", () => {
    if (process.getuid?.() === 0) {
      return;
    }
    const dir = makeStoreDir();
    writeSettings({ theme: "nord" });
    chmodSync(dir, 0o500);

    expect(() => writeSettings({ theme: "dracula", diffWrap: true })).toThrow();
    expect(readSettings()).toEqual({ theme: "dracula", diffWrap: true });

    chmodSync(dir, 0o700);
    expect(readFile(dir)).toEqual({ theme: "nord" });
    writeSettings(readSettings());
    restart(dir);
    expect(readSettings()).toEqual({ theme: "dracula", diffWrap: true });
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

    writeSettings({ ...readSettings(), diffWrap: true });

    expect(readFile(dir)).toEqual({
      theme: "nord",
      diffWrap: true,
      window: { width: 1440, maximized: true },
    });
  });

  it("drops a preference that the written value no longer carries", () => {
    const dir = makeStoreDir();
    writeSettings({ theme: "nord", diffWrap: true });

    writeSettings({ theme: "nord" });

    expect(readFile(dir)).toEqual({ theme: "nord" });
  });
});
