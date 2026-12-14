import { describe, expect, it } from "vitest";
import {
  PROMPT_TEMPLATE_MAX,
  QueueWatchEvery,
  SETTING_KEYS,
  Settings,
} from "../../../shared/settings";
import { EDITOR_CHOICES } from "../../../shared/editors";
import { THEME_IDS } from "../../../shared/themes";
import { PROMPT_PLACEHOLDERS, RE_REVIEW_PROMPT_PLACEHOLDERS } from "./pull-request-prompt";
import {
  acceptGitHubLogin,
  filterSettings,
  SETTING_ENTRIES,
  SETTING_GROUPS,
  settingPatch,
  settingSections,
} from "./settings-catalog";

// The catalog's own invariants — the ones the types cannot carry: that it is complete against
// the schema, that the search finds what a reader would type, and that the groups it renders
// are the groups it declares.

describe("SETTING_ENTRIES", () => {
  it("has exactly one row per key in the schema, plus where gh is and the command", () => {
    const rows = SETTING_ENTRIES.map((entry) => entry.key);
    const keys = SETTING_ENTRIES.filter(
      (entry) => entry.kind !== "ghLocation" && entry.kind !== "agentCommand",
    ).map((entry) => entry.key);
    expect(keys.toSorted()).toEqual(SETTING_KEYS.toSorted());
    expect(new Set(rows).size).toBe(rows.length);
    // Main keeps the gh it runs; a row for it must never be a key the window could write.
    expect(SETTING_ENTRIES.filter((entry) => entry.kind === "ghLocation")).toEqual([
      expect.objectContaining({ key: "ghLocation", group: "github" }),
    ]);
    expect(SETTING_KEYS).not.toContain("ghPath");
    expect(Settings.safeParse({ ghPath: "/usr/bin/true" }).data).not.toHaveProperty("ghPath");
    // Main runs the reader's command too, so the window can only propose it, never write it.
    expect(SETTING_ENTRIES.filter((entry) => entry.kind === "agentCommand")).toEqual([
      expect.objectContaining({ key: "agentCommand", group: "pullRequests" }),
    ]);
    expect(SETTING_KEYS).not.toContain("agentCommand");
    expect(Settings.safeParse({ agentCommand: "touch x" }).data).not.toHaveProperty("agentCommand");
  });

  it("lists the background check first, and the command after the two prompts it hands over", () => {
    expect(
      SETTING_ENTRIES.filter((entry) => entry.group === "pullRequests").map((entry) => entry.key),
    ).toEqual(["queueWatch", "pullRequestPrompt", "pullRequestReReviewPrompt", "agentCommand"]);
  });

  it("leaves no group empty", () => {
    for (const group of SETTING_GROUPS) {
      expect(
        SETTING_ENTRIES.some((entry) => entry.group === group.id),
        `${group.id} has no rows`,
      ).toBe(true);
    }
  });

  it("offers every curated theme, and only those", () => {
    const theme = SETTING_ENTRIES.find((entry) => entry.key === "theme");
    expect(theme?.kind).toBe("select");
    if (theme?.kind === "select") {
      expect(theme.options.map((option) => option.value)).toEqual([...THEME_IDS]);
    }
  });

  it("offers the background check off and at every interval the schema takes, drawn by its own row", () => {
    const watch = SETTING_ENTRIES.find((entry) => entry.key === "queueWatch");
    expect(watch?.kind).toBe("watch");
    if (watch?.kind === "watch") {
      expect(watch.options.map((option) => option.value)).toEqual([...QueueWatchEvery.options]);
    }
  });

  it("offers none and every editor, and only those", () => {
    const editor = SETTING_ENTRIES.find((entry) => entry.key === "editor");
    expect(editor?.kind).toBe("select");
    if (editor?.kind === "select") {
      expect(editor.options.map((option) => option.value)).toEqual([...EDITOR_CHOICES]);
    }
  });

  it("offers the prompt template with exactly the placeholders it expands, named in its sentence", () => {
    const prompt = SETTING_ENTRIES.find((entry) => entry.key === "pullRequestPrompt");
    expect(prompt?.kind).toBe("text");
    if (prompt?.kind === "text") {
      expect(prompt.placeholders).toEqual([...PROMPT_PLACEHOLDERS]);
      // The field stops where the schema would refuse, rather than the save silently resetting.
      expect(prompt.maxLength).toBe(PROMPT_TEMPLATE_MAX);
      expect(Settings.safeParse({ pullRequestPrompt: "x".repeat(prompt.maxLength) }).data).toEqual({
        pullRequestPrompt: "x".repeat(prompt.maxLength),
      });
      for (const placeholder of PROMPT_PLACEHOLDERS) {
        expect(prompt.description).toContain(placeholder);
      }
    }
  });

  it("offers the re-review template with the five placeholders and {since}, named in its sentence", () => {
    const prompt = SETTING_ENTRIES.find((entry) => entry.key === "pullRequestReReviewPrompt");
    expect(prompt?.kind).toBe("text");
    if (prompt?.kind === "text") {
      expect(prompt.placeholders).toEqual([...PROMPT_PLACEHOLDERS, "{since}"]);
      expect(prompt.placeholders).toEqual([...RE_REVIEW_PROMPT_PLACEHOLDERS]);
      expect(prompt.maxLength).toBe(PROMPT_TEMPLATE_MAX);
      for (const placeholder of RE_REVIEW_PROMPT_PLACEHOLDERS) {
        expect(prompt.description).toContain(placeholder);
      }
    }
  });

  it("offers the GitHub username as a line that stores only what the schema keeps", () => {
    const row = SETTING_ENTRIES.find((entry) => entry.key === "githubUsername");
    expect(row?.kind).toBe("line");
    expect(acceptGitHubLogin("  @octo-cat ")).toBe("octo-cat");
    for (const typed of ["octocat", "@octocat", "Octo_Cat"]) {
      const accepted = acceptGitHubLogin(typed);
      // Whatever the field commits, the stored record reads back unchanged — never a value that
      // silently turns into "never chosen".
      expect(Settings.parse({ githubUsername: accepted }).githubUsername, typed).toBe(accepted);
    }
    for (const typed of ["octo cat", "is:pr", "-x", "a/b", ""]) {
      expect(acceptGitHubLogin(typed), typed).toBeNull();
    }
  });

  it("gives every row a label and a sentence", () => {
    for (const entry of SETTING_ENTRIES) {
      expect(entry.label.length, entry.key).toBeGreaterThan(0);
      expect(entry.description.length, entry.key).toBeGreaterThan(20);
    }
  });

  it("sends the reader to no page called the overview, which a review no longer has", () => {
    // A review's pages are the Summary, the Guide and the diff; the overview is only the
    // artifact's field, which no setting is about.
    for (const entry of SETTING_ENTRIES) {
      expect(entry.description, entry.key).not.toMatch(/\bthe overview\b/iu);
    }
  });
});

describe("filterSettings", () => {
  it("is no filter when the query is blank", () => {
    expect(filterSettings(SETTING_ENTRIES, "")).toEqual([...SETTING_ENTRIES]);
    expect(filterSettings(SETTING_ENTRIES, "   ")).toEqual([...SETTING_ENTRIES]);
  });

  it("matches on the label, case aside", () => {
    expect(filterSettings(SETTING_ENTRIES, "LIGATURES").map((entry) => entry.key)).toEqual([
      "diffLigatures",
    ]);
  });

  it("matches on the description and the group title", () => {
    expect(filterSettings(SETTING_ENTRIES, "sideways").map((entry) => entry.key)).toEqual([
      "diffWrap",
    ]);
    const appearance = filterSettings(SETTING_ENTRIES, "appearance").map((entry) => entry.key);
    expect(appearance).toContain("theme");
    expect(appearance).not.toContain("diffTabSize");
  });

  it("matches a row's keywords, words its sentence does not use", () => {
    for (const query of ["herdr", "shell", "script", "terminal", "command", "tmux"]) {
      expect(
        filterSettings(SETTING_ENTRIES, query).map((entry) => entry.key),
        query,
      ).toContain("agentCommand");
    }
    expect(filterSettings(SETTING_ENTRIES, "herdr").map((entry) => entry.key)).toEqual([
      "agentCommand",
    ]);
  });

  it("needs every word, in any order", () => {
    // Line height is in: its sentence names the font size it multiplies.
    expect(filterSettings(SETTING_ENTRIES, "font diff").map((entry) => entry.key)).toEqual([
      "diffFontFamily",
      "diffFontSize",
      "diffLineHeight",
      "diffLigatures",
    ]);
    expect(filterSettings(SETTING_ENTRIES, "font theme")).toEqual([]);
  });
});

describe("settingSections", () => {
  it("keeps navigation order and drops a group the filter emptied", () => {
    expect(settingSections(SETTING_ENTRIES).map((section) => section.id)).toEqual(
      SETTING_GROUPS.map((group) => group.id),
    );
    const sections = settingSections(filterSettings(SETTING_ENTRIES, "tab"));
    expect(sections.map((section) => section.id)).toEqual(["diff"]);
    expect(sections[0]?.entries.map((entry) => entry.key)).toEqual(["diffTabSize"]);
  });
});

describe("settingPatch", () => {
  it("names the key with the value, and a reset with undefined", () => {
    expect(settingPatch("diffFontSize", 14)).toEqual({ diffFontSize: 14 });
    const reset = settingPatch("theme", undefined);
    expect("theme" in reset).toBe(true);
    expect(reset.theme).toBeUndefined();
  });
});
