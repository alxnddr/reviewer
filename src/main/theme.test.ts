import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const electron = vi.hoisted(() => ({
  nativeTheme: { themeSource: "system", shouldUseDarkColors: false },
}));
vi.mock("electron", () => ({ nativeTheme: electron.nativeTheme, default: {} }));

import { configureAppStore } from "./store";
import { applyPersistedTheme } from "./theme";
import { readUserSettings } from "./settings";
import { setUserSettings } from "./user-settings";

let tempDirs: string[] = [];

function makeStoreDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "reviewer-theme-"));
  tempDirs.push(dir);
  configureAppStore({ directory: dir });
  return dir;
}

function writeSettingsFile(dir: string, contents: unknown): void {
  writeFileSync(join(dir, "settings.json"), JSON.stringify(contents));
}

afterEach(() => {
  for (const dir of tempDirs) {
    rmSync(dir, { recursive: true, force: true });
  }
  tempDirs = [];
  configureAppStore();
  electron.nativeTheme.themeSource = "system";
  electron.nativeTheme.shouldUseDarkColors = false;
});

describe("theme selection", () => {
  it("seeds the OS preference until the user has chosen", () => {
    makeStoreDir();
    electron.nativeTheme.shouldUseDarkColors = true;

    applyPersistedTheme();
    expect(electron.nativeTheme.themeSource).toBe("dark");

    electron.nativeTheme.shouldUseDarkColors = false;
    applyPersistedTheme();
    expect(electron.nativeTheme.themeSource).toBe("light");
  });

  it("persists the choice for the next launch", () => {
    const dir = makeStoreDir();

    setUserSettings({ theme: "dracula" });
    expect(electron.nativeTheme.themeSource).toBe("dark");

    electron.nativeTheme.themeSource = "system";
    configureAppStore({ directory: dir });
    applyPersistedTheme();
    expect(electron.nativeTheme.themeSource).toBe("dark");
  });

  it("goes back to following the OS when the theme is reset", () => {
    makeStoreDir();
    electron.nativeTheme.shouldUseDarkColors = true;
    setUserSettings({ theme: "github-light" });
    expect(electron.nativeTheme.themeSource).toBe("light");

    setUserSettings({});
    expect(electron.nativeTheme.themeSource).toBe("dark");
  });

  it("hands the renderer only the reader's settings, never main's own keys", () => {
    const dir = makeStoreDir();
    writeSettingsFile(dir, { theme: "nord", diffFontSize: 15, agentCommand: "claude" });

    expect(readUserSettings()).toEqual({ theme: "nord", diffFontSize: 15 });

    setUserSettings({ diffWrap: true });
    configureAppStore({ directory: dir });
    expect(readUserSettings()).toEqual({ diffWrap: true });
    expect(JSON.parse(readFileSync(join(dir, "settings.json"), "utf8"))).toEqual({
      diffWrap: true,
      agentCommand: "claude",
    });
  });
});
