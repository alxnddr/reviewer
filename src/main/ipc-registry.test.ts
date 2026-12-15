import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Listener = (event: unknown, request?: unknown) => Promise<unknown>;

const electron = vi.hoisted(() => ({
  handlers: new Map<string, Listener>(),
  packaged: false,
}));
vi.mock("electron", () => ({
  app: {
    get isPackaged() {
      return electron.packaged;
    },
  },
  ipcMain: {
    handle: (channel: string, listener: Listener) => {
      electron.handlers.set(channel, listener);
    },
  },
  default: {},
}));

import type { IpcMainInvokeEvent, WebFrameMain } from "electron";
import { IpcChannel } from "../shared/ipc";
import { registerIpcHandler } from "./ipc-registry";

const BUNDLE_URL = pathToFileURL(join(__dirname, "../renderer/index.html")).href;

function fakeEvent(frameUrl: string, options: { subFrame?: boolean } = {}): IpcMainInvokeEvent {
  const senderFrame = { url: frameUrl } as WebFrameMain;
  const mainFrame = options.subFrame === true ? ({ url: frameUrl } as WebFrameMain) : senderFrame;
  return { senderFrame, sender: { mainFrame } } as unknown as IpcMainInvokeEvent;
}

const CLI_STATUS = {
  supported: true,
  installed: true,
  path: "/usr/local/bin/rvw",
  shadowedBy: null,
};

function registerCliStatus(): { invoke: (event: IpcMainInvokeEvent) => Promise<unknown> } {
  const handle = vi.fn(() => CLI_STATUS);
  registerIpcHandler(IpcChannel.cliStatus, handle);
  const listener = electron.handlers.get(IpcChannel.cliStatus);
  if (listener === undefined) {
    throw new Error("handler was not registered");
  }
  return { invoke: (event) => listener(event) };
}

beforeEach(() => {
  electron.handlers.clear();
  electron.packaged = false;
  vi.stubEnv("ELECTRON_RENDERER_URL", undefined);
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("registerIpcHandler sender validation", () => {
  it("answers the built page's main frame", async () => {
    const { invoke } = registerCliStatus();
    await expect(invoke(fakeEvent(BUNDLE_URL))).resolves.toEqual(CLI_STATUS);
  });

  it("answers the dev server's page when one is running", async () => {
    vi.stubEnv("ELECTRON_RENDERER_URL", "http://localhost:5173");
    const { invoke } = registerCliStatus();
    await expect(invoke(fakeEvent("http://localhost:5173/index.html"))).resolves.toEqual(
      CLI_STATUS,
    );
  });

  it("still answers the built page while the dev server's URL is set", async () => {
    vi.stubEnv("ELECTRON_RENDERER_URL", "http://localhost:5173");
    const { invoke } = registerCliStatus();
    await expect(invoke(fakeEvent(BUNDLE_URL))).resolves.toEqual(CLI_STATUS);
  });

  it("ignores the dev server's URL in a packaged app, which never loads it", async () => {
    electron.packaged = true;
    vi.stubEnv("ELECTRON_RENDERER_URL", "http://localhost:5173");
    const { invoke } = registerCliStatus();
    await expect(invoke(fakeEvent("http://localhost:5173/index.html"))).rejects.toThrow(
      "untrusted sender",
    );
    await expect(invoke(fakeEvent(BUNDLE_URL))).resolves.toEqual(CLI_STATUS);
  });

  it("rejects a sub-frame of the page", async () => {
    const { invoke } = registerCliStatus();
    await expect(invoke(fakeEvent(BUNDLE_URL, { subFrame: true }))).rejects.toThrow(
      "untrusted sender",
    );
  });

  it("rejects a frame loaded from somewhere else", async () => {
    const { invoke } = registerCliStatus();
    await expect(invoke(fakeEvent("https://evil.example/"))).rejects.toThrow("untrusted sender");
  });

  it("rejects an event with no frame at all", async () => {
    const { invoke } = registerCliStatus();
    const event = {
      senderFrame: null,
      sender: { mainFrame: null },
    } as unknown as IpcMainInvokeEvent;
    await expect(invoke(event)).rejects.toThrow("untrusted sender");
  });

  it("rejects before the request is parsed, so a bad payload never reaches a handler", async () => {
    const handle = vi.fn(() => ({ status: CLI_STATUS, problem: null }));
    registerIpcHandler(IpcChannel.cliInstall, handle);
    const listener = electron.handlers.get(IpcChannel.cliInstall);
    await expect(listener?.(fakeEvent("https://evil.example/"))).rejects.toThrow(
      "untrusted sender",
    );
    expect(handle).not.toHaveBeenCalled();
  });
});

describe("registerIpcHandler payload validation", () => {
  it("parses the request with the channel's own schema before the handler runs", async () => {
    const handle = vi.fn(() => {});
    registerIpcHandler(IpcChannel.settingsSet, handle);
    const listener = electron.handlers.get(IpcChannel.settingsSet);
    await expect(listener?.(fakeEvent(BUNDLE_URL), "not-a-settings-object")).rejects.toThrow();
    expect(handle).not.toHaveBeenCalled();
    await expect(listener?.(fakeEvent(BUNDLE_URL), { theme: "nord" })).resolves.toBeUndefined();
    expect(handle).toHaveBeenCalledWith({ theme: "nord" });
  });

  it("parses the response too, so a handler cannot answer off-contract", async () => {
    registerIpcHandler(IpcChannel.settingsGet, () => "nonesuch" as never);
    const listener = electron.handlers.get(IpcChannel.settingsGet);
    await expect(listener?.(fakeEvent(BUNDLE_URL))).rejects.toThrow();
  });

  it("lets a valid response through, pinning the row to settings:get and not merely to some row", async () => {
    registerIpcHandler(IpcChannel.settingsGet, () => ({ theme: "nord" }));
    const listener = electron.handlers.get(IpcChannel.settingsGet);
    await expect(listener?.(fakeEvent(BUNDLE_URL))).resolves.toEqual({ theme: "nord" });
  });
});
