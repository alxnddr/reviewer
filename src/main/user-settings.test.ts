import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The window cannot name the gh main runs. Which gh to run is a key of main's own in
// `settings.json` (`settings.ts`'s `ghPath`, written only by `github:choose-gh` and
// `github:reset-gh`), in the same file `settings:set` writes, so a renderer under someone else's
// control would try exactly this: a `settings:set` that carries `ghPath`. Driven here the way
// Electron drives it — the registry's listener, with the payload as it arrives on the wire, then
// the handler `ipc.ts` registers — with only `electron` itself stubbed, and the file read back.

type Listener = (event: unknown, request?: unknown) => Promise<unknown>;

const electron = vi.hoisted(() => {
  const handlers = new Map<string, Listener>();
  const api = {
    app: { isPackaged: false, getPath: () => "/nonexistent", getVersion: () => "0.0.0" },
    ipcMain: {
      handle: (channel: string, listener: Listener) => {
        handlers.set(channel, listener);
      },
      on: () => {},
    },
    nativeTheme: { themeSource: "system", shouldUseDarkColors: false },
  };
  return { handlers, api };
});
vi.mock("electron", () => ({ ...electron.api, default: electron.api }));

import type { IpcMainInvokeEvent, WebFrameMain } from "electron";
import { IpcChannel } from "../shared/ipc";
import { registerIpcHandler } from "./ipc-registry";
import { readChosenGhPath, readSettings, writeChosenGhPath } from "./settings";
import { configureAppStore } from "./store";
import { setUserSettings } from "./user-settings";

const CHOSEN = "/opt/homebrew/bin/gh";
const PLANTED = "/tmp/planted/gh";

let dir = "";

beforeEach(() => {
  electron.handlers.clear();
  vi.stubEnv("ELECTRON_RENDERER_URL", undefined);
  dir = mkdtempSync(join(tmpdir(), "reviewer-user-settings-"));
  configureAppStore({ directory: dir });
});

afterEach(() => {
  vi.unstubAllEnvs();
  configureAppStore();
  rmSync(dir, { recursive: true, force: true });
});

/** The built page's main frame, the one sender the registry answers outside a dev run. */
function pageEvent(): IpcMainInvokeEvent {
  const url = pathToFileURL(join(__dirname, "../renderer/index.html")).href;
  const senderFrame = { url } as WebFrameMain;
  return { senderFrame, sender: { mainFrame: senderFrame } } as unknown as IpcMainInvokeEvent;
}

/** `settings:set` as `ipc.ts` registers it, invoked with `request` as the window sent it. */
async function sendSettings(request: unknown): Promise<void> {
  registerIpcHandler(IpcChannel.settingsSet, (settings) => {
    setUserSettings(settings);
  });
  const listener = electron.handlers.get(IpcChannel.settingsSet);
  if (listener === undefined) {
    throw new Error("settings:set was not registered");
  }
  await listener(pageEvent(), request);
}

describe("settings:set and the chosen gh", () => {
  it("keeps the gh main chose when the window's settings carry a ghPath", async () => {
    writeChosenGhPath(CHOSEN);
    await sendSettings({ useGh: true, ghPath: PLANTED });
    expect(readChosenGhPath()).toBe(CHOSEN);
    expect(readSettings().useGh).toBe(true);
  });

  it("names no gh when none was chosen and the window's settings carry one", async () => {
    await sendSettings({ ghPath: PLANTED });
    expect(readChosenGhPath()).toBeNull();
  });

  it("keeps the chosen gh even when handed a record the schema did not strip", () => {
    writeChosenGhPath(CHOSEN);
    // Not through the registry: a caller inside main that skipped the parse still cannot write it.
    const unparsed = { theme: "dracula" as const, ghPath: PLANTED };
    setUserSettings(unparsed);
    expect(readChosenGhPath()).toBe(CHOSEN);
    expect(readSettings().theme).toBe("dracula");
  });
});
