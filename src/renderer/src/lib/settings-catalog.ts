import type { EditorChoice, ThemeId } from "../../../shared/contracts";
import { EDITORS } from "../../../shared/editors";
import {
  DIFF_FONT_SIZE,
  DIFF_LINE_HEIGHT,
  DIFF_TAB_SIZE,
  type NumberRange,
  PROMPT_TEMPLATE_MAX,
  type Settings,
  type SettingsPatch,
} from "../../../shared/settings";
import { THEMES } from "../../../shared/themes";
import { COMMAND_LABEL } from "./agent-command-words";
import { BRANCH_PROMPT_PLACEHOLDERS } from "./branch-prompt";
import { PROMPT_PLACEHOLDERS } from "../../../shared/pull-request-prompt";

export const SETTING_GROUPS = [
  { id: "appearance", title: "Appearance" },
  { id: "diff", title: "Diff" },
  { id: "editor", title: "Editor" },
  { id: "comments", title: "Comments" },
  { id: "github", title: "GitHub" },
  { id: "branches", title: "Branches" },
] as const;
export type SettingGroupId = (typeof SETTING_GROUPS)[number]["id"];

type KeysOf<T> = {
  [Key in keyof Settings]-?: [T] extends [Exclude<Settings[Key], undefined>]
    ? [Exclude<Settings[Key], undefined>] extends [T]
      ? Key
      : never
    : never;
}[keyof Settings];

type Row<Key extends keyof Settings> = {
  readonly key: Key;
  readonly group: SettingGroupId;
  readonly label: string;
  readonly description: string;
  readonly keywords?: string;
};

export type SelectOption<Value extends string> = { readonly value: Value; readonly label: string };

type SelectKey = {
  [Key in keyof Settings]-?: Exclude<Settings[Key], undefined> extends string
    ? string extends Exclude<Settings[Key], undefined>
      ? never
      : Key
    : never;
}[keyof Settings];

export type SelectEntry<Key extends SelectKey> = Row<Key> & {
  readonly kind: "select";
  readonly options: readonly SelectOption<Exclude<Settings[Key], undefined>>[];
};
export type NumberEntry = Row<KeysOf<number>> & {
  readonly kind: "number";
  readonly range: NumberRange;
  readonly unit: string;
};
export type FontEntry = Row<KeysOf<string>> & { readonly kind: "font" };
export type BooleanEntry = Row<KeysOf<boolean>> & { readonly kind: "boolean" };
export type TextEntry = Row<KeysOf<string>> & {
  readonly kind: "text";
  readonly placeholders: readonly string[];
  readonly maxLength: number;
};

export type WatchEntry = Row<"queueWatch"> & { readonly kind: "watch" };

export type AutoReviewEntry = Row<"autoReview"> & { readonly kind: "autoReview" };

export type SettingKeyEntry =
  | SelectEntry<"theme">
  | SelectEntry<"editor">
  | WatchEntry
  | AutoReviewEntry
  | NumberEntry
  | FontEntry
  | BooleanEntry
  | TextEntry;

export type AccountEntry = {
  readonly kind: "account";
  readonly key: "account";
  readonly group: SettingGroupId;
  readonly label: string;
  readonly description: string;
  readonly keywords?: string;
};

export type AgentCommandEntry = {
  readonly kind: "agentCommand";
  readonly key: "agentCommand";
  readonly group: SettingGroupId;
  readonly label: string;
  readonly description: string;
  readonly keywords?: string;
};

export type ProjectFoldersEntry = {
  readonly kind: "projectFolders";
  readonly key: "projectFolders";
  readonly group: SettingGroupId;
  readonly label: string;
  readonly description: string;
  readonly keywords?: string;
};

export type SettingEntry = SettingKeyEntry | AccountEntry | AgentCommandEntry | ProjectFoldersEntry;

const THEME_OPTIONS: readonly SelectOption<ThemeId>[] = THEMES.map((theme) => ({
  value: theme.id,
  label: theme.label,
}));

const EDITOR_OPTIONS: readonly SelectOption<EditorChoice>[] = [
  { value: "none", label: "None" },
  ...EDITORS.map((editor) => ({ value: editor.id, label: editor.label })),
];

export const SETTING_ENTRIES: readonly SettingEntry[] = [
  {
    kind: "select",
    key: "theme",
    group: "appearance",
    label: "Theme",
    description: "Colours the whole app, diff included; until you pick one, the OS decides.",
    options: THEME_OPTIONS,
  },
  {
    kind: "boolean",
    key: "fileTreeFlattenFolders",
    group: "appearance",
    label: "Collapse folder chains",
    description:
      "In the changed-files list, draw a run of folders that hold nothing else as a single row.",
  },
  {
    kind: "font",
    key: "diffFontFamily",
    group: "diff",
    label: "Font family",
    description:
      "The code font for the diff and every line that quotes it; Geist Mono ships with the app.",
  },
  {
    kind: "number",
    key: "diffFontSize",
    group: "diff",
    label: "Font size",
    description: "The diff's type size. The rest of the interface keeps its own.",
    range: DIFF_FONT_SIZE,
    unit: "px",
  },
  {
    kind: "number",
    key: "diffLineHeight",
    group: "diff",
    label: "Line height",
    description:
      "Row height as a multiple of the font size, so it keeps step when the size changes.",
    range: DIFF_LINE_HEIGHT,
    unit: "×",
  },
  {
    kind: "number",
    key: "diffTabSize",
    group: "diff",
    label: "Tab size",
    description: "How many columns a tab character takes up.",
    range: DIFF_TAB_SIZE,
    unit: "columns",
  },
  {
    kind: "boolean",
    key: "diffLigatures",
    group: "diff",
    label: "Font ligatures",
    description: "Let the font join sequences like => and !== into one glyph.",
  },
  {
    kind: "boolean",
    key: "diffWrap",
    group: "diff",
    label: "Wrap long lines",
    description: "Break a long line onto the next row instead of scrolling sideways to read it.",
  },
  {
    kind: "select",
    key: "editor",
    group: "editor",
    label: "Open files in",
    description:
      "Where a file opens from the diff: the button beside its name, the one on a comment, or E.",
    options: EDITOR_OPTIONS,
  },
  {
    kind: "boolean",
    key: "postableIncludesEvidence",
    group: "comments",
    label: "Include evidence for the author",
    description: "Add the evidence, folded, to comments you copy or post for the author.",
  },
  {
    kind: "account",
    key: "account",
    group: "github",
    label: "Account",
    description:
      "Reviewer asks GitHub through gh as the account you sign in with, and never reads your token.",
    keywords: "gh sign in login install connect auth switch",
  },
  {
    kind: "agentCommand",
    key: "agentCommand",
    group: "github",
    label: "When you press Review",
    description:
      "Review starts this program in the pull request's worktree; for &&, a pipe or a variable, name a script.",
    keywords: `${COMMAND_LABEL} command shell script terminal run start agent claude herdr tmux copy`,
  },
  {
    kind: "text",
    key: "pullRequestPrompt",
    group: "github",
    label: "Prompt",
    description:
      "One prompt for first reviews and re-reviews: {pr}, {worktree}, {base} and {head} name the pull request, and {history} the file of what was said before.",
    placeholders: PROMPT_PLACEHOLDERS,
    maxLength: PROMPT_TEMPLATE_MAX,
  },
  {
    kind: "watch",
    key: "queueWatch",
    group: "github",
    label: "Tell me when a review is requested",
    description: "Reviewer checks GitHub every 10 minutes while it runs, the window closed or not.",
    keywords: "notify notification background dock badge check new review requests",
  },
  {
    kind: "autoReview",
    key: "autoReview",
    group: "github",
    label: "Review automatically",
    description:
      "When a review is requested, Reviewer runs your command for it on its own, within limits you set.",
    keywords: "auto automatic agent run start limit team people size daily tokens",
  },
  {
    kind: "projectFolders",
    key: "projectFolders",
    group: "branches",
    label: "Projects folders",
    description:
      "The start screen lists your recent branches from the repositories in these folders.",
    keywords: "projects repositories repos folder local checkout",
  },
  {
    kind: "text",
    key: "branchPrompt",
    group: "branches",
    label: "Prompt",
    description:
      "What Review hands your agent for a branch of yours: {repo}, {branch}, {checkout}, {base} and {head} name it, and {history} the file of its earlier reviews.",
    placeholders: BRANCH_PROMPT_PLACEHOLDERS,
    maxLength: PROMPT_TEMPLATE_MAX,
  },
];

export function settingPatch<Key extends keyof Settings>(
  key: Key,
  value: Settings[Key] | undefined,
): SettingsPatch {
  return { [key]: value } as SettingsPatch;
}

export function filterSettings(entries: readonly SettingEntry[], query: string): SettingEntry[] {
  const words = query
    .toLowerCase()
    .split(/\s+/u)
    .filter((word) => word.length > 0);
  if (words.length === 0) {
    return [...entries];
  }
  return entries.filter((entry) => {
    const group = SETTING_GROUPS.find((candidate) => candidate.id === entry.group);
    const haystack =
      `${group?.title ?? ""} ${entry.label} ${entry.description} ${entry.keywords ?? ""}`.toLowerCase();
    return words.every((word) => haystack.includes(word));
  });
}

export type SettingSection = {
  readonly id: SettingGroupId;
  readonly title: string;
  readonly entries: readonly SettingEntry[];
};

export function settingSections(entries: readonly SettingEntry[]): SettingSection[] {
  return SETTING_GROUPS.map((group) => ({
    id: group.id,
    title: group.title,
    entries: entries.filter((entry) => entry.group === group.id),
  })).filter((section) => section.entries.length > 0);
}
