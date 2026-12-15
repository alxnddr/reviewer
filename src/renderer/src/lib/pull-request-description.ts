import type { RootContent } from "mdast";
import { PULL_REQUEST_BODY_MAX, type GitHubPullRequestInfo } from "../../../shared/github-ipc";
import { parseMarkdown } from "../../../shared/markdown";
import type { Loadable } from "../stores/pull-request-facts";

type TextSpan = { start: number; end: number };

// PR templates are full of HTML comments, and the app renders no HTML.
export function descriptionMarkdown(body: string): string {
  const cuts: TextSpan[] = [];
  const visit = (node: RootContent): void => {
    if (node.type === "html") {
      const value = node.value.trim();
      const start = node.position?.start.offset;
      const end = node.position?.end.offset;
      if (
        value.startsWith("<!--") &&
        value.endsWith("-->") &&
        start !== undefined &&
        end !== undefined
      ) {
        cuts.push({ start, end });
      }
      return;
    }
    if ("children" in node) {
      for (const child of node.children) {
        visit(child);
      }
    }
  };
  for (const child of parseMarkdown(body).children) {
    visit(child);
  }
  let text = body;
  for (const cut of cuts.toSorted((a, b) => b.start - a.start)) {
    text = text.slice(0, cut.start) + text.slice(cut.end);
  }
  return text.trim();
}

export type DescriptionView =
  | { kind: "waiting" }
  | { kind: "none" }
  | { kind: "shown"; text: string; author: string | null; cutShort: boolean };

export function descriptionView(
  info: Loadable<GitHubPullRequestInfo> | null,
  signedIn: boolean,
): DescriptionView {
  if (!signedIn) {
    return { kind: "none" };
  }
  if (info === null) {
    return { kind: "waiting" };
  }
  switch (info.phase) {
    case "idle":
    case "loading":
      return { kind: "waiting" };
    case "failed":
      return { kind: "none" };
    case "loaded": {
      const text = descriptionMarkdown(info.value.body);
      return text === ""
        ? { kind: "none" }
        : {
            kind: "shown",
            text,
            author: info.value.author,
            cutShort: info.value.body.length >= PULL_REQUEST_BODY_MAX,
          };
    }
  }
}

export function descriptionLabel(author: string | null): string {
  return author === null ? "Description" : `${author}'s description`;
}
