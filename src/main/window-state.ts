import { app, screen, type BrowserWindow, type Rectangle } from "electron";
import * as z from "zod";
import { createDebouncer } from "../shared/debounce";
import { appStore } from "./store";

export const DEFAULT_WINDOW_SIZE = { width: 1280, height: 800 } as const;
export const MIN_WINDOW_SIZE = { width: 800, height: 500 } as const;

const STORE_KEY = "window";

export const WRITE_DEBOUNCE_MS = 500;

const WindowState = z.object({
  x: z.number().int(),
  y: z.number().int(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  maximized: z.boolean(),
});
export type WindowState = z.infer<typeof WindowState>;

export type DisplayArea = { workArea: Rectangle };

export type WindowPlacement = {
  width: number;
  height: number;
  x?: number;
  y?: number;
  maximized: boolean;
};

function clamp(value: number, low: number, high: number): number {
  return Math.max(low, Math.min(value, high));
}

function overlapArea(a: Rectangle, b: Rectangle): number {
  const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return width > 0 && height > 0 ? width * height : 0;
}

export function placeWindow(
  state: WindowState | null,
  displays: readonly DisplayArea[],
): WindowPlacement {
  const maximized = state?.maximized ?? false;
  const fallback = displays[0];
  if (state === null || fallback === undefined) {
    return { ...DEFAULT_WINDOW_SIZE, maximized };
  }

  let home = fallback;
  let homeOverlap = 0;
  for (const display of displays) {
    const overlap = overlapArea(state, display.workArea);
    if (overlap > homeOverlap) {
      home = display;
      homeOverlap = overlap;
    }
  }

  const area = home.workArea;
  const width = Math.round(Math.max(MIN_WINDOW_SIZE.width, Math.min(state.width, area.width)));
  const height = Math.round(Math.max(MIN_WINDOW_SIZE.height, Math.min(state.height, area.height)));

  const wanted =
    homeOverlap === 0
      ? { x: area.x + (area.width - width) / 2, y: area.y + (area.height - height) / 2 }
      : { x: state.x, y: state.y };
  return {
    width,
    height,
    x: Math.round(clamp(wanted.x, area.x, area.x + area.width - width)),
    y: Math.round(clamp(wanted.y, area.y, area.y + area.height - height)),
    maximized,
  };
}

export function readWindowState(): WindowState | null {
  try {
    const result = WindowState.safeParse(appStore().get(STORE_KEY));
    return result.success ? result.data : null;
  } catch (error) {
    console.error("Window state unreadable, opening at the default size:", error);
    return null;
  }
}

export function writeWindowState(state: WindowState): void {
  try {
    appStore().set(STORE_KEY, state);
  } catch (error) {
    console.error("Window state could not be persisted:", error);
  }
}

function availableDisplays(): readonly DisplayArea[] {
  if (!app.isReady()) {
    return [];
  }
  try {
    const primary = screen.getPrimaryDisplay();
    return [primary, ...screen.getAllDisplays().filter((display) => display.id !== primary.id)];
  } catch (error) {
    console.error("Displays unavailable, opening at the default size:", error);
    return [];
  }
}

export function restoreWindowPlacement(): WindowPlacement {
  return placeWindow(readWindowState(), availableDisplays());
}

function currentState(window: BrowserWindow): WindowState {
  const bounds = window.getNormalBounds();
  return {
    x: Math.round(bounds.x),
    y: Math.round(bounds.y),
    width: Math.round(bounds.width),
    height: Math.round(bounds.height),
    maximized: window.isMaximized() && !window.isFullScreen(),
  };
}

export function trackWindowState(window: BrowserWindow): void {
  const persist = (): void => {
    if (!window.isDestroyed()) {
      writeWindowState(currentState(window));
    }
  };
  const writeDebouncer = createDebouncer({
    delayMs: WRITE_DEBOUNCE_MS,
    onFire: persist,
    unref: true,
  });
  const schedulePersist = (): void => {
    writeDebouncer.notify();
  };

  window.on("resize", schedulePersist);
  window.on("move", schedulePersist);
  window.on("maximize", schedulePersist);
  window.on("unmaximize", schedulePersist);

  window.on("close", () => {
    writeDebouncer.cancel();
    persist();
  });
}
