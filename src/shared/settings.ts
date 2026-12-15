import * as z from "zod";
import { EditorChoice } from "./editors";
import { defaultTheme, ThemeId } from "./themes";

export type NumberRange = { readonly min: number; readonly max: number; readonly step: number };

export const DIFF_FONT_SIZE: NumberRange = { min: 8, max: 32, step: 1 };
export const DIFF_LINE_HEIGHT: NumberRange = { min: 1, max: 3, step: 0.1 };
export const DIFF_TAB_SIZE: NumberRange = { min: 1, max: 8, step: 1 };

const FontFamily = z.string().trim().min(1).max(200);

export const PROMPT_TEMPLATE_MAX = 4000;
const PromptTemplate = z.string().trim().min(1).max(PROMPT_TEMPLATE_MAX);

export const QueueWatchEvery = z.enum(["off", "5m", "10m", "30m"]);
export type QueueWatchEvery = z.infer<typeof QueueWatchEvery>;

export const AutoReviewSender = z
  .string()
  .max(100)
  .regex(/^[A-Za-z0-9](?:[A-Za-z0-9_-]*[A-Za-z0-9])?(?:\[bot\])?(?:\/[a-z0-9][a-z0-9_.-]*)?$/u);
export type AutoReviewSender = z.infer<typeof AutoReviewSender>;

export const AUTO_REVIEW_SENDERS_MAX = 50;

export const AutoReviewFrom = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("anyone") }),
  z.object({
    kind: z.literal("only"),
    senders: z.array(AutoReviewSender).max(AUTO_REVIEW_SENDERS_MAX),
  }),
]);
export type AutoReviewFrom = z.infer<typeof AutoReviewFrom>;

export const AutoReviewMaxLines = z.union([z.int().min(1).max(1_000_000), z.literal("off")]);
export type AutoReviewMaxLines = z.infer<typeof AutoReviewMaxLines>;

export const AUTO_REVIEW_PER_DAY: NumberRange = { min: 1, max: 20, step: 1 };

function bounded(range: NumberRange) {
  return (range.step === 1 ? z.int() : z.number()).min(range.min).max(range.max);
}

function choice<T extends z.ZodType>(schema: T) {
  return schema.optional().catch(undefined);
}

export const StoredAutoReview = z.object({
  on: choice(z.boolean()),
  from: choice(AutoReviewFrom),
  maxLines: choice(AutoReviewMaxLines),
  perDay: choice(bounded(AUTO_REVIEW_PER_DAY)),
  newCommits: choice(z.boolean()),
});
export type StoredAutoReview = z.infer<typeof StoredAutoReview>;

export type AutoReviewSettings = {
  readonly [Key in keyof StoredAutoReview]-?: Exclude<StoredAutoReview[Key], undefined>;
};

export const Settings = z.object({
  theme: choice(ThemeId),
  fileTreeFlattenFolders: choice(z.boolean()),
  diffFontFamily: choice(FontFamily),
  diffFontSize: choice(bounded(DIFF_FONT_SIZE)),
  diffLineHeight: choice(bounded(DIFF_LINE_HEIGHT)),
  diffTabSize: choice(bounded(DIFF_TAB_SIZE)),
  diffLigatures: choice(z.boolean()),
  diffWrap: choice(z.boolean()),
  editor: choice(EditorChoice),
  postableIncludesEvidence: choice(z.boolean()),
  pullRequestPrompt: choice(PromptTemplate),
  branchPrompt: choice(PromptTemplate),
  queueWatch: choice(QueueWatchEvery),
  autoReview: choice(StoredAutoReview),
});
export type Settings = z.infer<typeof Settings>;

export type SettingsPatch = { [Key in keyof Settings]?: Settings[Key] | undefined };

export const SETTING_KEYS = Object.keys(Settings.shape) as readonly (keyof Settings)[];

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
      // Each key's value type is checked by Settings itself; the cast only satisfies the dynamic key.
      (next as Record<string, unknown>)[key] = value;
    }
  }
  return next;
}

export type ResolvedSettings = {
  readonly [Key in Exclude<keyof Settings, "autoReview">]-?: Exclude<Settings[Key], undefined>;
} & { readonly autoReview: AutoReviewSettings };

export const SETTINGS_DEFAULTS: Omit<ResolvedSettings, "theme"> = {
  // Spelled exactly as design/globals.css's bundled stack; the renderer matches this string.
  diffFontFamily: "Geist Mono",
  diffFontSize: 13,
  diffLineHeight: 1.5,
  diffTabSize: 2,
  diffLigatures: true,
  diffWrap: false,
  editor: "none",
  fileTreeFlattenFolders: true,
  postableIncludesEvidence: false,
  pullRequestPrompt:
    '/code-review PR {pr} in {worktree} against {base} — then present the findings using the rvw CLI with --pr {pr} --repo "{worktree}" --base {base}. Before you start, read "{history}" for the earlier reviews of this pull request, the commit the last one read, and the conversation so far. If there was an earlier review, look hardest at what changed since that commit, and say for each earlier finding whether it was addressed.',
  branchPrompt:
    'Review the commits on my branch {branch} of {repo} against {base}, in "{checkout}", and present the findings using the rvw CLI: run rvw init --base {base} --head {branch} there and follow the skill rvw skills points at. It is my own branch and the findings are for me to fix, so write no postable. Before you start, read "{history}" for the earlier reviews of this branch and what I marked on them, and carry what still applies with rvw carry.',
  queueWatch: "off",
  autoReview: { on: false, from: { kind: "anyone" }, maxLines: 800, perDay: 3, newCommits: false },
};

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

// Rounded: Pierre's virtualizer needs whole-pixel rows (13px × 1.5 → 20).
export function diffLineHeightPx(
  resolved: Pick<ResolvedSettings, "diffFontSize" | "diffLineHeight">,
): number {
  return Math.round(resolved.diffFontSize * resolved.diffLineHeight);
}
