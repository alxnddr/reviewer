import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const electron = vi.hoisted(() => ({
  ready: true,
  displays: [] as { id: number; workArea: Rectangle }[],
  primaryId: 1,
}));
vi.mock("electron", () => ({
  app: { isReady: () => electron.ready },
  screen: {
    getPrimaryDisplay: () =>
      electron.displays.find((display) => display.id === electron.primaryId) ??
      electron.displays[0],
    getAllDisplays: () => electron.displays,
  },
  default: {},
}));

import type { BrowserWindow, Rectangle } from "electron";
import { writeSettings } from "./settings";
import { configureAppStore } from "./store";
import {
  DEFAULT_WINDOW_SIZE,
  MIN_WINDOW_SIZE,
  placeWindow,
  readWindowState,
  restoreWindowPlacement,
  trackWindowState,
  WRITE_DEBOUNCE_MS,
  writeWindowState,
  type DisplayArea,
  type WindowState,
} from "./window-state";

let tempDirs: string[] = [];

function makeStoreDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "reviewer-window-"));
  tempDirs.push(dir);
  configureAppStore({ directory: dir });
  return dir;
}

function restart(dir: string): void {
  configureAppStore({ directory: dir });
}

function readFile(dir: string): Record<string, unknown> {
  return JSON.parse(readFileSync(join(dir, "settings.json"), "utf8")) as Record<string, unknown>;
}

afterEach(() => {
  vi.useRealTimers();
  for (const dir of tempDirs) {
    chmodSync(dir, 0o700);
    rmSync(dir, { recursive: true, force: true });
  }
  tempDirs = [];
  configureAppStore();
  electron.ready = true;
  electron.displays = [];
  electron.primaryId = 1;
});

const LAPTOP: DisplayArea = { workArea: { x: 0, y: 25, width: 1920, height: 1055 } };
const EXTERNAL: DisplayArea = { workArea: { x: 1920, y: 0, width: 2560, height: 1440 } };

function saved(state: Partial<WindowState> = {}): WindowState {
  return { x: 100, y: 100, width: 1280, height: 800, maximized: false, ...state };
}

describe("placeWindow", () => {
  it("opens at the default size, unpositioned, on a first launch", () => {
    expect(placeWindow(null, [LAPTOP])).toEqual({ ...DEFAULT_WINDOW_SIZE, maximized: false });
  });

  it("returns a saved window that still fits where it was, unchanged", () => {
    const state = saved({ x: 300, y: 200, width: 1400, height: 800 });

    expect(placeWindow(state, [LAPTOP])).toEqual({
      x: 300,
      y: 200,
      width: 1400,
      height: 800,
      maximized: false,
    });
  });

  it("carries the maximized flag through every path", () => {
    expect(placeWindow(saved({ maximized: true }), [LAPTOP]).maximized).toBe(true);
    expect(placeWindow(saved({ maximized: true }), [])).toEqual({
      ...DEFAULT_WINDOW_SIZE,
      maximized: true,
    });
  });

  it("falls back to the default size when the display list is empty", () => {
    expect(placeWindow(saved({ x: 4000, y: 3000 }), [])).toEqual({
      ...DEFAULT_WINDOW_SIZE,
      maximized: false,
    });
  });

  it("clamps a window saved larger than the display it lands on", () => {
    const state = saved({ x: 0, y: 25, width: 3000, height: 2000 });

    expect(placeWindow(state, [LAPTOP])).toEqual({
      x: 0,
      y: 25,
      width: 1920,
      height: 1055,
      maximized: false,
    });
  });

  it("moves a window saved on a display that is gone onto the primary one", () => {
    const state = saved({ x: 2400, y: 300, width: 1600, height: 1000 });

    const placement = placeWindow(state, [LAPTOP]);

    expect(placement).toEqual({ x: 160, y: 53, width: 1600, height: 1000, maximized: false });
    expectFullyOnDisplay(placement, LAPTOP);
  });

  it("keeps a window that is still on its external display exactly where it was", () => {
    const state = saved({ x: 2400, y: 300, width: 1600, height: 1000 });

    expect(placeWindow(state, [LAPTOP, EXTERNAL])).toEqual({
      x: 2400,
      y: 300,
      width: 1600,
      height: 1000,
      maximized: false,
    });
  });

  it("sends a window spanning two displays back to the one that held more of it", () => {
    const state = saved({ x: 1620, y: 25, width: 1200, height: 800 });

    expect(placeWindow(state, [LAPTOP, EXTERNAL])).toEqual({
      x: 1920,
      y: 25,
      width: 1200,
      height: 800,
      maximized: false,
    });
  });

  it("keeps a position on a display left of or above the primary", () => {
    const left: DisplayArea = { workArea: { x: -1920, y: -200, width: 1920, height: 1080 } };
    const state = saved({ x: -1800, y: -100, width: 1000, height: 700 });

    expect(placeWindow(state, [LAPTOP, left])).toEqual({
      x: -1800,
      y: -100,
      width: 1000,
      height: 700,
      maximized: false,
    });
  });

  it("nudges a partly off-screen window back inside the work area", () => {
    const state = saved({ x: 1800, y: 0, width: 1200, height: 800 });

    const placement = placeWindow(state, [LAPTOP]);

    expect(placement).toEqual({ x: 720, y: 25, width: 1200, height: 800, maximized: false });
    expectFullyOnDisplay(placement, LAPTOP);
  });

  it("shrinks with a display whose scale factor changed under it", () => {
    const state = saved({ x: 1920, y: 0, width: 2400, height: 1300 });
    const rescaled: DisplayArea = { workArea: { x: 1920, y: 0, width: 1280, height: 720 } };

    const placement = placeWindow(state, [LAPTOP, rescaled]);

    expect(placement).toEqual({ x: 1920, y: 0, width: 1280, height: 720, maximized: false });
    expectFullyOnDisplay(placement, rescaled);
  });

  it("keeps the origin on-screen when the window cannot be made to fit", () => {
    const tiny: DisplayArea = { workArea: { x: 0, y: 0, width: 640, height: 400 } };
    const state = saved({ x: 500, y: 300, width: 1280, height: 800 });

    expect(placeWindow(state, [tiny])).toEqual({
      x: 0,
      y: 0,
      ...MIN_WINDOW_SIZE,
      maximized: false,
    });
  });

  it("keeps the origin on-screen when a window that cannot fit is centred instead", () => {
    const tiny: DisplayArea = { workArea: { x: -900, y: -500, width: 640, height: 400 } };

    expect(placeWindow(saved({ x: 8000, y: 8000 }), [tiny])).toEqual({
      x: -900,
      y: -500,
      ...MIN_WINDOW_SIZE,
      maximized: false,
    });
  });

  it("rounds to whole pixels", () => {
    const odd: DisplayArea = { workArea: { x: 0, y: 0, width: 1001, height: 701 } };
    const placement = placeWindow(saved({ x: 5000, y: 5000, width: 800, height: 500 }), [odd]);
    expect(placement).toMatchObject({ x: 101, y: 101 });

    for (const value of Object.values(placement)) {
      if (typeof value === "number") {
        expect(Number.isInteger(value)).toBe(true);
      }
    }
  });
});

function expectFullyOnDisplay(
  placement: { x?: number; y?: number; width: number; height: number },
  display: DisplayArea,
): void {
  const { x, y } = placement;
  expect(x).toBeDefined();
  expect(y).toBeDefined();
  const area = display.workArea;
  expect(x).toBeGreaterThanOrEqual(area.x);
  expect(y).toBeGreaterThanOrEqual(area.y);
  expect((x ?? 0) + placement.width).toBeLessThanOrEqual(area.x + area.width);
  expect((y ?? 0) + placement.height).toBeLessThanOrEqual(area.y + area.height);
}

describe("readWindowState / writeWindowState", () => {
  it("round-trips the geometry across a restart", () => {
    const dir = makeStoreDir();
    writeWindowState(saved({ x: 40, y: 60, width: 1440, height: 900, maximized: true }));

    restart(dir);
    expect(readWindowState()).toEqual({
      x: 40,
      y: 60,
      width: 1440,
      height: 900,
      maximized: true,
    });
  });

  it("reads as a first launch when the record is absent, partial, or nonsense", () => {
    const dir = makeStoreDir();
    expect(readWindowState()).toBeNull();

    for (const window of [{ width: 1280, height: 800 }, { x: "left" }, 42, null]) {
      writeFileSync(join(dir, "settings.json"), JSON.stringify({ window }));
      restart(dir);
      expect(readWindowState()).toBeNull();
    }
  });

  it("ignores fields it does not know rather than reading the whole record as absent", () => {
    const dir = makeStoreDir();
    writeFileSync(
      join(dir, "settings.json"),
      JSON.stringify({ window: { ...saved(), display: "external", zoom: 2 } }),
    );

    restart(dir);
    expect(readWindowState()).toEqual(saved());
  });

  it("shares the settings file with the preferences without either overwriting the other", () => {
    const dir = makeStoreDir();
    writeSettings({ theme: "nord", onboarded: true });

    writeWindowState(saved({ maximized: true }));
    expect(readFile(dir)).toEqual({
      theme: "nord",
      onboarded: true,
      window: { x: 100, y: 100, width: 1280, height: 800, maximized: true },
    });

    writeSettings({ theme: "dracula" });
    restart(dir);
    expect(readWindowState()).toEqual(saved({ maximized: true }));
  });

  it("swallows a write the filesystem refuses", () => {
    if (process.getuid?.() === 0) {
      return;
    }
    const dir = makeStoreDir();
    chmodSync(dir, 0o500);

    expect(() => {
      writeWindowState(saved());
    }).not.toThrow();
  });
});

describe("restoreWindowPlacement", () => {
  it("clamps the saved geometry against the displays electron reports", () => {
    makeStoreDir();
    electron.displays = [{ id: 1, workArea: LAPTOP.workArea }];
    writeWindowState(saved({ x: 2400, y: 300, width: 3000, height: 2000 }));

    const placement = restoreWindowPlacement();

    expect(placement).toEqual({ x: 0, y: 25, width: 1920, height: 1055, maximized: false });
  });

  it("falls back to the primary display, not to whichever getAllDisplays lists first", () => {
    makeStoreDir();
    electron.displays = [
      { id: 1, workArea: LAPTOP.workArea },
      { id: 2, workArea: EXTERNAL.workArea },
    ];
    electron.primaryId = 2;
    writeWindowState(saved({ x: 9000, y: 9000, width: 1200, height: 800 }));

    expectFullyOnDisplay(restoreWindowPlacement(), EXTERNAL);
  });

  it("restores nothing it cannot check, when asked before the display list exists", () => {
    makeStoreDir();
    electron.displays = [{ id: 1, workArea: LAPTOP.workArea }];
    writeWindowState(saved({ x: 300, y: 200, maximized: true }));

    electron.ready = false;
    expect(restoreWindowPlacement()).toEqual({ ...DEFAULT_WINDOW_SIZE, maximized: true });
  });
});

type FakeWindow = {
  window: BrowserWindow;
  state: { bounds: Rectangle; maximized: boolean; fullScreen: boolean; destroyed: boolean };
  emit: (event: string) => void;
};

function fakeWindow(): FakeWindow {
  const listeners = new Map<string, (() => void)[]>();
  const state = {
    bounds: { x: 100, y: 100, width: 1280, height: 800 },
    maximized: false,
    fullScreen: false,
    destroyed: false,
  };
  const window = {
    on(event: string, listener: () => void) {
      listeners.set(event, [...(listeners.get(event) ?? []), listener]);
    },
    getNormalBounds() {
      if (state.destroyed) {
        throw new Error("Object has been destroyed");
      }
      return state.bounds;
    },
    isMaximized: () => state.maximized,
    isFullScreen: () => state.fullScreen,
    isDestroyed: () => state.destroyed,
  } as unknown as BrowserWindow;
  return {
    window,
    state,
    emit: (event) => {
      for (const listener of listeners.get(event) ?? []) {
        listener();
      }
    },
  };
}

describe("trackWindowState", () => {
  it("records where the window was when it closed", () => {
    makeStoreDir();
    const { window, state, emit } = fakeWindow();
    trackWindowState(window);

    state.bounds = { x: 240, y: 160, width: 1600, height: 1000 };
    emit("move");
    emit("close");

    expect(readWindowState()).toEqual({
      x: 240,
      y: 160,
      width: 1600,
      height: 1000,
      maximized: false,
    });
  });

  it("coalesces a drag into one write instead of one per pixel", async () => {
    vi.useFakeTimers();
    makeStoreDir();
    const { window, state, emit } = fakeWindow();
    trackWindowState(window);

    for (let step = 0; step < 50; step++) {
      state.bounds = { ...state.bounds, x: 100 + step };
      emit("move");
    }
    expect(readWindowState()).toBeNull();

    await vi.advanceTimersByTimeAsync(WRITE_DEBOUNCE_MS);
    expect(readWindowState()?.x).toBe(149);
  });

  it("saves the restored-down bounds of a maximized window, not the filled screen", () => {
    makeStoreDir();
    const { window, state, emit } = fakeWindow();
    trackWindowState(window);

    state.maximized = true;
    state.bounds = { x: 120, y: 90, width: 1280, height: 800 };
    emit("maximize");
    emit("close");

    expect(readWindowState()).toEqual({
      x: 120,
      y: 90,
      width: 1280,
      height: 800,
      maximized: true,
    });
  });

  it("does not bring a fullscreen window back as a maximized one", () => {
    makeStoreDir();
    const { window, state, emit } = fakeWindow();
    trackWindowState(window);

    state.fullScreen = true;
    state.maximized = true;
    emit("close");

    expect(readWindowState()?.maximized).toBe(false);
    expect(readWindowState()?.width).toBe(1280);
  });

  it("writes nothing more once the window has closed", async () => {
    vi.useFakeTimers();
    makeStoreDir();
    const { window, state, emit } = fakeWindow();
    trackWindowState(window);

    state.bounds = { x: 240, y: 160, width: 1600, height: 1000 };
    emit("move");
    emit("close");

    state.bounds = { x: 900, y: 900, width: 800, height: 500 };
    await vi.advanceTimersByTimeAsync(WRITE_DEBOUNCE_MS * 4);

    expect(readWindowState()).toEqual({
      x: 240,
      y: 160,
      width: 1600,
      height: 1000,
      maximized: false,
    });
  });

  it("does not read a window that has gone away under a pending write", async () => {
    vi.useFakeTimers();
    makeStoreDir();
    const { window, state, emit } = fakeWindow();
    trackWindowState(window);

    emit("resize");
    state.destroyed = true;

    await vi.advanceTimersByTimeAsync(WRITE_DEBOUNCE_MS);
    expect(readWindowState()).toBeNull();
  });
});
