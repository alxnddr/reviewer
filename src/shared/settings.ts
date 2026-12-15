import * as z from "zod";
import { defaultTheme, EditorChoice, ThemeId } from "./contracts";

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
 * `shared/pull-request-prompt.ts`).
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

/** Who a pull request may come from for Reviewer to review it on its own: a login, matched
 * against the author, or an `org/team` slug, matched against a team its review was requested of.
 * Lowercase letters only in a team's half, as GitHub writes a slug. */
export const AutoReviewSender = z
  .string()
  .max(100)
  .regex(/^[A-Za-z0-9](?:[A-Za-z0-9_-]*[A-Za-z0-9])?(?:\[bot\])?(?:\/[a-z0-9][a-z0-9_.-]*)?$/u);
export type AutoReviewSender = z.infer<typeof AutoReviewSender>;

/** The most names "Only these people" holds. */
export const AUTO_REVIEW_SENDERS_MAX = 50;

export const AutoReviewFrom = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("anyone") }),
  z.object({
    kind: z.literal("only"),
    senders: z.array(AutoReviewSender).max(AUTO_REVIEW_SENDERS_MAX),
  }),
]);
export type AutoReviewFrom = z.infer<typeof AutoReviewFrom>;

/** The size past which a pull request is not reviewed on its own, in changed lines, or `off`. */
export const AutoReviewMaxLines = z.union([z.int().min(1).max(1_000_000), z.literal("off")]);
export type AutoReviewMaxLines = z.infer<typeof AutoReviewMaxLines>;

/** How many reviews Reviewer may start on its own in a day. */
export const AUTO_REVIEW_PER_DAY: NumberRange = { min: 1, max: 20, step: 1 };

/** A number that must survive a hand edit: a stored value outside the range is a value the
 * dialog could never have written, so it reads as "never chosen" rather than as a clamp. */
function bounded(range: NumberRange) {
  return (range.step === 1 ? z.int() : z.number()).min(range.min).max(range.max);
}

/** Absent, or unreadable, both mean "never chosen" — for this key only. */
function choice<T extends z.ZodType>(schema: T) {
  return schema.optional().catch(undefined);
}

/** The knobs of Review automatically, each salvaged on its own like a key of `Settings`. */
export const StoredAutoReview = z.object({
  on: choice(z.boolean()),
  from: choice(AutoReviewFrom),
  maxLines: choice(AutoReviewMaxLines),
  perDay: choice(bounded(AUTO_REVIEW_PER_DAY)),
  newCommits: choice(z.boolean()),
});
export type StoredAutoReview = z.infer<typeof StoredAutoReview>;

/** Review automatically, decided: what main's background check acts on. */
export type AutoReviewSettings = {
  readonly [Key in keyof StoredAutoReview]-?: Exclude<StoredAutoReview[Key], undefined>;
};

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
  /** What Review and Re-review put on the clipboard once the worktree is ready — the words the
   * reader's agent is given: pasted by the reader, or handed to the command they set
   * (`main/agent-command/`). One template for both: what a re-review differs by is in the
   * history file it names. */
  pullRequestPrompt: choice(PromptTemplate),
  /** What Review puts on the clipboard, or hands the reader's command, for one of the reader's own
   * branches: `{repo}`, `{branch}`, `{checkout}`, `{base}`, `{head}` and `{history}`
   * (`lib/branch-prompt.ts`). */
  branchPrompt: choice(PromptTemplate),
  /** Whether main asks GitHub for the review queue in the background, and how often, to tell the
   * reader when a pull request starts needing their review (`main/queue-watch/`). A setting and
   * not main's own key like the command, because it names no program: the window can at most
   * make main ask the reader's own queue more often. */
  queueWatch: choice(QueueWatchEvery),
  /** Whether main's background check starts the reader's command on a new review request by
   * itself, and within which limits (`shared/auto-review.ts`), so a stack of twenty requests does
   * not spend the reader's agent on twenty reviews. A setting, not main's key: it names no program,
   * and main runs only the line the reader confirmed. */
  autoReview: choice(StoredAutoReview),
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
  readonly [Key in Exclude<keyof Settings, "autoReview">]-?: Exclude<Settings[Key], undefined>;
} & { readonly autoReview: AutoReviewSettings };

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
  // The last sentences hand the agent the pull request's history (`{history}`, a file main writes
  // the moment the prompt is built): the earlier reviews here, the commit the last one read, and
  // GitHub's conversation, so a re-review knows what changed and what was settled. Quoted like
  // `{worktree}`, for the same space.
  pullRequestPrompt:
    '/code-review PR {pr} in {worktree} against {base} — then present the findings using the rvw CLI with --pr {pr} --repo "{worktree}" --base {base}. Before you start, read "{history}" for the earlier reviews of this pull request, the commit the last one read, and the conversation so far. If there was an earlier review, look hardest at what changed since that commit, and say for each earlier finding whether it was addressed.',
  // The reader's own branch: nobody else reads these findings, so no `postable`; `--head
  // {branch}` because main's own worktree of a branch is detached, where rvw init's default head
  // would be a commit and the review no longer of the branch.
  branchPrompt:
    'Review the commits on my branch {branch} of {repo} against {base}, in "{checkout}", and present the findings using the rvw CLI: run rvw init --base {base} --head {branch} there and follow the skill rvw skills points at. It is my own branch and the findings are for me to fix, so write no postable. Before you start, read "{history}" for the earlier reviews of this branch and what I marked on them, and carry what still applies with rvw carry.',
  // Off until the reader turns it on: it is the one ask made while nobody looks, every check costs
  // `gh` runs, and on a signed build the first notification asks macOS's permission, which is
  // better asked while the reader is looking at the setting than while they are away.
  queueWatch: "off",
  // Off, and when on, narrow: new requests only, three a day, nothing over 800 changed lines.
  autoReview: { on: false, from: { kind: "anyone" }, maxLines: 800, perDay: 3, newCommits: false },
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
    branchPrompt: settings.branchPrompt ?? SETTINGS_DEFAULTS.branchPrompt,
    queueWatch: settings.queueWatch ?? SETTINGS_DEFAULTS.queueWatch,
    autoReview: resolveAutoReview(settings.autoReview ?? {}),
  };
}

export function resolveAutoReview(stored: StoredAutoReview): AutoReviewSettings {
  const defaults = SETTINGS_DEFAULTS.autoReview;
  return {
    on: stored.on ?? defaults.on,
    from: stored.from ?? defaults.from,
    maxLines: stored.maxLines ?? defaults.maxLines,
    perDay: stored.perDay ?? defaults.perDay,
    newCommits: stored.newCommits ?? defaults.newCommits,
  };
}

/** The row height the diff renders at, in pixels: the multiplier applied to the font size and
 * rounded, because Pierre's virtualizer estimates rows in whole pixels and a fractional line
 * height drifts its scroll math against the measured DOM. */
export function diffLineHeightPx(
  resolved: Pick<ResolvedSettings, "diffFontSize" | "diffLineHeight">,
): number {
  return Math.round(resolved.diffFontSize * resolved.diffLineHeight);
}
