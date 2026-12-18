import { afterEach, describe, expect, it, vi } from "vitest";

type PrefsModule = typeof import("./ui-prefs");

function stubStorage(seed: Record<string, string>): Map<string, string> {
  const cells = new Map(Object.entries(seed));
  vi.stubGlobal("localStorage", {
    getItem: (key: string): string | null => cells.get(key) ?? null,
    setItem: (key: string, value: string): void => {
      cells.set(key, value);
    },
    removeItem: (key: string): void => {
      cells.delete(key);
    },
    clear: (): void => {
      cells.clear();
    },
    key: (index: number): string | null => [...cells.keys()][index] ?? null,
    get length(): number {
      return cells.size;
    },
  });
  return cells;
}

async function launch(
  seed: Record<string, string> = {},
): Promise<{ prefs: PrefsModule; cells: Map<string, string> }> {
  const cells = stubStorage(seed);
  vi.resetModules();
  return { prefs: await import("./ui-prefs"), cells };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe("the diff-layout preference", () => {
  it("starts split on an install that has never chosen", async () => {
    const { prefs, cells } = await launch();

    expect(prefs.useUiPrefsStore.getState().diffStyle).toBe("split");
    expect(cells.has(prefs.UI_PREFS_STORAGE_KEY)).toBe(false);
  });

  it.each([["truncated JSON", '{"state":{"diffStyle":"unif']])(
    "falls back to split on %s, and leaves it there to be overwritten",
    async (_label, raw) => {
      const { prefs, cells } = await launch({ "reviewer:ui": raw });

      expect(prefs.useUiPrefsStore.getState().diffStyle).toBe("split");
      expect(cells.get("reviewer:ui")).toBe(raw);
    },
  );

  // createJSONStorage swallows a throwing localStorage getter; persist degrades to memory.
  it("loads with no storage at all — the preview harness has no localStorage", async () => {
    vi.unstubAllGlobals();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.resetModules();
    const prefs = await import("./ui-prefs");

    expect(prefs.useUiPrefsStore.getState().diffStyle).toBe("split");
    prefs.useUiPrefsStore.getState().setDiffStyle("unified");
    expect(prefs.useUiPrefsStore.getState().diffStyle).toBe("unified");

    warn.mockRestore();
  });
});

describe("the rail-collapsed preference", () => {
  it("starts with the rail showing, and writes nothing until it is flipped", async () => {
    const { prefs, cells } = await launch();

    expect(prefs.useUiPrefsStore.getState().railCollapsed).toBe(false);
    expect(cells.has(prefs.UI_PREFS_STORAGE_KEY)).toBe(false);
  });

  it("comes back put away after a relaunch — a rail is not a per-session thing", async () => {
    const first = await launch();
    first.prefs.useUiPrefsStore.getState().toggleRail();
    expect(first.prefs.useUiPrefsStore.getState().railCollapsed).toBe(true);

    const second = await launch(Object.fromEntries(first.cells));

    expect(second.prefs.useUiPrefsStore.getState().railCollapsed).toBe(true);
  });

  it.each([["a string that looks like one", '{"state":{"railCollapsed":"true"},"version":0}']])(
    "falls back to showing the rail on %s",
    async (_label, raw) => {
      const { prefs, cells } = await launch({ "reviewer:ui": raw });

      expect(prefs.useUiPrefsStore.getState().railCollapsed).toBe(false);
      expect(cells.get("reviewer:ui")).toBe(raw);
    },
  );

  it("keeps a readable layout choice beside an unreadable rail flag", async () => {
    const { prefs } = await launch({
      "reviewer:ui": '{"state":{"diffStyle":"unified","railCollapsed":"yes"},"version":0}',
    });

    expect(prefs.useUiPrefsStore.getState().diffStyle).toBe("unified");
    expect(prefs.useUiPrefsStore.getState().railCollapsed).toBe(false);
  });
});

describe("the comments-inspector preference", () => {
  it("starts open, and comes back put away after a relaunch once the reader hides it", async () => {
    const first = await launch();
    expect(first.prefs.useUiPrefsStore.getState().commentsCollapsed).toBe(false);
    first.prefs.useUiPrefsStore.getState().toggleComments();

    const second = await launch(Object.fromEntries(first.cells));

    expect(second.prefs.useUiPrefsStore.getState().commentsCollapsed).toBe(true);
    expect(second.prefs.useUiPrefsStore.getState().railCollapsed).toBe(false);
  });
});
