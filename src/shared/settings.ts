import * as z from "zod";
import { defaultTheme, EditorChoice, ThemeId } from "./contracts";
import { GitHubOwner } from "./pull-request";

// The app's settings: the reader's own choices, as opposed to a session's state. This module is
// the contract every side agrees on — main persists exactly this shape, the IPC rows for
// `settings:get` / `settings:set` validate against it, and the renderer's store is `z.infer` of
// it — so a setting added here is visible to all three at once, and one added anywhere else is
// a compile error somewhere.
//
// Two shapes, deliberately. `Settings` is what is *stored*: every key optional, absent meaning
// "never chosen". `ResolvedSettings` is what is *applied*: every key present, the absent ones
// filled from `resolveSettings`. Persisting only the choices — the session.ts inputs-not-derived
// precedent — is what lets a default change in a later build reach every reader who never
// touched that setting, and what lets the settings dialog know which rows to offer a reset on.
// Writing resolved values to disk would freeze today's defaults into every settings file.
//
// Every key is salvaged on its own rather than the object as a whole: `settings.json` is hand-
// editable, and a font size typed as `"big"` must cost the reader that one setting, not their
// theme and everything else in the file. `.catch(undefined)` turns an unreadable value back
// into "never chosen" for that key alone. A non-object file still fails whole, which
// `parseSettings` in main answers with the empty object.

/** The bounds a number setting is clamped to, shared by the schema and the dialog's stepper
 * so the two cannot disagree about what a legal value is. */
export type NumberRange = { readonly min: number; readonly max: number; readonly step: number };

/** Pierre lays the diff out on a 13px register; 8 is the smallest a monospace glyph still
 * reads at, 32 the largest before a split diff shows nothing but a few tokens per row. */
export const DIFF_FONT_SIZE: NumberRange = { min: 8, max: 32, step: 1 };
/** A multiplier of the font size, not a pixel height, so a bigger font keeps its proportions
 * without a second edit. 1 is glyphs touching; 3 is triple-spaced. */
export const DIFF_LINE_HEIGHT: NumberRange = { min: 1, max: 3, step: 0.1 };
/** How wide a tab character renders. 8 is what `git diff` itself assumes; 1 is the floor CSS
 * `tab-size` accepts. */
export const DIFF_TAB_SIZE: NumberRange = { min: 1, max: 8, step: 1 };

/** A free-form CSS font-family list, as the reader types it: `JetBrains Mono` or
 * `"Fira Code", Menlo`. Applied *ahead of* the bundled fallback stack, never instead of it, so
 * a name that is not installed costs nothing — the diff falls through to Geist Mono. The cap
 * is there because the value is interpolated into a style property; it is not a security
 * boundary (a custom property cannot escape its declaration), just a guard against a pasted
 * paragraph. */
const FontFamily = z.string().trim().min(1).max(200);

/** The prompt Review Pull Request… copies for the reader's agent: free text with `{pr}`,
 * `{worktree}`, `{base}`, `{head}` and `{history}` placeholders (expanded by
 * `lib/pull-request-prompt.ts`).
 * Trimmed so a template that is only whitespace reads as never chosen, rather than as a choice
 * to copy nothing; capped as a guard against a pasted file, not as a policy — a prompt is a
 * paragraph or two. */
export const PROMPT_TEMPLATE_MAX = 4000;
const PromptTemplate = z.string().trim().min(1).max(PROMPT_TEMPLATE_MAX);

/** How often main's background check asks GitHub for the reader's review queue
 * (`main/queue-watch/`), or `off`. A choice of four rather than a number of minutes: under five the
 * check would spend `gh` runs on a queue that rarely moves that fast, and past thirty a request
 * would wait longer than the reader does. */
export const QueueWatchEvery = z.enum(["off", "5m", "10m", "30m"]);
export type QueueWatchEvery = z.infer<typeof QueueWatchEvery>;

/** A number that must survive a hand edit: a stored value outside the range is a value the
 * dialog could never have written, so it reads as "never chosen" rather than as a clamp. */
function bounded(range: NumberRange) {
  return (range.step === 1 ? z.int() : z.number()).min(range.min).max(range.max);
}

/** Absent, or unreadable, both mean "never chosen" — for this key only. */
function choice<T extends z.ZodType>(schema: T) {
  return schema.optional().catch(undefined);
}

export const Settings = z.object({
  /** One curated theme. Absent until first picked; the OS preference seeds the default. */
  theme: choice(ThemeId),
  /** Whether the changed-files tree draws a run of single-child folders as one row
   * (`src/renderer/src/lib`) instead of one row per folder. On is the tree library's own
   * default and costs vertical space nowhere; off costs rows but keeps every name legible in
   * a narrow rail, where a long chain is ellipsified into something no reader can parse. */
  fileTreeFlattenFolders: choice(z.boolean()),
  /** The code font: the diff, and every other surface that quotes code (snippets in the
   * comments rail, inline code in a comment). One font, so a quoted line looks like the line
   * it quotes. */
  diffFontFamily: choice(FontFamily),
  diffFontSize: choice(bounded(DIFF_FONT_SIZE)),
  diffLineHeight: choice(bounded(DIFF_LINE_HEIGHT)),
  diffTabSize: choice(bounded(DIFF_TAB_SIZE)),
  /** Whether the code font may join glyphs (`=>`, `!==`). Off is the honest rendering of a
   * diff — a ligature can hide which character actually changed. */
  diffLigatures: choice(z.boolean()),
  /** Wrap long lines in place of a horizontal scrollbar. */
  diffWrap: choice(z.boolean()),
  /** Where Open in Editor sends a file (`shared/editors.ts`). `none` is a value rather than an
   * absent key because the controls that use it are always drawn: they read the resolved
   * record and need one answer — disabled, and why — until an editor is picked. */
  editor: choice(EditorChoice),
  /** Whether a comment copied for the change's author carries its evidence, folded under a
   * `<details>` (`shared/postable-comment.ts`). Off by default because evidence is written to
   * the reader — the command they would rerun, the output that convinced the agent — and
   * sending it to someone else is a choice, not something a copy should do unasked. */
  postableIncludesEvidence: choice(z.boolean()),
  /** What Review Pull Request… and the start screen's Review put on the clipboard once the
   * worktree is ready — the words the reader's agent is given: pasted by the reader, or handed to
   * the command they set (`main/agent-command/`). */
  pullRequestPrompt: choice(PromptTemplate),
  /** What the overview's "the pull request moved" line and the start screen's Re-review copy once
   * the new commits are fetched into the pull request's worktree: the reader's way of asking their
   * agent to review what changed since the commit the last review read — the same template as
   * `pullRequestPrompt`, plus `{since}`, that commit. */
  pullRequestReReviewPrompt: choice(PromptTemplate),
  /** The reader's GitHub login, for Review Pull Request…'s inbox: the open pull requests that
   * request this user's review. Not a credential — a name anyone can read on their profile —
   * and needed only because an unauthenticated search cannot say "me". Held to GitHub's login
   * charset (`GitHubOwner`), so a hand-edited value with a space or a `:` in it reads as never
   * chosen rather than reaching the search as an extra qualifier. */
  githubUsername: choice(GitHubOwner),
  /** Whether GitHub calls may go through the reader's own `gh` when it is installed and signed
   * in (`main/github/gh/`), so no token has to be pasted. On by default: it asks gh to make a
   * request, never for its token, and with no gh it changes nothing. */
  useGh: choice(z.boolean()),
  /** Whether main asks GitHub for the review queue in the background, and how often, to tell the
   * reader when a pull request starts needing their review (`main/queue-watch/`). A setting and
   * not main's own key like the command, because it names no program: the window can at most
   * make main ask the reader's own queue more often. */
  queueWatch: choice(QueueWatchEvery),
  // Which gh to run is deliberately not a setting: a value here is one the window can write
  // (`settings:set`), and main runs it. Main alone keeps it, from its own open dialog
  // (`main/github/gh/chosen-gh.ts`).
});
export type Settings = z.infer<typeof Settings>;

/** A change to some settings: a key set to `undefined` is a reset to the default, which is
 * the one thing `Partial<Settings>` cannot say under `exactOptionalPropertyTypes`. */
export type SettingsPatch = { [Key in keyof Settings]?: Settings[Key] | undefined };

export const SETTING_KEYS = Object.keys(Settings.shape) as readonly (keyof Settings)[];

/** The settings with `patch` applied. A reset (`undefined`) removes the key rather than
 * storing `undefined`, so what is persisted is only ever the choices that were made. */
export function mergeSettings(current: Settings, patch: SettingsPatch): Settings {
  const next: Settings = { ...current };
  for (const key of SETTING_KEYS) {
    if (!(key in patch)) {
      continue;
    }
    const value = patch[key];
    if (value === undefined) {
      delete next[key];
    } else {
      // The catalog of keys is closed and each branch of the union is written by the dialog
      // against its own key, so the assignment is sound; the cast is what TypeScript needs to
      // write one loop instead of a statement per key.
      (next as Record<string, unknown>)[key] = value;
    }
  }
  return next;
}

/** Every setting, decided: what the app actually applies. */
export type ResolvedSettings = {
  readonly [Key in keyof Settings]-?: Exclude<Settings[Key], undefined>;
};

/** The values a fresh install runs on. `theme` is not here because its default is not a
 * constant — it follows the OS until the reader picks one (`resolveSettings`). */
export const SETTINGS_DEFAULTS: Omit<ResolvedSettings, "theme"> = {
  // Geist Mono, spelled the way the bundled stack spells it in design/globals.css. The
  // renderer treats this exact value as "not overridden" and leaves the stylesheet alone,
  // which is what keeps the fresh-install rendering byte-identical to the one before this
  // setting existed.
  diffFontFamily: "Geist Mono",
  // Pierre's own register: 13px on 20px rows (1.5 × 13 rounds to 20), two-column tabs.
  diffFontSize: 13,
  diffLineHeight: 1.5,
  diffTabSize: 2,
  diffLigatures: true,
  diffWrap: false,
  editor: "none",
  // What the tree did before it was a setting, and what `@pierre/trees` does when told
  // nothing: a chain of empty folders is one row.
  fileTreeFlattenFolders: true,
  postableIncludesEvidence: false,
  // In the spirit of the start screen's prompt (`components/AgentPrompt.tsx`): the reader's
  // half — however they ask their agent for a review — then the one clause that is the app's,
  // saying where the findings go, with `--pr` so the review knows its pull request. `{pr}` is
  // the pull request's URL, which `rvw emit --pr` reads unambiguously; `{base}` is the
  // freshly fetched remote-tracking branch, so the agent compares against the base as it is
  // now and not a stale local one. The rvw clause repeats `{worktree}` and `{base}` as flags
  // because `rvw emit` otherwise resolves the range from wherever the agent's shell happens to
  // stand and guesses a fork point — a review authored against `{base}` then presented
  // against some other diff, or none. Quoted, because the worktree lives under userData,
  // which on macOS is `~/Library/Application Support/…` — a space a shell would split on.
  //
  // The last sentence hands the agent the pull request's history (`{history}`, a file main writes
  // the moment the prompt is built): the earlier reviews here and GitHub's conversation, so a
  // review of a pull request someone already discussed does not raise again what was settled.
  // Quoted like `{worktree}`, for the same space.
  pullRequestPrompt:
    '/code-review PR {pr} in {worktree} against {base} — then present the findings using the rvw CLI with --pr {pr} --repo "{worktree}" --base {base}. Before you start, read "{history}" for the earlier reviews of this pull request and the conversation so far.',
  // The same shape, narrowed to the new commits: the review and the rvw clause both start at
  // `{since}`, the commit the last review read, so the new review is a short tour of what changed
  // rather than the whole pull request again. Its history sentence asks for one thing more: what
  // became of each earlier finding, which is the question a re-review exists to answer.
  pullRequestReReviewPrompt:
    '/code-review what PR {pr} changed since {since}, in {worktree} against {since} — then present the findings using the rvw CLI with --pr {pr} --repo "{worktree}" --base {since}. Before you start, read "{history}" for the earlier reviews and the conversation so far, and say for each earlier finding whether it was addressed.',
  // No login until the reader gives one: the empty string is "not set", which the inbox reads as
  // the pointer to Settings rather than as a search (`githubLogin`).
  githubUsername: "",
  useGh: true,
  // Off until the reader turns it on: it is the one ask made while nobody looks, every check costs
  // `gh` runs, and on a signed build the first notification asks macOS's permission, which is
  // better asked while the reader is looking at the setting than while they are away.
  queueWatch: "off",
};

/** Fills every unchosen key. `systemDark` is an input rather than read here so this stays a
 * pure function the renderer, main and the tests can all call. */
export function resolveSettings(
  settings: Settings,
  env: { systemDark: boolean },
): ResolvedSettings {
  return {
    theme: settings.theme ?? defaultTheme(env.systemDark),
    diffFontFamily: settings.diffFontFamily ?? SETTINGS_DEFAULTS.diffFontFamily,
    diffFontSize: settings.diffFontSize ?? SETTINGS_DEFAULTS.diffFontSize,
    diffLineHeight: settings.diffLineHeight ?? SETTINGS_DEFAULTS.diffLineHeight,
    diffTabSize: settings.diffTabSize ?? SETTINGS_DEFAULTS.diffTabSize,
    diffLigatures: settings.diffLigatures ?? SETTINGS_DEFAULTS.diffLigatures,
    diffWrap: settings.diffWrap ?? SETTINGS_DEFAULTS.diffWrap,
    editor: settings.editor ?? SETTINGS_DEFAULTS.editor,
    fileTreeFlattenFolders:
      settings.fileTreeFlattenFolders ?? SETTINGS_DEFAULTS.fileTreeFlattenFolders,
    postableIncludesEvidence:
      settings.postableIncludesEvidence ?? SETTINGS_DEFAULTS.postableIncludesEvidence,
    pullRequestPrompt: settings.pullRequestPrompt ?? SETTINGS_DEFAULTS.pullRequestPrompt,
    pullRequestReReviewPrompt:
      settings.pullRequestReReviewPrompt ?? SETTINGS_DEFAULTS.pullRequestReReviewPrompt,
    githubUsername: settings.githubUsername ?? SETTINGS_DEFAULTS.githubUsername,
    useGh: settings.useGh ?? SETTINGS_DEFAULTS.useGh,
    queueWatch: settings.queueWatch ?? SETTINGS_DEFAULTS.queueWatch,
  };
}

/** The resolved GitHub login, or null while none is set — the one reading of the empty default,
 * so no caller compares against `""` itself. */
export function githubLogin(resolved: Pick<ResolvedSettings, "githubUsername">): string | null {
  return resolved.githubUsername === "" ? null : resolved.githubUsername;
}

/** The row height the diff renders at, in pixels: the multiplier applied to the font size and
 * rounded, because Pierre's virtualizer estimates rows in whole pixels and a fractional line
 * height drifts its scroll math against the measured DOM. */
export function diffLineHeightPx(
  resolved: Pick<ResolvedSettings, "diffFontSize" | "diffLineHeight">,
): number {
  return Math.round(resolved.diffFontSize * resolved.diffLineHeight);
}
