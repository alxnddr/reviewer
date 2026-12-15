import { describe, expect, it } from "vitest";
import { SHORTCUT_SHEET, shortcut, shortcutLabel } from "./shortcuts";

describe("SHORTCUT_SHEET", () => {
  it("renders every declared shortcut once, off the table the hints read", () => {
    const ids = SHORTCUT_SHEET.flatMap((group) => group.shortcuts.map((entry) => entry.id));
    expect(new Set(ids).size).toBe(ids.length);
    for (const group of SHORTCUT_SHEET) {
      for (const entry of group.shortcuts) {
        const { id, ...row } = entry;
        expect(row).toEqual(shortcut(id));
      }
    }
  });

  it("never claims one key twice inside a scope", () => {
    for (const group of SHORTCUT_SHEET) {
      const keys = group.shortcuts.flatMap((entry) => entry.keys);
      expect(new Set(keys).size, `${group.id} claims a key twice`).toBe(keys.length);
    }
  });

  it("leaves no group empty", () => {
    for (const group of SHORTCUT_SHEET) {
      expect(group.shortcuts.length).toBeGreaterThan(0);
    }
  });

  it("opens on the review's own vocabulary and ends on the surfaces that borrow keys", () => {
    expect(SHORTCUT_SHEET.map((group) => group.id)).toEqual([
      "reading",
      "comments",
      "summary",
      "layers",
      "find",
      "windows",
      "tabs",
      "commits",
      "recents",
      "editor",
      "diagram",
    ]);
  });

  it("names every group that only answers while something holds focus", () => {
    for (const id of ["summary", "layers", "tabs", "commits", "recents", "editor", "diagram"]) {
      const group = SHORTCUT_SHEET.find((entry) => entry.id === id);
      expect(group?.note).toBeTypeOf("string");
    }
  });

  it("carries the keys that had drifted off the sheet", () => {
    const keysOf = (groupId: string): string[] =>
      (SHORTCUT_SHEET.find((group) => group.id === groupId)?.shortcuts ?? []).flatMap(
        (entry) => entry.keys,
      );
    expect(keysOf("commits")).toEqual(["↑", "↓", "Home", "End"]);
    expect(keysOf("recents")).toEqual(["↑", "↓", "⇞", "⇟", "Home", "End", "⏎", "Esc"]);
    expect(keysOf("tabs")).toEqual(["←", "→", "⌥⇧←", "⌥⇧→", "Home", "End"]);
    expect(keysOf("editor")).toEqual(["⌘⏎", "Esc"]);
    expect(keysOf("windows")).toEqual([
      "⌘O",
      "⇧⌘O",
      "⇧⌘R",
      "⇧⌘P",
      "⌘,",
      "⌘B",
      "⌘T",
      "⌘1",
      "⌘9",
      "⌃⇥",
      "⌘W",
    ]);
  });
});

describe("the Summary's keys", () => {
  it("lists N, P, ⏎ and Esc under the page they answer on", () => {
    const summary = SHORTCUT_SHEET.find((group) => group.id === "summary");
    expect(summary?.shortcuts.map((entry) => entry.keys)).toEqual([["N"], ["P"], ["⏎"], ["Esc"]]);
  });
});

describe("shortcutLabel", () => {
  it("prefers the compact wording where a control has already said most of it", () => {
    expect(shortcut("comment.stop").label).toBe("Stop stepping through comments");
    expect(shortcutLabel("comment.stop")).toBe("Stop navigating");
  });

  it("falls back to the sheet's sentence", () => {
    expect(shortcutLabel("file.next")).toBe("Next file");
  });
});
