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

// What the settings dialog shows, as data: every setting's row — its group, label, the sentence
// under it, and which control edits it. The dialog renders this and nothing else, so adding a
// setting is one entry here after its key in `shared/settings.ts`, and the test beside this file
// is what makes forgetting the entry a failure rather than an invisible row.
//
// Pure, and typed against the schema: a `number` row can only name a number key, a `boolean`
// row a boolean key, and a `select` row's options are the key's own literal union — so the
// catalog cannot offer a value the schema would refuse. The search over it is a function here
// too, for the same reason every other decision in `lib/` is: it is the part that can be proven
// without a DOM.

/** The dialog's sections, in the order its navigation lists them. */
export const SETTING_GROUPS = [
  { id: "appearance", title: "Appearance" },
  { id: "diff", title: "Diff" },
  { id: "editor", title: "Editor" },
  { id: "comments", title: "Comments" },
  { id: "github", title: "GitHub" },
  { id: "branches", title: "Branches" },
] as const;
export type SettingGroupId = (typeof SETTING_GROUPS)[number]["id"];

/** The keys whose stored value is exactly `T` (not merely assignable to it — `string extends`
 * keeps an enum key out of the free-text rows). */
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
  /** One sentence, read cold: what the setting changes and, where it is not obvious, why a
   * reader would want it. */
  readonly description: string;
  /** Words a reader may search for that the label and sentence do not use. */
  readonly keywords?: string;
};

export type SelectOption<Value extends string> = { readonly value: Value; readonly label: string };

/** The keys whose stored value is a string literal union — the ones a radio list can offer. */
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
  /** Shown after the field: what the number counts. */
  readonly unit: string;
};
/** A font family, picked from the monospace fonts installed on this machine. The options are
 * not in the catalog because they are not the app's to know: `lib/local-fonts` lists them when
 * the dialog opens. */
export type FontEntry = Row<KeysOf<string>> & { readonly kind: "font" };
export type BooleanEntry = Row<KeysOf<boolean>> & { readonly kind: "boolean" };
/** Free text over several lines — a prompt template. Drawn under its sentence rather than
 * beside it, because a paragraph does not fit the column the other controls sit in.
 * `placeholders` are the tokens the text may carry, shown with the field so the reader does
 * not have to remember them. */
export type TextEntry = Row<KeysOf<string>> & {
  readonly kind: "text";
  readonly placeholders: readonly string[];
  /** The schema's own cap, so the field cannot take text the schema would read back as "never
   * chosen" — a reset nobody asked for. */
  readonly maxLength: number;
};

/** Whether Reviewer checks for new review requests in the background (`main/queue-watch/`): a
 * toggle over the interval key, on as every 10 minutes, and under it one line that says how the
 * check stands, which only main knows. Drawn by `components/settings/QueueWatchRow.tsx`, which
 * reads main's status itself. */
export type WatchEntry = Row<"queueWatch"> & { readonly kind: "watch" };

/** Whether main starts the reader's command on a new review request by itself, and its limits:
 * from whom, how big, how many a day, and new commits too. Drawn by
 * `components/settings/AutoReviewRow.tsx`, which says what it did and why it cannot run. */
export type AutoReviewEntry = Row<"autoReview"> & { readonly kind: "autoReview" };

/** A row for a key of `Settings`: what the dialog stores, through the settings store. */
export type SettingKeyEntry =
  | SelectEntry<"theme">
  | SelectEntry<"editor">
  | WatchEntry
  | AutoReviewEntry
  | NumberEntry
  | FontEntry
  | BooleanEntry
  | TextEntry;

/** How Reviewer reaches GitHub: the reader's gh, signed in or the steps to it. Not a `Settings`
 * key: it describes what main found (`components/settings/GitHubAccount.tsx`). Its `key` is the
 * row's own, for the search and the React key. */
export type AccountEntry = {
  readonly kind: "account";
  readonly key: "account";
  readonly group: SettingGroupId;
  readonly label: string;
  readonly description: string;
  readonly keywords?: string;
};

/** The reader's command, which Review runs in their login shell. Not a `Settings` key either, by
 * the same argument: main runs it, so main keeps it, and only once the reader confirms the line in
 * a dialog main shows itself (`main/agent-command/handlers.ts`). The row edits a draft the window
 * keeps (`stores/agent-command.ts`) and draws what main reports. */
export type AgentCommandEntry = {
  readonly kind: "agentCommand";
  readonly key: "agentCommand";
  readonly group: SettingGroupId;
  readonly label: string;
  readonly description: string;
  readonly keywords?: string;
};

/** The projects folders the start screen lists the reader's branches from. Not a `Settings` key:
 * main keeps them and adds one only from its own dialog (`shared/local-branches-ipc.ts` says why),
 * so the row lists main's answer (`components/settings/ProjectFoldersRow.tsx`). */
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

/** None first: it is the fresh-install state, and a reader looking for the way to turn the
 * buttons back off should find it where the list starts. */
const EDITOR_OPTIONS: readonly SelectOption<EditorChoice>[] = [
  { value: "none", label: "None" },
  ...EDITORS.map((editor) => ({ value: editor.id, label: editor.label })),
];

/** Every setting, in the order the dialog lists them within their group. */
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
  // The GitHub tab, in the order a reader meets it: who Reviewer asks GitHub as, what Review does
  // with a pull request, the prompt it hands over, whether to be told of a new request, and
  // whether to review it unasked.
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
  // Your own branches: where they are found, then what Review hands the agent for one.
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

/** A change to one setting, from a row that only knows its key as a union member. The cast
 * is the one place the catalog's per-row typing is folded back into the patch shape: `key` is
 * the row's own and `value` was typed against it, so the pair is sound by construction. */
export function settingPatch<Key extends keyof Settings>(
  key: Key,
  value: Settings[Key] | undefined,
): SettingsPatch {
  return { [key]: value } as SettingsPatch;
}

/** The rows a query leaves standing. Every word typed has to appear somewhere in the row —
 * label, description, its group's title, or its `keywords` — so "diff font" finds the font rows
 * and nothing else. Empty (or all spaces) is no filter. */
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

/** The rows, grouped for rendering: each group in navigation order, carrying the rows the
 * filter left it, and absent altogether once the filter has left it none. */
export function settingSections(entries: readonly SettingEntry[]): SettingSection[] {
  return SETTING_GROUPS.map((group) => ({
    id: group.id,
    title: group.title,
    entries: entries.filter((entry) => entry.group === group.id),
  })).filter((section) => section.entries.length > 0);
}
