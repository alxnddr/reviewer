import {
  commandLabel,
  type CommandPart,
  type CommandValueName,
  type CommandWord,
} from "../../../shared/agent-command";
import type { GitHubQueue } from "../../../shared/github-ipc";
import { pullRequestUrl, type PullRequest } from "../../../shared/pull-request";
import { withoutUnshowable } from "../../../shared/unshowable";
import type { PullRequestWorktree } from "../../../shared/pull-request-ipc";
import { expandPrompt } from "../../../shared/pull-request-prompt";
import { shortPath } from "./short-path";

// The values the Settings row's live preview fills a draft with, and each argument as its box
// draws it, so the reader sees what their program will be handed before anything runs: the
// program, then one box per argument, a value inside an argument boxed again within it. The values
// are the first pull request in their queue when there is one, so they are ones the reader
// recognises, else an invented one. Pure, with the queue and the worktree list handed in, so the
// row reads the stores and this reads none.
//
// **Paths are main's, guessed from what the window knows.** Main computes the worktree, the prompt
// file and the history file from the pull request under its own data folder, which the window is
// never told. A worktree Review Pull Request… made is listed with its real path, so its data folder
// is that path less its last three folders; with none made yet the preview starts each path at
// `…/Reviewer`, the folder's own name, rather than a home folder the window would have to guess
// (`lib/short-path.ts` says why it never does). Either way a path is cut in the middle to fit, and
// the whole value is the box's tooltip.
//
// The title and the author are scrubbed by the rule main applies before they become values
// (`withoutUnshowable`, in `main/agent-command/runner.ts`), so a control character or a lone
// surrogate in a pull request's title is drawn here as the program will be handed it.

/** Where the preview takes its values from. */
export type PreviewSource =
  | {
      kind: "queue";
      pr: PullRequest;
      title: string;
      author: string | null;
      base: string;
      head: string;
    }
  | { kind: "example" };

/** The invented pull request, when the queue has none. */
const EXAMPLE = {
  pr: { host: "github.com", owner: "octo", repo: "app", number: 12 },
  title: "Add retry to uploads",
  author: "lee",
  base: "main",
  head: "4f1c2a9b7d3e5f60718293a4b5c6d7e8f9012345",
} as const satisfies Omit<Extract<PreviewSource, { kind: "queue" }>, "kind">;

/** The queue's first pull request with a base to fetch against, else the example. */
export function previewSource(queue: GitHubQueue | null): PreviewSource {
  const item = queue?.items.find((queued) => queued.base !== null);
  if (item?.base === undefined || item.base === null) {
    return { kind: "example" };
  }
  return {
    kind: "queue",
    pr: item.pullRequest,
    title: item.title,
    author: item.author,
    base: item.base,
    head: item.head,
  };
}

/** The sentence over the preview. */
export function previewHeading(source: PreviewSource): string {
  switch (source.kind) {
    case "queue":
      return `For ${source.pr.owner}/${source.pr.repo} #${source.pr.number}, from your queue, this runs:`;
    case "example":
      return "For an example pull request, this runs:";
  }
}

/** Where the data folder is drawn from when no worktree tells the window. */
const UNKNOWN_DATA = "…/Reviewer";
const WORKTREE_TAIL = /\/worktrees\/[^/]+\/[^/]+$/u;

/** Main's data folder, read off a worktree Review Pull Request… made, or null when none is
 * listed. */
export function dataFolderOf(worktrees: readonly PullRequestWorktree[]): string | null {
  for (const row of worktrees) {
    if (WORKTREE_TAIL.test(row.path)) {
      return row.path.replace(WORKTREE_TAIL, "");
    }
  }
  return null;
}

/** Every value a line can name, as the preview's pull request would have it. */
export type PreviewValues = { readonly [Name in CommandValueName]: string };

/** The values for `source`, with `{prompt}` the reader's own template filled in. */
export function previewValues(
  source: PreviewSource,
  dataFolder: string | null,
  template: string,
): PreviewValues {
  const facts = source.kind === "queue" ? source : EXAMPLE;
  const root = dataFolder ?? UNKNOWN_DATA;
  const folder = `${facts.pr.owner.toLowerCase()}/${facts.pr.repo.toLowerCase()}-${facts.pr.number}`;
  const worktree = `${root}/worktrees/${folder}`;
  const history = `${root}/history/${folder}.md`;
  return {
    worktree,
    prompt_file: `${root}/runs/${folder}/prompt.md`,
    prompt: expandPrompt(template, {
      pr: pullRequestUrl(facts.pr),
      worktree,
      base: `origin/${facts.base}`,
      head: facts.head,
      history,
    }),
    title: withoutUnshowable(facts.title),
    label: commandLabel(facts.pr),
    pr: pullRequestUrl(facts.pr),
    base: facts.base,
    head: facts.head,
    since: "",
    history,
    author: withoutUnshowable(facts.author ?? ""),
    kind: "review",
    focus: "",
  };
}

/** The values a path holds, cut in the middle; the rest are cut at the end. */
const PATH_VALUES: ReadonlySet<CommandValueName> = new Set(["worktree", "prompt_file", "history"]);

/** The most characters a box shows. A path keeps its last folders; text its start. */
const PATH_SHOWN = 32;
const TEXT_SHOWN = 36;
const COMMIT_SHOWN = 7;

/** One value as its box draws it: what fits, the whole value for the tooltip, and whether it is
 * empty (a first review's `{since}`), which the box says in words. */
export type ShownValue = { shown: string; whole: string; empty: boolean };

export function shownValue(name: CommandValueName, value: string): ShownValue {
  if (value === "") {
    return { shown: "empty", whole: "Empty for this pull request", empty: true };
  }
  const oneLine = value.replaceAll(/\s+/gu, " ");
  if (PATH_VALUES.has(name)) {
    return { shown: shortPath(value, PATH_SHOWN), whole: value, empty: false };
  }
  if (name === "head" || name === "since") {
    return { shown: `${value.slice(0, COMMIT_SHOWN)}…`, whole: value, empty: false };
  }
  const shown = oneLine.length > TEXT_SHOWN ? `${oneLine.slice(0, TEXT_SHOWN - 1)}…` : oneLine;
  return { shown, whole: value, empty: false };
}

/** A piece of one argument's box: its text (the home as `~`), or a value with its box decided. */
export type PreviewPiece =
  | { kind: "text"; text: string }
  | { kind: "value"; name: CommandValueName; value: ShownValue };

/** One part of an argument as its box draws it. */
function previewPiece(part: CommandPart, values: PreviewValues): PreviewPiece {
  switch (part.kind) {
    case "text":
      return part;
    case "home":
      return { kind: "text", text: "~" };
    case "value":
      return { kind: "value", name: part.name, value: shownValue(part.name, values[part.name]) };
  }
}

/** One argument as its box draws it, left to right. */
export function previewArgument(word: CommandWord, values: PreviewValues): PreviewPiece[] {
  return word.map((part) => previewPiece(part, values));
}
