import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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
import { readAgentCommand, readSettings, writeAgentCommand } from "./settings";
import { configureAppStore } from "./store";
import { setUserSettings } from "./user-settings";

const CHOSEN = "claude --bg";
const PLANTED = "/tmp/planted/run";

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

function pageEvent(): IpcMainInvokeEvent {
  const url = pathToFileURL(join(__dirname, "../renderer/index.html")).href;
  const senderFrame = { url } as WebFrameMain;
  return { senderFrame, sender: { mainFrame: senderFrame } } as unknown as IpcMainInvokeEvent;
}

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

describe("settings:set and the reader's command", () => {
  it("keeps the command main confirmed when the window's settings carry one", async () => {
    writeAgentCommand(CHOSEN);
    await sendSettings({ diffWrap: true, agentCommand: PLANTED });
    expect(readAgentCommand()).toBe(CHOSEN);
    expect(readSettings().diffWrap).toBe(true);
  });

  it("names no command when none was confirmed and the window's settings carry one", async () => {
    await sendSettings({ agentCommand: PLANTED });
    expect(readAgentCommand()).toBeNull();
  });

  it("keeps the command even when handed a record the schema did not strip", () => {
    writeAgentCommand(CHOSEN);
    const unparsed = { theme: "dracula" as const, agentCommand: PLANTED };
    setUserSettings(unparsed);
    expect(readAgentCommand()).toBe(CHOSEN);
    expect(readSettings().theme).toBe("dracula");
  });
});
