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

const EXAMPLE = {
  pr: { host: "github.com", owner: "octo", repo: "app", number: 12 },
  title: "Add retry to uploads",
  author: "lee",
  base: "main",
  head: "4f1c2a9b7d3e5f60718293a4b5c6d7e8f9012345",
} as const satisfies Omit<Extract<PreviewSource, { kind: "queue" }>, "kind">;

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

export function previewHeading(source: PreviewSource): string {
  switch (source.kind) {
    case "queue":
      return `For ${source.pr.owner}/${source.pr.repo} #${source.pr.number}, from your queue, this runs:`;
    case "example":
      return "For an example pull request, this runs:";
  }
}

const UNKNOWN_DATA = "…/Reviewer";
const WORKTREE_TAIL = /\/worktrees\/[^/]+\/[^/]+$/u;

export function dataFolderOf(worktrees: readonly PullRequestWorktree[]): string | null {
  for (const row of worktrees) {
    if (WORKTREE_TAIL.test(row.path)) {
      return row.path.replace(WORKTREE_TAIL, "");
    }
  }
  return null;
}

export type PreviewValues = { readonly [Name in CommandValueName]: string };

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

const PATH_VALUES: ReadonlySet<CommandValueName> = new Set(["worktree", "prompt_file", "history"]);

const PATH_SHOWN = 32;
const TEXT_SHOWN = 36;
const COMMIT_SHOWN = 7;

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

export type PreviewPiece =
  | { kind: "text"; text: string }
  | { kind: "value"; name: CommandValueName; value: ShownValue };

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

export function previewArgument(word: CommandWord, values: PreviewValues): PreviewPiece[] {
  return word.map((part) => previewPiece(part, values));
}
