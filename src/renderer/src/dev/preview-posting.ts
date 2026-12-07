import type { CommitSha } from "../../../shared/git";
import type { GitHubPullRequestActivity, GitHubReviewThread } from "../../../shared/github-ipc";
import type { GitHubPostedState, GitHubStatus } from "../../../shared/github-posting";
import { NO_RESOLUTIONS, withResolution } from "../../../shared/comment-resolution";
import type { CommentResolutions } from "../../../shared/comment-resolution";
import type { PullRequest } from "../../../shared/pull-request";
import type { Comment } from "../../../shared/review";
import { NO_POSTING, type PostingState } from "../lib/github-posting";
import type { GitHubCheckState } from "../lib/github-links";

// The posting scenes (`components/PostSheet.tsx`, the rail's foot in `GitHubPosting.tsx`, and a
// card's "For the author" header), as data `preview.ts` seeds: the comments, where they stand on
// GitHub, the reader's marks, GitHub's diff check, the open conversations GitHub answered, who the
// window can post as, and whether the sheet is open. Dev-only, like the harness.

/** The pull request the posting scenes are reviews of. */
export const POSTING_PR: PullRequest = {
  host: "github.com",
  owner: "acme",
  repo: "widget",
  number: 42,
};

/** The commit the review read, which GitHub's head still is unless a scene moves it. */
export const POSTING_HEAD: CommitSha = "2".repeat(40);

/** The files the comments sit on, each `POSTING_LINES` lines added. */
export const POSTING_PATHS = ["src/retry.ts", "src/widget.ts", "src/legacy.ts", "README.md"];
export const POSTING_LINES = 40;

export type PostingScene = {
  comments: Comment[];
  posting: PostingState;
  resolutions: CommentResolutions;
  status: GitHubStatus;
  check: GitHubCheckState | null;
  activity: GitHubPullRequestActivity | null;
  /** The Post to GitHub sheet is open over the diff. */
  sheetOpen: boolean;
  /** Where the review opens: on the diff, or on its overview, whose pull request block ends with
   * the pending line (drafts pending, comments ready, Post to GitHub…). */
  opensOn: "diff" | "overview";
};

const AS_GH: GitHubStatus = { tokens: [], gh: { kind: "ready", login: "sam" }, exposedBy: [] };
const NO_CONNECTION: GitHubStatus = { tokens: [], gh: { kind: "missing" }, exposedBy: [] };
const SIGN_IN_LOST: GitHubStatus = {
  tokens: [],
  gh: { kind: "signedOut", why: "error" },
  exposedBy: [],
};

function posted(
  id: string,
  n: number,
  state: "pending" | "submitted" = "pending",
): [string, GitHubPostedState["comments"][string]] {
  return [
    id,
    {
      state,
      postable: null,
      url: `https://github.com/acme/widget/pull/42#discussion_r19100000${n}`,
    },
  ];
}

const id = (n: number): string => `d0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

/** Six comments with text for the author, one finding without any, over the four files. */
function postingComments(): Comment[] {
  const rows: [file: string, line: number, body: string, postable: string | null][] = [
    [
      "src/retry.ts",
      6,
      "Every error is retried, a 404 included.",
      "A 404 is retried three times here. Could this retry only network failures, so a missing widget fails fast?",
    ],
    [
      "src/retry.ts",
      12,
      "No pause between tries.",
      "The tries run back to back. A short backoff (say 200 ms, doubling) would give the server a moment before the next one.",
    ],
    [
      "src/widget.ts",
      4,
      "Three is a magic number.",
      "Could the three tries be a named constant, `MAX_TRIES`? It is read in two places.",
    ],
    [
      "src/widget.ts",
      18,
      "The cache key ignores the locale.",
      [
        "The cache key is the widget id alone, so a widget fetched in one locale is served in every other.",
        "",
        "Adding the locale to the key fixes it:",
        "",
        "```ts",
        "const key = `${id}:${locale}`;",
        "```",
        "",
        "The [loader](src/widget.ts:30-34) would need the same change.",
      ].join("\n"),
    ],
    [
      "src/legacy.ts",
      3,
      "The legacy value changed.",
      "Old callers read 1 here. Is 2 safe for them?",
    ],
    ["README.md", 2, "Say what the retry does.", "The README still says a failed fetch is final."],
    ["src/retry.ts", 20, "Fine as is, a note to self.", null],
  ];
  return rows.map(([file, line, body, postable], index) => ({
    id: id(index + 1),
    file,
    side: "additions",
    startLine: line,
    endLine: line,
    body,
    ...(postable === null ? {} : { postable }),
  }));
}

/** A review of a hundred and thirty comments, for the sheet that scrolls and the "Post 100 of
 * 130" its button says. */
function manyComments(): Comment[] {
  return Array.from({ length: 130 }, (_, index) => ({
    id: id(200 + index),
    file: POSTING_PATHS[index % POSTING_PATHS.length] ?? "README.md",
    side: "additions" as const,
    startLine: (index % POSTING_LINES) + 1,
    endLine: (index % POSTING_LINES) + 1,
    body: `Finding ${index + 1}.`,
    postable: `Comment ${index + 1} for the author: this line could say what it does.`,
  }));
}

/** lee's open thread on `src/retry.ts:6`, where the first comment is. */
const LEE_THREAD: GitHubReviewThread = {
  path: "src/retry.ts",
  side: "RIGHT",
  resolved: false,
  outdated: false,
  lines: { start: 5, end: 7 },
  original: null,
  author: "lee",
  bot: false,
  url: "https://github.com/acme/widget/pull/42#discussion_r1800000001",
};

const ACTIVITY: GitHubPullRequestActivity = {
  head: POSTING_HEAD,
  checks: null,
  reviews: [],
  requested: [],
  threads: [LEE_THREAD],
  threadCount: 1,
  closes: [],
};

/** GitHub's diff at the reviewed commit leaves `src/legacy.ts` out. */
function outside(comments: readonly Comment[]): GitHubCheckState {
  return {
    status: "checked",
    check: {
      kind: "compared",
      head: POSTING_HEAD,
      outside: comments.filter((comment) => comment.file === "src/legacy.ts").map((c) => c.id),
    },
    staleBecause: null,
  };
}

function base(comments: Comment[], overrides: Partial<PostingScene> = {}): PostingScene {
  return {
    comments,
    posting: NO_POSTING,
    resolutions: NO_RESOLUTIONS,
    status: AS_GH,
    check: outside(comments),
    activity: ACTIVITY,
    sheetOpen: true,
    opensOn: "diff",
    ...overrides,
  };
}

/** Two pending (the second edited since), one submitted, one held back, the rest ready. */
function mixed(comments: Comment[]): Partial<PostingScene> {
  const [, second, third, fourth, , sixth] = comments;
  let resolutions = NO_RESOLUTIONS;
  if (fourth !== undefined) {
    resolutions = withResolution(resolutions, fourth, "disagree");
  }
  return {
    resolutions,
    posting: {
      ...NO_POSTING,
      posted: {
        comments: Object.fromEntries([
          ...(second === undefined ? [] : [posted(second.id, 2)]),
          ...(third === undefined
            ? []
            : [
                [
                  third.id,
                  {
                    state: "pending" as const,
                    // A digest of other words: the text on screen was edited after it went.
                    postable: "0".repeat(64),
                    url: "https://github.com/acme/widget/pull/42#discussion_r191000003",
                  },
                ] as const,
              ]),
          ...(sixth === undefined ? [] : [posted(sixth.id, 6, "submitted")]),
        ]),
        unverified: null,
      },
    },
  };
}

/** The scene `name` names, or undefined for one this file does not hold. */
export function postingScene(name: string): PostingScene | undefined {
  const comments = postingComments();
  const [first, second, third, fourth, fifth, sixth] = comments;
  // Every comment that can go is on GitHub: pending, and the last one submitted.
  const allPosted: PostingState = {
    ...NO_POSTING,
    posted: {
      comments: Object.fromEntries(
        [first, second, third, fourth, sixth].flatMap((comment, n) =>
          comment === undefined
            ? []
            : [posted(comment.id, n + 1, n === 4 ? "submitted" : "pending")],
        ),
      ),
      unverified: null,
    },
  };
  switch (name) {
    case "post-sheet-ready":
      return base(comments);
    case "post-sheet-mixed":
      return base(comments, mixed(comments));
    case "post-sheet-nothing-ready":
      return base(comments, { posting: allPosted });
    case "post-sheet-posting":
      return base(comments, {
        posting: { ...NO_POSTING, busy: true, askedAs: { kind: "gh", login: "sam" } },
      });
    case "post-sheet-blocked":
      return base(comments, { ...mixed(comments), status: NO_CONNECTION });
    case "post-sheet-sign-in-lost":
    case "comments-pr-sign-in-lost":
      return base(comments, {
        status: SIGN_IN_LOST,
        posting: {
          ...NO_POSTING,
          // One card's Post, refused.
          stopped: {
            failure: { code: "unauthorized" },
            asked: 1,
            posted: 0,
            failed: 1,
            unreached: 0,
          },
          askedAs: { kind: "gh", login: "sam" },
          outcomes:
            first === undefined
              ? {}
              : { [first.id]: { kind: "failed", failure: { code: "unauthorized" } } },
        },
        sheetOpen: name === "post-sheet-sign-in-lost",
      });
    case "post-sheet-long":
      return base(manyComments(), { activity: null, check: null });
    case "post-sheet-failure":
      return base(comments, {
        posting: {
          ...NO_POSTING,
          askedAs: { kind: "gh", login: "sam" },
          outcomes:
            second === undefined
              ? {}
              : { [second.id]: { kind: "failed", failure: { code: "bodyTooLong" } } },
        },
      });
    case "post-sheet-head-moved":
      return base(comments, {
        posting: {
          ...NO_POSTING,
          askedAs: { kind: "gh", login: "sam" },
          headMoved: {
            head: "9".repeat(40),
            ids: [first, second, third, fifth].flatMap((c) => (c === undefined ? [] : [c.id])),
          },
        },
      });
    case "comments-pr-card-connected":
      return base(comments, { sheetOpen: false });
    case "comments-pr-card-unconnected":
      return base(comments, { sheetOpen: false, status: NO_CONNECTION });
    case "comments-pr-foot":
      return base(comments, { ...mixed(comments), sheetOpen: false });
    // The overview's pending line: comments ready and nothing on GitHub yet; drafts pending and
    // comments ready together; and everything on GitHub, where only the drafts are said.
    case "overview-post-ready":
      return base(comments, { sheetOpen: false, opensOn: "overview" });
    case "overview-post-pending-ready":
      return base(comments, { ...mixed(comments), sheetOpen: false, opensOn: "overview" });
    case "overview-post-all-pending":
      return base(comments, { posting: allPosted, sheetOpen: false, opensOn: "overview" });
    default:
      return undefined;
  }
}
