import type { BranchList, CommitSha, LogEntry } from "../../../shared/git";
import type { RecentReview } from "../../../shared/review-ipc";
import type { Comment, ReviewLayer, ReviewOverview, ReviewVerdict } from "../../../shared/review";
import {
  buildHugeAdditionPatch,
  buildManyFilesPatch,
  buildPathsPatch,
  MOVED_BLOCK_PATCH,
  MULTI_STATUS_PATCH,
} from "../../../shared/diff/fixtures";
import { parsePatch, type PatchFile } from "../../../shared/diff/patch";
import {
  markFilesRead,
  NO_COLLAPSED_FILES,
  NO_READ_FILES,
  withCollapsed,
} from "../lib/read-progress";
import { initialFolds } from "../lib/initial-folds";
import { NO_DISCARDS, withDiscard } from "../../../shared/comment-discard";
import { useCliStore } from "../stores/cli";
import { HISTORY_NOT_WRITTEN } from "../../../shared/prompt-history";
import { promptFor } from "../../../shared/pull-request-prompt";
import { refetchKey, usePullRequestStore } from "../stores/pull-request";
import { useSettingsStore } from "../stores/settings";
import { SETTINGS_DEFAULTS } from "../../../shared/settings";
import { pullRequestKey, type PullRequest } from "../../../shared/pull-request";
import type { PullRequestWorktree } from "../../../shared/pull-request-ipc";
import type {
  GitHubComparison,
  GitHubPullRequestInfo,
  GitHubQueue,
  GitHubQueueItem,
} from "../../../shared/github-ipc";
import { useReviewQueueStore, type QueueEntry } from "../stores/review-queue";
import { useAgentCommandStore } from "../stores/agent-command";
import {
  commandTargetKey,
  type AgentCommandStatus,
  type CommandRun,
  type CommandRunState,
} from "../../../shared/agent-command-ipc";
import { useRecentReviewsStore } from "../stores/recent-reviews";
import { useGitHubStore } from "../stores/github";
import {
  compareKey,
  factsKey,
  usePullRequestFactsStore,
  type Loadable,
  type PullRequestFacts,
} from "../stores/pull-request-facts";
import type { GitHubStatus } from "../../../shared/github-posting";
import { NO_POSTING } from "../lib/github-posting";
import { createSessionSlice, useReviewStore, type SessionSlice } from "../stores/review";
import { NO_OPEN_FINDINGS } from "../stores/review/slice-factory";
import { GALLERY_PATCH, galleryComments, galleryOverview } from "./component-gallery";
import { setDescriptionOpen } from "../lib/description-fold";
import { POSTING_HEAD, POSTING_PR, postingScene } from "./preview-posting";
import { usePostSheetStore } from "../stores/post-sheet";
import { useQueueWatchStore } from "../stores/queue-watch";
import { useLocalBranchesStore } from "../stores/local-branches";
import {
  localBranchKey,
  type LocalBranch,
  type LocalRepo,
} from "../../../shared/local-branches-ipc";
import { WATCH_MARKED_STATUS, WATCH_QUEUE_SCENES, WATCH_SETTINGS_SCENES } from "./preview-watch";
import {
  ACTIVITY_HEAD,
  ACTIVITY_REVIEWED_EARLIER,
  ACTIVITY_SCENES,
  ACTIVITY_TITLE,
  movedSceneActivity,
  type ActivityScene,
} from "./preview-activity";

const HOUR_MS = 3600 * 1000;

const SUBJECTS = [
  "Fix worker pool teardown on window close",
  "Add rename detection to patch parser",
  "Extract diff toolbar composite",
  "Tune traffic-light offsets for hiddenInset",
  "Cap git output at 32 MiB",
  "Wire theme flip into the worker pool",
  "Parse NUL-separated log records",
  "Handle unborn HEAD in commit log",
];

/** A dirty repo's log: the uncommitted pseudo-entry over recent commits. */
function fixtureEntries(): LogEntry[] {
  const commits: LogEntry[] = SUBJECTS.map((subject, index) => {
    const sha = index.toString(16).repeat(40).slice(0, 40);
    return {
      kind: "commit",
      commit: {
        sha,
        shortSha: sha.slice(0, 7),
        author: index % 3 === 0 ? "alex" : "mira",
        authoredAt: new Date(Date.now() - (index + 1) * 7 * HOUR_MS).toISOString(),
        subject,
      },
    };
  });
  return [{ kind: "uncommitted" }, ...commits];
}

const FIXTURE_BRANCHES: BranchList = {
  branches: [
    "main",
    "feature/brush-selection",
    "feature/worker-pool",
    "fix/theme-flip",
    "chore/gates",
  ],
  defaultBranch: "main",
  currentBranch: "feature/brush-selection",
};

const FIXTURE_SESSION_ID = "00000000-0000-4000-8000-000000000000";

/** Fixture comments over MULTI_STATUS_PATCH: two placed on covered lines (one an
 * inline `code` ref for the sans/mono split, one a markdown body — a bold lead, a
 * list, a fenced snippet — since an agent-authored comment is prose, not a line of
 * plain text) and one whose range drifted off the diff, pinned outdated to its file
 * header. */
function fixtureComments(): Comment[] {
  return [
    {
      file: "greet.ts",
      side: "additions",
      startLine: 4,
      endLine: 6,
      body: "Extract this into a `formatGreeting` helper — `shout` and `greet` will both want it.",
      severity: "minor",
      tag: "refactor",
      // The agent's text for the change's author, with a reference in it, so the postable
      // block and its Copy can be eyeballed beside a finding written to the reader. The other
      // two comments carry none, and show nothing for it — a comment the agent wrote no
      // postable for is not for posting.
      postable:
        "Could the greeting live in a `formatGreeting` helper? [`shout`](greet.ts:5-7) will want the same string, and one helper keeps the two from drifting.",
      id: "c0000000-0000-4000-8000-000000000001",
    },
    {
      file: "added.txt",
      side: "additions",
      startLine: 1,
      endLine: 1,
      body: [
        "**[BUG]** the header is written before the file is opened, so a failed open leaves a *half-written* file behind.",
        "",
        "- move the write under the open",
        "- drop the partial on the error path",
        "",
        "```ts",
        "const handle = await open(path);",
        "await handle.write(HEADER);",
        "```",
      ].join("\n"),
      severity: "blocking",
      // A free label beside a closed level, and a folded receipt under the body: between
      // this comment and the two around it the scene carries all three severity tones, a
      // reserved tag and an invented one, so the pills can be compared in one screenshot.
      tag: "data loss",
      evidence: [
        "```",
        "$ bun test writer",
        "1 failed: leaves no file behind on a failed open",
        "```",
      ].join("\n"),
      id: "c0000000-0000-4000-8000-000000000002",
    },
    {
      file: "greet.ts",
      side: "additions",
      startLine: 80,
      endLine: 82,
      body: "This block moved since the review was written — check it still holds.",
      tag: "pre-existing",
      id: "c0000000-0000-4000-8000-000000000003",
    },
  ];
}

/** Seven findings over MULTI_STATUS_PATCH for the Summary page's scenes: one blocking, three
 * important, two minor and one the author did not rank, in an order that is not the diff's, so
 * the page's grouping and its diff order inside a group both show. Three reserved tags
 * (`decision`, `pre-existing`, `question`) and an invented one; several carry text for the
 * author and a receipt, so an opened row has every piece the diff's card has. */
function summaryComments(): Comment[] {
  const at = (
    id: number,
    file: string,
    side: "additions" | "deletions",
    startLine: number,
    endLine: number,
  ): Pick<Comment, "id" | "file" | "side" | "startLine" | "endLine"> => ({
    id: `c5000000-0000-4000-8000-00000000000${id}`,
    file,
    side,
    startLine,
    endLine,
  });
  return [
    {
      ...at(1, "notes.txt", "additions", 6, 6),
      body: "The new trailing entry `f` is never read by the loader, which stops at the fifth line. Either the loader or the list is wrong.",
      severity: "important",
      tag: "question",
      postable:
        "Is `f` meant to be read? The loader in `notes.ts` stops at the fifth line, so it looks like it never will be.",
    },
    {
      ...at(2, "added.txt", "additions", 1, 1),
      body: [
        "**[BUG]** the header is written before the file is opened, so a failed open leaves a *half-written* file behind.",
        "",
        "- move the write under the open",
        "- drop the partial on the error path",
      ].join("\n"),
      severity: "blocking",
      tag: "data loss",
      evidence: [
        "```",
        "$ bun test writer",
        "1 failed: leaves no file behind on a failed open",
        "```",
      ].join("\n"),
      postable:
        "Opening the file before writing the header would keep a failed open from leaving a half-written file behind.",
    },
    {
      ...at(3, "greet.ts", "additions", 5, 6),
      body: '`shout` upper-cases the whole greeting, name included, so `shout("McAllister")` loses its capitals. That may be the point; the tests do not say.',
      severity: "important",
      tag: "decision",
      postable:
        'Should `shout` keep the name\'s own capitals? Today `shout("McAllister")` gives `HI MCALLISTER`.',
    },
    {
      ...at(4, "greet.ts", "additions", 2, 2),
      body: "The greeting changed from `hello` to `hi` with no note in the changelog; callers that match on the string will break.",
      severity: "important",
      evidence: [
        "```",
        "$ rg '\"hello ' --type ts",
        'src/cli/banner.ts:12:  if (line.startsWith("hello ")) {',
        "```",
      ].join("\n"),
    },
    {
      ...at(5, "greet.ts", "additions", 4, 6),
      body: "Extract this into a `formatGreeting` helper — `shout` and `greet` will both want it.",
      severity: "minor",
      tag: "refactor",
      postable:
        "Could the greeting live in a `formatGreeting` helper? [`shout`](greet.ts:5-7) will want the same string.",
    },
    {
      ...at(6, "notes.txt", "deletions", 2, 2),
      body: "The lower-case `b` was the only entry that matched the old style; the list now mixes cases.",
      severity: "minor",
      tag: "pre-existing",
    },
    {
      ...at(7, "doomed.txt", "deletions", 1, 2),
      body: "Nothing else referred to this file, so deleting it is safe; noting it because the commit message does not mention it.",
    },
  ];
}

/** Three more findings beside `summaryComments`, for the Summary's open-row scenes: one whose
 * anchor drifted past the end of its file (the Outdated line, no slice), and two on unchanged
 * context lines, so ten findings can be opened at once. */
function moreSummaryComments(): Comment[] {
  return [
    {
      id: "c5000000-0000-4000-8000-000000000008",
      file: "greet.ts",
      side: "additions",
      startLine: 30,
      endLine: 31,
      body: "The fallback greeting this pointed at has moved since the review was written.",
      severity: "minor",
    },
    {
      id: "c5000000-0000-4000-8000-000000000009",
      file: "notes.txt",
      side: "additions",
      startLine: 3,
      endLine: 4,
      body: "**`c` and `d` are untouched**\n\nNoted only because the loader's fifth-line cut-off counts them.",
      severity: "minor",
      tag: "question",
    },
    {
      id: "c5000000-0000-4000-8000-000000000010",
      file: "greet.ts",
      side: "additions",
      startLine: 1,
      endLine: 1,
      body: "`greet` keeps its signature, so no caller has to change.",
    },
  ];
}

/** The Summary of a review of a pull request with its findings in each posting state — one
 * pending on GitHub, one whose post failed, one submitted, the rest ready — shared by the
 * Summary's scene and the diff's, so the open row and the card can be compared for one finding
 * with the same data under them. `connected` is gh signed in, so Post is offered; without it the
 * author's text leaves by hand. */
function seedSummaryPosting(surface: "summary" | "diff", connected: boolean): void {
  useGitHubStore.setState({
    status: connected ? { kind: "connected", login: "you" } : { kind: "notInstalled" },
  });
  const files = parsePatch(MULTI_STATUS_PATCH, `preview:summary-posting-${surface}`);
  const comments = summaryComments();
  const [question, blocking, decision, unshared] = comments;
  seedSession({
    diff: { phase: "loaded", loadId: 1, files },
    selectedFilePath: "added.txt",
    comments,
    layers: fixtureLayers(),
    overview: { ...fixtureOverview(), verdict: "blocked" },
    surface: surface === "summary" ? "summary" : "diff",
    reviewDiff: { kind: "refs", base: "main", head: "ws-queue" },
    reviewOrigin: {
      repo: { path: "/preview/fixture", name: "fixture" },
      base: "main",
      head: "ws-queue",
      patch: null,
      reviewedHead: null,
      pr: PREVIEW_PR,
    },
    reviewPath: "/preview/fixture.reviewer.json",
    openFindings: new Set(
      [blocking, decision, unshared, question].flatMap((comment) =>
        comment === undefined ? [] : [comment.id],
      ),
    ),
    posting: {
      ...NO_POSTING,
      posted: {
        comments: {
          ...(question === undefined
            ? {}
            : {
                [question.id]: {
                  state: "pending" as const,
                  postable: null,
                  url: "https://github.com/acme/widget/pull/482#discussion_r1910000001",
                },
              }),
          ...(decision === undefined
            ? {}
            : {
                [decision.id]: {
                  state: "submitted" as const,
                  postable: null,
                  url: "https://github.com/acme/widget/pull/482#discussion_r1910000003",
                },
              }),
        },
        unverified: null,
      },
      outcomes:
        blocking === undefined
          ? {}
          : { [blocking.id]: { kind: "failed", failure: { code: "network" } } },
    },
  });
  seedFacts(PREVIEW_PR, { phase: "loaded", value: previewInfo(), fetchedAt: Date.now() });
}

/** The paths a review-sized comment load spreads over: deep and shallow, two files
 * sharing a name, one long enough that its directory has to give way in the rail. */
const MANY_COMMENT_PATHS = [
  "src/renderer/src/components/CommentsPanel.tsx",
  "src/renderer/src/components/CommentThread.tsx",
  "src/renderer/src/lib/diff/comment-navigation.ts",
  "src/shared/review.ts",
  "README.md",
];

/** A review's worth of comments over `MANY_COMMENT_PATHS`: several per file, bodies
 * from a few words to a full paragraph, inline `code` runs, two anchors that drifted
 * off the diff (outdated) and two on a file the diff never carried (stranded). What
 * the sidebar list has to stay scannable under. */
function manyFixtureComments(): Comment[] {
  const bodies: [file: string, startLine: number, endLine: number, body: string][] = [
    [
      "src/renderer/src/components/CommentsPanel.tsx",
      4,
      9,
      // Markdown as an agent writes it: a bold tag, then the finding. What the rail row
      // has to strip back to words, since `**[BUG]**` spends a narrow row's opening
      // characters on punctuation.
      "**[BUG]** the preview renders the body verbatim, so a `**[BUG]**` lead reads as punctuation in the rail.\n\n- strip the markup for the row\n- keep the mono runs",
    ],
    ["src/renderer/src/components/CommentsPanel.tsx", 14, 14, "Name this."],
    [
      "src/renderer/src/components/CommentsPanel.tsx",
      22,
      26,
      "The grouping walks the ordered list twice — once here and once in `orderedComments`. One pass would do.",
    ],
    [
      "src/renderer/src/components/CommentsPanel.tsx",
      900,
      902,
      "This anchor drifted off the diff — it should pin to the file header.",
    ],
    [
      "src/renderer/src/components/CommentThread.tsx",
      7,
      7,
      "Why does the card own its own focus ring instead of taking the shell's?",
    ],
    [
      "src/renderer/src/components/CommentThread.tsx",
      31,
      35,
      "Discarding mid-edit drops the draft with no confirmation. The editor is the one place in the app where a click can destroy typed text.",
    ],
    [
      "src/renderer/src/lib/diff/comment-navigation.ts",
      12,
      18,
      "`orderedComments` re-resolves every anchor on each call and the panel calls it per render — memoised at the call site today, which is the wrong place for it to be true.",
    ],
    ["src/renderer/src/lib/diff/comment-navigation.ts", 44, 44, "Stable sort assumed here."],
    [
      "src/renderer/src/lib/diff/comment-navigation.ts",
      777,
      780,
      "Left over from the pre-frozen-review placement rule.",
    ],
    [
      "src/shared/review.ts",
      3,
      6,
      "The schema says `body` is a human sentence but nothing enforces a length — an agent emitting a whole essay here renders a card taller than the diff it annotates.",
    ],
    ["src/shared/review.ts", 20, 22, "`side` should default to `additions`."],
    ["README.md", 2, 2, "Say what `rvw open` does before the install instructions."],
    [
      "src/main/review/save.ts",
      40,
      44,
      "The write-back debounce outlives the session it belongs to.",
    ],
    ["src/main/review/save.ts", 61, 61, "Swallowed error."],
  ];
  return bodies.map(([file, startLine, endLine, body], index) => ({
    file,
    side: "additions",
    startLine,
    endLine,
    body,
    id: `c0000000-0000-4000-8000-${String(index + 100).padStart(12, "0")}`,
  }));
}

/** Ordered layers over MULTI_STATUS_PATCH: authored reading order, an overlapping
 * file (greet.ts appears in two layers), and a last layer whose range references a
 * file the diff no longer carries — the outdated fail-soft state. */
function fixtureLayers(): ReviewLayer[] {
  return [
    {
      id: "layer-greeting",
      label: "Add greeting API",
      summary: "New shout() built on greet()",
      description:
        "This layer introduces the public greeting surface. `greet.ts` gains a [`shout()` helper](greet.ts:5-7) that composes over the existing `greet()`, so the two share one formatting path rather than drifting apart.\n\nThe fixture file [added.txt](added.txt) ships alongside as the smoke test — open it to confirm the new entry point reads cleanly. Callers still reach the API through `greet.ts`; nothing downstream changes shape.",
      ranges: [
        { file: "greet.ts", side: "additions", startLine: 4, endLine: 6 },
        { file: "added.txt", side: "additions", startLine: 1, endLine: 2 },
      ],
    },
    {
      id: "layer-housekeeping",
      label: "Housekeeping",
      summary: "The bookkeeping around the new entry point",
      description:
        "Three small slices that share nothing but their smallness: a copy pass, a rename, and a deletion. They are grouped so the reading order can put them together and move on — read the group if you want the whole sweep, or a section if you own that file.",
      ranges: [],
    },
    {
      id: "layer-notes",
      label: "Refresh the notes",
      summary: "Capitalise and extend the list",
      parent: "layer-housekeeping",
      description:
        "Small copy pass over [notes.txt](notes.txt): the second item is capitalised and a new trailing entry is appended. No code path depends on this file — it is reading material only.",
      ranges: [{ file: "notes.txt", side: "additions", startLine: 6, endLine: 6 }],
    },
    {
      id: "layer-rename",
      label: "Reword the greeting",
      summary: "hello → hi (greet.ts, shared with the API layer)",
      parent: "layer-housekeeping",
      ranges: [{ file: "greet.ts", side: "additions", startLine: 2, endLine: 2 }],
    },
    {
      id: "layer-cleanup",
      label: "Delete dead file",
      summary: "Remove doomed.txt",
      parent: "layer-housekeeping",
      ranges: [{ file: "doomed.txt", side: "deletions", startLine: 1, endLine: 2 }],
    },
    {
      id: "layer-legacy",
      label: "Retire legacy config",
      summary: "Range drifted — file no longer in the diff",
      description:
        "This layer targeted [config/legacy.ts](config/legacy.ts), which has since dropped out of the diff — so its file link is inert and soloing it lands on the dead-end. The prose still explains the intent even when the code is gone.",
      ranges: [{ file: "config/legacy.ts", side: "additions", startLine: 10, endLine: 12 }],
    },
  ];
}

/** The overview over the same fixture: a title, prose that exercises the whole grammar —
 * both reference forms (a resolving `[label](path)` link and an inline `code` span that
 * names a file), emphasis, a heading, a list, a quote, and a fence — and nothing about
 * the layers: the doc's layer sections are derived from them. */
function fixtureOverview(): ReviewOverview {
  return {
    title: "Add a shout() greeting and refresh the notes",
    body: [
      "The greeting API grows a second entry point. `greet.ts` keeps its existing `greet()` and gains [shout()](greet.ts:5-7) on top of it, so both share **one formatting path** instead of drifting apart as callers pick sides — the template [it used to build inline](greet.ts:2@deletions) is gone.",
      "Everything else in the range is bookkeeping: [notes.txt](notes.txt) gets a copy pass, `added.txt` lands as the smoke test for the new entry point, and a dead file goes away. Read the greeting layer first — the rest only makes sense once the shape of the API is in your head.",
      "## Reading order",
      "- `greet.ts` first — the API is the argument of the change\n- [notes.txt](notes.txt) after, *only* if you own the docs\n- the deletion last; it explains itself",
      "> The fixture prose deliberately walks every block the grammar renders, so the doc is its own preview.",
      "```ts\nexport function shout(name: string): string {\n  return `${greet(name).toUpperCase()}!`;\n}\n```",
    ].join("\n\n"),
    // The author's one judgement, so the doc's title line and every recents row drawn from
    // this fixture carry the chip the two surfaces have to agree about.
    verdict: "caution",
  };
}

/** The two one-line keys a review written today carries beside its verdict (`ReviewOverview`'s
 * `about` and `because`), for the fixture's caution verdict. Not on `fixtureOverview`, which the
 * Guide, the recents and the guided scenes share and none of them draws: they are the Summary's. */
const SUMMARY_KEYS = {
  about:
    "Adds `shout()` beside `greet()` on one formatting path, so the two cannot drift, and refreshes the notes.",
  because:
    "One finding blocks it: the header is written before the file is opened, so the first `shout()` on a fresh install drops it.",
} satisfies Pick<ReviewOverview, "about" | "because">;

/** Both keys at their longest, 220 characters, each holding a code span, for the page's wrap. */
const LONGEST_SUMMARY_KEYS = {
  about:
    "Replaces the three-try loop in `uploadPart()` with a jittered exponential backoff, keeps the attempt count on the queue row so a restart resumes where it stopped, and moves the timeouts into the worker's own config file.",
  because:
    "The last retry is lost when the worker restarts mid-backoff: `attempts` is read from memory before the row is saved, so a crash between the two writes drops an upload that the queue later reports as sent on the next run.",
} satisfies Pick<ReviewOverview, "about" | "because">;

/** The verdict and the keys each `summary*` scene's overview carries (the scene's comment). */
function summaryHead(state: string): Pick<ReviewOverview, "verdict" | "about" | "because"> {
  switch (state) {
    case "summary-bare":
      return {};
    case "summary-legacy":
      return { verdict: "caution" };
    case "summary-long-keys":
      return { verdict: "caution", ...LONGEST_SUMMARY_KEYS };
    case "summary-clean":
      return {
        verdict: "ready",
        about: SUMMARY_KEYS.about,
        because: "Nothing in the change needs fixing, and `added.txt` covers the new entry point.",
      };
    default:
      return { verdict: "caution", ...SUMMARY_KEYS };
  }
}

/** Marks the named files read, exactly as the app does: signed against their own content
 * and folded away in the code view, so a preview can't show a state the real gestures
 * cannot produce. */
function readFixture(
  files: PatchFile[],
  paths: string[],
): Pick<SessionSlice, "readFiles" | "collapsedFiles"> {
  const wanted = new Set(paths);
  const marked = files.filter((file) => wanted.has(file.path));
  return {
    readFiles: markFilesRead(NO_READ_FILES, marked, true),
    collapsedFiles: withCollapsed(NO_COLLAPSED_FILES, paths, true),
  };
}

/** One inactive tab to seed beside the active one. A `title` makes it a *review* session,
 * which is what the strip is mostly full of in practice and what the naming rule is really
 * about; without one it is a plain repository session, named after its folder. */
type SiblingSpec = { name: string; title?: string; head?: string; pr?: PullRequest };

/** A derived sibling slice for the tab-strip states; id must be a unique uuid. */
function siblingSlice(ordinal: number, spec: SiblingSpec): SessionSlice {
  const digit = (ordinal % 10).toString();
  const { name, title } = spec;
  const repo = { path: `/preview/${name}`, name };
  const head = spec.head ?? `feature/${name}`;
  const review = title === undefined ? null : { ...repo, base: "main", head };
  // Everything else is the factory's default, which is what an unactivated tab holds: nothing
  // walked, nothing loaded, `needsDerive` still set.
  return createSessionSlice(
    { id: `${digit.repeat(8)}-${digit.repeat(4)}-4000-8000-${digit.repeat(12)}`, repo },
    {
      reviewDiff: review === null ? null : { kind: "refs", base: review.base, head: review.head },
      reviewOrigin:
        review === null
          ? null
          : {
              repo,
              base: review.base,
              head: review.head,
              patch: null,
              reviewedHead: null,
              pr: spec.pr ?? null,
            },
      overview: title === undefined ? null : { title, body: "" },
    },
  );
}

/** Adds inactive sibling tabs around whatever state already seeded the active
 * session — key insertion order is tab order, so `before`/`after` place them. */
function seedSiblingTabs(before: SiblingSpec[], after: SiblingSpec[]): void {
  const state = useReviewStore.getState();
  const sessions: Record<string, SessionSlice> = {};
  for (const [index, spec] of before.entries()) {
    const sibling = siblingSlice(index + 1, spec);
    sessions[sibling.id] = sibling;
  }
  Object.assign(sessions, state.sessions);
  for (const [index, spec] of after.entries()) {
    const sibling = siblingSlice(before.length + index + 1, spec);
    sessions[sibling.id] = sibling;
  }
  // The strip is explicit state (see `tabs`), so a seeded store has to seed it too — one stop
  // per session, in this order, plus whatever start tabs the state opened afterwards.
  useReviewStore.setState({
    sessions,
    tabs: Object.keys(sessions).map((id) => ({ kind: "session", id })),
  });
}

/** The reviews directory as the start screen sees it: a spread of ages so every date band is
 * inhabited, an untitled review (named by its range), one that could not be read, one
 * self-contained artifact, and — since most rows carry none — a few at each stage of being
 * read, so the resume marks can be seen against the untouched rows they have to stand out
 * from. Seeded rather than fetched — the gates run in a plain browser, where there is no
 * bridge to answer `reviews:recent`. */
function fixtureRecents(): RecentReview[] {
  const rows: [
    hoursAgo: number,
    repo: string,
    title: string | null,
    comments: number,
    progress: RecentReview["progress"],
    verdict: ReviewVerdict | null,
  ][] = [
    [
      1,
      "reviewer",
      "Name tabs after the review, not the repository",
      4,
      { read: 3, total: 11 },
      "caution",
    ],
    [5, "reviewer", "Drop the env-var fallback from settings", 2, null, "ready"],
    [9, "api-server", "Split the ingest worker in two", 7, { read: 14, total: 16 }, "blocked"],
    [26, "api-server", null, 1, null, null],
    [50, "dotfiles", "Move the shell config under XDG", 0, { read: 4, total: 4 }, "ready"],
    [96, "reviewer", "Anchor comments against the real diff", 11, null, null],
    [200, "web-app", "Rewrite the onboarding flow", 3, { read: 1, total: 23 }, "caution"],
    [400, "notes", "Retire the legacy exporter", 5, null, null],
    [1400, "playground", "First pass at the parser", 2, null, null],
  ];
  const reviews: RecentReview[] = rows.map(
    ([hoursAgo, repo, title, comments, progress, verdict], index) => ({
      path: `/Users/demo/.rvw/reviews/${repo}-main-feature-${index}.reviewer.json`,
      modified: new Date(Date.now() - hoursAgo * HOUR_MS).toISOString(),
      summary: {
        repoPath: `/Users/demo/work/${repo}`,
        repoName: repo,
        base: "main",
        head: index % 3 === 0 ? `feature/branch-${index}` : "a".repeat(40),
        title,
        comments,
        blocking: 0,
        layers: (index % 4) + 1,
        portable: index === 2,
        // Most rows carry one and some do not, which is the mix the list has to read well
        // in: a chip column that is only sometimes filled is the thing to look at.
        verdict,
        pr: null,
        pending: 0,
        reviewedHead: null,
      },
      progress,
    }),
  );
  // A file named like an artifact that is not one: listed, and honest about it.
  reviews.splice(3, 0, {
    path: "/Users/demo/.rvw/reviews/half-written-emit.reviewer.json",
    modified: new Date(Date.now() - 20 * HOUR_MS).toISOString(),
    summary: null,
    progress: null,
  });
  return reviews;
}

/** The pull requests the PR scenes are of: an everyday one, and one whose owner and repository
 * are as long as GitHub lets a reader meet in practice, which is what every surface naming a
 * pull request has to survive. */
const PREVIEW_PR: PullRequest = { host: "github.com", owner: "acme", repo: "widget", number: 482 };
const LONG_PREVIEW_PR: PullRequest = {
  host: "github.com",
  owner: "northwind-platform-engineering",
  repo: "ingest-pipeline-orchestration-service",
  number: 13077,
};

/** The recents list with reviews of pull requests among it: the first row names one with drafts
 * still pending on GitHub, the third the long one with a single draft, and a fifth one with none
 * pending, so the badge is seen on and off rows that otherwise read alike. */
function fixturePullRequestRecents(): RecentReview[] {
  const prs: Record<number, { pr: PullRequest; pending: number }> = {
    0: { pr: PREVIEW_PR, pending: 3 },
    2: { pr: LONG_PREVIEW_PR, pending: 1 },
    5: { pr: { ...PREVIEW_PR, number: 471 }, pending: 0 },
  };
  return fixtureRecents().map((review, index) => {
    const extra = prs[index];
    return extra === undefined || review.summary === null
      ? review
      : { ...review, summary: { ...review.summary, ...extra } };
  });
}

/** Puts the recents store where a real one lands after a read, so the start screen's list is
 * populated in the browser. `extra` pads the list with older reviews, so it scrolls and its
 * oldest date bands are drawn. */
function seedRecents(reviews: RecentReview[], extra = 0): void {
  const padded = [
    ...reviews,
    ...Array.from({ length: extra }, (_, index) => ({
      path: `/Users/demo/.rvw/reviews/older-${index}.reviewer.json`,
      modified: new Date(Date.now() - (2000 + index * 24) * HOUR_MS).toISOString(),
      summary: {
        repoPath: "/Users/demo/work/reviewer",
        repoName: "reviewer",
        base: "main",
        head: `feature/old-${index}`,
        title: `An older review (${index})`,
        comments: index % 5,
        blocking: 0,
        layers: 1,
        portable: false,
        verdict: null,
        pr: null,
        pending: 0,
        reviewedHead: null,
      },
      progress: null,
    })),
  ];
  useRecentReviewsStore.setState({
    phase: "loaded",
    dir: "/Users/demo/.rvw/reviews",
    reviews: padded,
    truncated: 0,
    unreadable: false,
    query: "",
    activeIndex: padded.length > 0 ? 0 : -1,
  });
}

/** Boots the store as if one hydrated, derived session were active. */
function seedSession(overrides: Partial<SessionSlice>): void {
  const slice = createSessionSlice(
    { id: FIXTURE_SESSION_ID, repo: { path: "/preview/fixture", name: "fixture" } },
    {
      log: { phase: "loaded", entries: fixtureEntries() },
      branches: { phase: "loaded", list: FIXTURE_BRANCHES },
      brush: { anchor: 0, focus: 0 },
      // A fresh session lists the branch it is standing on and compares to nothing, so `base`
      // stays at the factory's null; the states that show a comparison set it themselves.
      head: FIXTURE_BRANCHES.currentBranch,
      selection: { kind: "uncommitted" },
      diff: { phase: "empty" },
      commitSelection: { kind: "uncommitted" },
      // Already derived, with a ticket past the initial one — the state this boots into is
      // one an activation has already been through.
      needsDerive: false,
      requestTicket: 1,
      ...overrides,
    },
  );
  useReviewStore.setState({
    boot: "ready",
    sessions: { [slice.id]: slice },
    tabs: [{ kind: "session", id: slice.id }],
    activeSessionId: slice.id,
  });
}

/** The overview of a review of a pull request, on the session the scene seeds: the identity
 * block above the agent's title, prose that uses GitHub's shorthand so the autolinks show, and —
 * when `pending` is above zero — drafts still pending on GitHub from an earlier post. */
function seedPullRequestOverview(
  pr: PullRequest,
  pending: number,
  title?: string,
  reviewedHead: CommitSha | null = null,
): void {
  const files = parsePatch(MULTI_STATUS_PATCH, `preview:overview-pr-${pending}`);
  const comments = fixtureComments();
  const base = fixtureOverview();
  const overview: ReviewOverview = {
    ...base,
    title: title ?? base.title,
    body: [
      `Follows up #${pr.number - 11} and the design note in acme/handbook#12; the retry loop it replaces was added in 3f2a9c1d and reviewed by @mira. A plain \`#7\` inside code stays code, and [a plain-http page](http://example.com/legacy) is not offered as a link.`,
      base.body,
    ].join("\n\n"),
  };
  seedSession({
    diff: { phase: "loaded", loadId: 1, files },
    selectedFilePath: files[0]?.path ?? null,
    comments,
    layers: fixtureLayers(),
    overview,
    surface: "summary",
    reviewDiff: { kind: "refs", base: "origin/main", head: "f".repeat(40) },
    reviewOrigin: {
      repo: { path: `/preview/${pr.repo}-${pr.number}`, name: `${pr.repo}-${pr.number}` },
      base: "origin/main",
      head: "f".repeat(40),
      patch: null,
      reviewedHead,
      pr,
    },
    reviewPath: "/preview/fixture.reviewer.json",
    posting: {
      ...NO_POSTING,
      posted: {
        comments: Object.fromEntries(
          comments
            .slice(0, pending)
            .map((comment) => [
              comment.id,
              { state: "pending" as const, postable: null, url: null },
            ]),
        ),
        unverified: null,
      },
    },
  });
}

/** GitHub's answer about a pull request (`github:pull-request`): open, by mira, from `ws-queue`
 * into `main`, unless a scene says otherwise. */
function previewInfo(overrides: Partial<GitHubPullRequestInfo> = {}): GitHubPullRequestInfo {
  return {
    title: ACTIVITY_TITLE,
    state: "open",
    draft: false,
    base: "main",
    baseIsDefault: true,
    head: ACTIVITY_HEAD,
    author: "mira",
    authorAvatar: "https://avatars.githubusercontent.com/u/583231?s=64",
    headRef: "ws-queue",
    headOwner: null,
    closedAt: null,
    mergedAt: null,
    additions: 214,
    deletions: 87,
    changedFiles: 9,
    body: "",
    ...overrides,
  };
}

/** Review Pull Request…'s dialog over the start screen, in one of its states: the pull request
 * found and prepared (the prompt, a worktree list with a clean row and one kept for its
 * changes), no checkout known (Locate and the clone), or a refusal under the fetch. GitHub's
 * answer rides along: the prepared scene has the title, state and base from GitHub; the failure
 * scene has GitHub's refusal (a private repository) under the local guess. */
function seedPullRequestDialog(
  kind: "found" | "prepared" | "not-found" | "failure" | "busy",
): void {
  useReviewStore.setState({ boot: "ready", sessions: {}, tabs: [], activeSessionId: null });
  useCliStore.setState({
    cli: { supported: true, installed: true, path: "/usr/local/bin/rvw", shadowedBy: null },
  });
  seedRecents(fixtureRecents(), 14);
  const pr = { host: "github.com", owner: "acme", repo: "widget", number: 482 } as const;
  const root = "/Users/you/Library/Application Support/Reviewer/worktrees";
  const rows: PullRequestWorktree[] = [
    {
      path: `${root}/acme/widget-482`,
      pullRequest: pr,
      checkout: "/Users/you/code/widget",
      head: "4f1c2a9b7d3e5f60718293a4b5c6d7e8f9012345",
      changes: "none",
      branch: null,
      locked: null,
    },
    {
      path: `${root}/acme/widget-471`,
      pullRequest: { ...pr, number: 471 },
      checkout: "/Users/you/code/widget",
      head: "9a8b7c6d5e4f30211203948576afbecd01234567",
      changes: "commits",
      branch: null,
      locked: null,
    },
    {
      path: `${root}/acme/widget-455`,
      pullRequest: { ...pr, number: 455 },
      checkout: "/Users/you/code/widget",
      head: "1a2b3c4d5e6f708192a3b4c5d6e7f80912345678",
      changes: "uncommitted",
      branch: null,
      locked: null,
    },
  ];
  const checkout = {
    repo: { path: "/Users/you/code/widget", name: "widget" },
    remote: "upstream",
  };
  const result = {
    worktree: `${root}/acme/widget-482`,
    head: "4f1c2a9b7d3e5f60718293a4b5c6d7e8f9012345",
    // GitHub named the base in the prepared scene, so the prompt compares against it.
    base: kind === "prepared" ? "upstream/release/2.4" : "upstream/main",
    change: "created",
  } as const;
  usePullRequestStore.setState({
    open: true,
    input: "https://github.com/acme/widget/pull/482",
    target: pr,
    checkout:
      kind === "not-found"
        ? { kind: "notFound" }
        : { kind: "found", checkout, suggested: { name: "main", from: "remoteHead" } },
    base: kind === "prepared" ? "release/2.4" : "main",
    info:
      kind === "failure"
        ? { phase: "failed", failure: { code: "notFound" } }
        : {
            phase: "loaded",
            info: previewInfo({
              title: "Retry flaky uploads with exponential backoff",
              draft: kind === "busy",
              base: kind === "prepared" ? "release/2.4" : "main",
              head: "4f1c2a9b7d3e5f60718293a4b5c6d7e8f9012345",
            }),
          },
    busy: kind === "busy" ? "preparing" : null,
    // The busy scene also asks to confirm a removal, so both in-place states are in one shot.
    confirmingRemoval: kind === "busy" ? `${root}/acme/widget-482` : null,
    failure: kind === "failure" ? { code: "git", failure: { code: "authFailed" } } : null,
    prepared:
      kind === "prepared"
        ? {
            result,
            prompt: promptFor(
              SETTINGS_DEFAULTS.pullRequestPrompt,
              pr,
              result,
              "/Users/you/Library/Application Support/Reviewer/history/acme/widget-482.md",
            ),
            historyNotice: null,
          }
        : null,
    worktrees: { phase: "loaded", rows: kind === "not-found" ? [] : rows },
  });
}

const NOT_ASKED = { phase: "idle" } as const;

/** Puts GitHub's answer about `pr` where the facts store keeps it, as if it had been asked. With
 * no bridge in the browser the store's own `load` stands down, so the seeded entry is what shows.
 * `activity` is the checks, reviewers and threads, not asked unless a scene says. */
function seedFacts(
  pr: PullRequest,
  info: Loadable<GitHubPullRequestInfo>,
  activity: PullRequestFacts["activity"] = NOT_ASKED,
): void {
  usePullRequestFactsStore.setState({ facts: { [factsKey(pr)]: { pr, info, activity } } });
}

/** `github:status` as each Settings ▸ GitHub scene has it. `settings-github-loading` is main still finding gh. */
const SETTINGS_GITHUB_SCENES: Readonly<Record<string, GitHubStatus | null>> = {
  "settings-github-ready": { kind: "connected", login: "sam" },
  "settings-github-signed-out": { kind: "signedOut" },
  "settings-github-too-old": { kind: "tooOld" },
  "settings-github-missing": { kind: "notInstalled" },
  "settings-github-exposed": { kind: "exposed", by: ["remote-debugging-port"] },
  "settings-github-loading": null,
};

/** The overview of a review of a pull request with GitHub's answer about it in each of the
 * pull request block's states: loaded (open, draft, merged, from a fork, a very long title), hidden
 * from a stranger, and not asked just now. */
function seedPullRequestFactsOverview(scene: string): void {
  const ago = (hours: number): string => new Date(Date.now() - hours * HOUR_MS).toISOString();
  const loaded = (info: GitHubPullRequestInfo): Loadable<GitHubPullRequestInfo> => ({
    phase: "loaded",
    value: info,
    fetchedAt: Date.now(),
  });
  useGitHubStore.setState({ status: { kind: "notInstalled" } });
  switch (scene) {
    case "overview-pr-facts-long": {
      seedPullRequestOverview(
        LONG_PREVIEW_PR,
        0,
        "Stop the ingest worker from re-queueing a batch the upstream already acknowledged",
      );
      seedFacts(
        LONG_PREVIEW_PR,
        loaded(
          previewInfo({
            title:
              "ingest: stop re-queueing acknowledged batches when the upstream acknowledgement races the worker's visibility timeout on a cold partition",
            author: "priya-raman-platform",
            headRef: "fix/ingest-requeue-acknowledged-batches-on-visibility-timeout",
            base: "release/2026.12",
          }),
        ),
      );
      return;
    }
    case "overview-pr-facts-hidden":
      seedPullRequestOverview(PREVIEW_PR, 0);
      seedFacts(PREVIEW_PR, { phase: "failed", failure: { code: "notFound" } });
      return;
    case "overview-pr-facts-unchecked":
      seedPullRequestOverview(PREVIEW_PR, 0);
      seedFacts(PREVIEW_PR, {
        phase: "failed",
        failure: { code: "rateLimited", resetAt: Date.now() + 23 * 60 * 1000 },
      });
      return;
    default: {
      seedPullRequestOverview(PREVIEW_PR, scene === "overview-pr-facts-merged" ? 0 : 1);
      const infos: Readonly<Record<string, GitHubPullRequestInfo>> = {
        "overview-pr-facts-open": previewInfo(),
        "overview-pr-facts-draft": previewInfo({ draft: true }),
        "overview-pr-facts-merged": previewInfo({
          state: "merged",
          mergedAt: ago(72),
          closedAt: ago(72),
        }),
        "overview-pr-facts-fork": previewInfo({ author: "sam", headOwner: "sam" }),
      };
      seedFacts(PREVIEW_PR, loaded(infos[scene] ?? previewInfo()));
    }
  }
}

/** The worktree Review Pull Request… made for the preview pull request, as `pr:worktrees` lists
 * it, standing on `head`. The session's repository is the fixture's, so the row names that path. */
function previewWorktree(head: CommitSha): PullRequestWorktree {
  return {
    path: "/preview/fixture",
    pullRequest: PREVIEW_PR,
    checkout: "/Users/demo/code/widget",
    head,
    changes: "none",
    branch: null,
    locked: null,
  };
}

/** The overview of a review whose pull request moved past the commit it read, in each of the
 * moved callout's states (`lib/pull-request-moved.ts`): commits pushed on top with the worktree
 * ready to fetch into, the same read by a session that is not the worktree, a force-push read by
 * one that is not either, a compare GitHub
 * would not answer, the fetch running, the fetch refused, the worktree fetched, and a merged pull
 * request. The strip under it is a quiet answer (`movedSceneActivity`), so the callout is read
 * beside the checks item as the reader sees them together. */
function seedPullRequestMovedOverview(scene: string): void {
  const info = previewInfo(scene === "overview-pr-moved-merged" ? { state: "merged" } : {});
  const compared = (value: GitHubComparison): Loadable<GitHubComparison> => ({
    phase: "loaded",
    value,
    fetchedAt: Date.now(),
  });
  const compares: Readonly<Record<string, Loadable<GitHubComparison>>> = {
    "overview-pr-moved-force-pushed": compared({ status: "diverged", aheadBy: 4, behindBy: 2 }),
    "overview-pr-moved-unreadable": { phase: "failed", failure: { code: "notFound" } },
  };
  const fetched = scene === "overview-pr-moved-fetched";
  const worktree: PullRequestWorktree | null =
    scene === "overview-pr-moved-force-pushed" || scene === "overview-pr-moved-no-worktree"
      ? null
      : previewWorktree(fetched ? info.head : ACTIVITY_REVIEWED_EARLIER);
  useGitHubStore.setState({
    status: { kind: "connected", login: "sam" },
  });
  seedPullRequestOverview(PREVIEW_PR, 0, undefined, ACTIVITY_REVIEWED_EARLIER);
  usePullRequestFactsStore.setState({
    facts: {
      [factsKey(PREVIEW_PR)]: {
        pr: PREVIEW_PR,
        info: { phase: "loaded", value: info, fetchedAt: Date.now() },
        activity: { phase: "loaded", value: movedSceneActivity(), fetchedAt: Date.now() },
      },
    },
    compares: {
      [compareKey(PREVIEW_PR, ACTIVITY_REVIEWED_EARLIER, info.head)]:
        compares[scene] ?? compared({ status: "ahead", aheadBy: 3, behindBy: 0 }),
    },
  });
  const about = refetchKey(PREVIEW_PR);
  usePullRequestStore.setState({
    worktrees: { phase: "loaded", rows: worktree === null ? [] : [worktree] },
    refetch:
      scene === "overview-pr-moved-fetching"
        ? { phase: "fetching", about }
        : scene === "overview-pr-moved-refused"
          ? {
              phase: "failed",
              about,
              failure: {
                code: "flow",
                failure: { code: "worktreeDirty", path: "/preview/fixture", reason: "uncommitted" },
              },
            }
          : null,
  });
}

/** The activity part of the facts store as a scene has it. */
function sceneActivity(activity: ActivityScene["activity"]): PullRequestFacts["activity"] {
  if (activity === null) {
    return NOT_ASKED;
  }
  if (activity === "loading") {
    return { phase: "loading" };
  }
  return { phase: "loaded", value: activity, fetchedAt: Date.now() };
}

/** The overview of a review of a pull request with what is happening on it, as an
 * `ACTIVITY_SCENES` entry has it: who the reader is signed in as, GitHub's answer, the commit the
 * review read, and the description — left open when the scene says — and, when the scene says,
 * drafts pending on GitHub and a head that moved past the reviewed commit, with the session
 * reading the pull request's worktree at that commit so Fetch new commits is offered. */
function seedPullRequestActivityOverview(scene: ActivityScene): void {
  seedPullRequestOverview(PREVIEW_PR, scene.pending ?? 0, scene.title, scene.reviewedHead);
  useGitHubStore.setState({ status: scene.status });
  setDescriptionOpen(PREVIEW_PR, scene.descriptionOpen);
  const info = previewInfo({ body: scene.body });
  seedFacts(
    PREVIEW_PR,
    { phase: "loaded", value: info, fetchedAt: Date.now() },
    sceneActivity(scene.activity),
  );
  if (scene.moved !== undefined) {
    usePullRequestFactsStore.setState({
      compares: {
        [compareKey(PREVIEW_PR, scene.reviewedHead, info.head)]: {
          phase: "loaded",
          value: scene.moved,
          fetchedAt: Date.now(),
        },
      },
    });
    usePullRequestStore.setState({
      worktrees: { phase: "loaded", rows: [previewWorktree(scene.reviewedHead)] },
      refetch: null,
    });
  }
}

/** A review of a pull request whose first comment is written for its author, opened from its
 * file (the one kind that can post), with main's GitHub status as `status` says. */
function seedPullRequestComments(status: GitHubStatus): void {
  const files = parsePatch(MULTI_STATUS_PATCH, "preview:comments-pr-connection");
  useGitHubStore.setState({ status });
  seedSession({
    diff: { phase: "loaded", loadId: 1, files },
    selectedFilePath: files[0]?.path ?? null,
    comments: fixtureComments(),
    reviewDiff: { kind: "refs", base: "main", head: "feature/brush-selection" },
    reviewOrigin: {
      repo: { path: "/preview/fixture", name: "fixture" },
      base: "main",
      head: "feature/brush-selection",
      patch: null,
      reviewedHead: "2".repeat(40),
      pr: { host: "github.com", owner: "acme", repo: "fixture", number: 42 },
    },
    reviewPath: "/preview/fixture.reviewer.json",
  });
}

/** A posting scene (`preview-posting.ts`): a review of `POSTING_PR` opened from its file, with
 * what GitHub answered, where its comments stand, the reader's marks, and the sheet open or not. */
function seedPostingScene(name: string): boolean {
  const scene = postingScene(name);
  if (scene === undefined) {
    return false;
  }
  const files = parsePatch(scene.patch, `preview:${name}`);
  useGitHubStore.setState({ status: scene.status });
  seedSession({
    diff: { phase: "loaded", loadId: 1, files },
    selectedFilePath: files[0]?.path ?? null,
    comments: scene.comments,
    discards: scene.discards,
    reviewDiff: { kind: "refs", base: "main", head: "feature/retry" },
    reviewOrigin: {
      repo: { path: "/preview/widget-42", name: "widget-42" },
      base: "main",
      head: "feature/retry",
      patch: null,
      reviewedHead: POSTING_HEAD,
      pr: POSTING_PR,
    },
    reviewPath: "/preview/widget-42.reviewer.json",
    githubCheck: scene.check,
    posting: scene.posting,
    ...(scene.opensOn === "overview" ? { overview: fixtureOverview(), surface: "summary" } : {}),
  });
  seedFacts(POSTING_PR, NOT_ASKED, sceneActivity(scene.activity));
  usePostSheetStore.setState({ openFor: scene.sheetOpen ? FIXTURE_SESSION_ID : null });
  return true;
}

/** A scene of main's background check (`preview-watch.ts`): Settings ▸ Pull requests over the
 * start page with the check's row in one state, or the start page's queue with Notify me or with
 * rows marked New. False for a name that is none of them. */
function seedWatchScene(name: string): boolean {
  const settings = WATCH_SETTINGS_SCENES[name];
  if (settings !== undefined) {
    seedQueueScene(loadedQueue());
    useGitHubStore.setState({ status: settings.github });
    useQueueWatchStore.setState({ status: settings.status });
    void useSettingsStore.getState().update({ queueWatch: settings.every });
    useSettingsStore.getState().openDialog("github");
    return true;
  }
  const queue = WATCH_QUEUE_SCENES[name];
  if (queue === undefined) {
    return false;
  }
  switch (queue.kind) {
    case "offer":
      // The shot presses Notify me for the scene just after (`@button:has-text('Notify me')!`).
      if (queue.command) {
        seedQueueRun(null);
      } else {
        seedQueueScene(loadedQueue());
      }
      useQueueWatchStore.setState({ status: { ...WATCH_MARKED_STATUS, every: "off" } });
      break;
    case "marked":
      // acme/widget #501 asked for, and acme/api #91 with new commits and its re-review's run of
      // the reader's command finished under it.
      seedQueueRun(QUEUE_RUN_SCENES["queue-run-finished"] ?? null);
      void useSettingsStore.getState().update({ queueWatch: "10m" });
      useQueueWatchStore.setState({
        status: WATCH_MARKED_STATUS,
        marked: new Set([refetchKey(QUEUE_PRS.asked), refetchKey(QUEUE_PRS.moved)]),
      });
      break;
  }
  return true;
}

/** The review queue's scenes: the reader signed in to gh as `sam`, on the start screen. */
const QUEUE_LOGIN = "sam";

/** A commit of the queue scenes, by a character: `commitOf("1")` is forty of them. */
function commitOf(letter: string): CommitSha {
  return letter.repeat(40);
}

/** A review made here of `pr`, `hoursAgo` old, that read `base..reviewedHead`. */
function queueReview(
  pr: PullRequest,
  hoursAgo: number,
  title: string,
  base: string,
  reviewedHead: CommitSha | null,
  extra: Partial<NonNullable<RecentReview["summary"]>> = {},
  progress: RecentReview["progress"] = null,
): RecentReview {
  return {
    path: `/Users/demo/.rvw/reviews/${pr.repo}-${pr.number}-${hoursAgo}.reviewer.json`,
    modified: new Date(Date.now() - hoursAgo * HOUR_MS).toISOString(),
    summary: {
      repoPath: `/Users/demo/Library/Application Support/Reviewer/worktrees/${pr.owner}/${pr.repo}-${pr.number}`,
      repoName: `${pr.repo}-${pr.number}`,
      base,
      head: reviewedHead ?? "feature",
      title,
      comments: 0,
      blocking: 0,
      layers: 2,
      portable: false,
      verdict: null,
      pr,
      pending: 0,
      reviewedHead,
      ...extra,
    },
    progress,
  };
}

/** The queue's pull requests: one in each standing, one with three revisions, one whose title,
 * owner and repository are as long as a reader meets, and one written before `reviewedHead`. */
const QUEUE_PRS = {
  asked: { ...PREVIEW_PR, number: 501 },
  moved: { host: "github.com", owner: "acme", repo: "api", number: 91 },
  long: LONG_PREVIEW_PR,
  revisions: { ...PREVIEW_PR, number: 490 },
  approved: { ...PREVIEW_PR, number: 486 },
  older: { ...PREVIEW_PR, repo: "gadget", number: 97 },
} as const satisfies Record<string, PullRequest>;

function queueItem(
  pr: PullRequest,
  hoursAgo: number,
  title: string,
  head: CommitSha,
  extra: Partial<GitHubQueueItem> = {},
): GitHubQueueItem {
  return {
    pullRequest: pr,
    title,
    author: "sam",
    draft: false,
    updatedAt: new Date(Date.now() - hoursAgo * HOUR_MS).toISOString(),
    base: "main",
    head,
    requested: false,
    mine: null,
    ...extra,
  };
}

/** A GitHub stack of three in acme/widget, the reader asked on every layer, bottom layer first. */
function stackItems(hoursAgo: number): GitHubQueueItem[] {
  const layers = [
    [520, "Add the session store's schema", "a"],
    [521, "Read sessions through the new store", "b"],
    [522, "Drop the legacy session cache", "c"],
  ] as const;
  return layers
    .map(([number, title, letter], index) =>
      queueItem({ ...PREVIEW_PR, number }, hoursAgo + index, title, commitOf(letter), {
        author: "mira",
        avatar: "https://avatars.githubusercontent.com/u/583231?s=64",
        requested: true,
        base: index === 0 ? "main" : `sessions/layer-${index}`,
        stack: { number: 7, size: 3, trunk: "main", position: index + 1 },
      }),
    )
    .toReversed();
}

/** GitHub's answer for the queue scenes, newest activity first, and more found than sent. */
function fixtureQueue(): GitHubQueue {
  const at = (hoursAgo: number): string => new Date(Date.now() - hoursAgo * HOUR_MS).toISOString();
  return {
    items: [
      queueItem(QUEUE_PRS.asked, 2, "Use websockets for the queue", commitOf("1"), {
        requested: true,
        avatar: "https://avatars.githubusercontent.com/u/9919?s=64",
      }),
      ...stackItems(3),
      queueItem(QUEUE_PRS.revisions, 5, "Cache the token lookup", commitOf("4"), { author: "kim" }),
      queueItem(
        QUEUE_PRS.long,
        8,
        "Move the ingest pipeline's retry policy out of the orchestrator and into each stage's own configuration",
        commitOf("7"),
        {
          author: "a-very-long-github-login-name",
          requested: true,
          mine: { state: "commented", at: at(30), commit: commitOf("7") },
        },
      ),
      queueItem(QUEUE_PRS.moved, 26, "Retry uploads with backoff", commitOf("9"), {
        author: "lee",
        mine: { state: "changesRequested", at: at(72), commit: commitOf("8") },
      }),
      queueItem(QUEUE_PRS.approved, 50, "Sketch the offline mode", commitOf("5"), {
        draft: true,
        mine: { state: "approved", at: at(60), commit: commitOf("5") },
      }),
      queueItem(QUEUE_PRS.older, 300, "Validate settings on read", commitOf("6"), {
        author: "kim",
      }),
    ],
    total: 57,
  };
}

/** The reviews on disk for the queue scenes: the queued pull requests' reviews (three revisions of
 * one), and the everyday recents under them, newest first as main lists them. */
function fixtureQueueRecents(): RecentReview[] {
  const reviews = [
    queueReview(
      QUEUE_PRS.revisions,
      4,
      "Cache lookup: sound, one nit left",
      commitOf("3"),
      commitOf("4"),
      {
        comments: 2,
        verdict: "ready",
      },
      { read: 3, total: 7 },
    ),
    queueReview(
      QUEUE_PRS.revisions,
      30,
      "Cache lookup: the eviction race is fixed",
      commitOf("2"),
      commitOf("3"),
      {
        comments: 1,
        verdict: "caution",
      },
    ),
    queueReview(
      QUEUE_PRS.revisions,
      75,
      "Cache the token lookup: two races",
      "main",
      commitOf("2"),
      {
        comments: 4,
        verdict: "blocked",
        pending: 0,
      },
      { read: 9, total: 9 },
    ),
    queueReview(
      QUEUE_PRS.moved,
      70,
      "Retry uploads: two findings on the backoff cap",
      "main",
      commitOf("8"),
      {
        comments: 4,
        verdict: "caution",
        pending: 2,
      },
    ),
    queueReview(QUEUE_PRS.approved, 58, "Offline mode sketch reads well", "main", commitOf("5"), {
      comments: 1,
      verdict: "ready",
    }),
    queueReview(QUEUE_PRS.older, 310, "Validate settings on read", "main", null, { comments: 3 }),
    ...fixtureRecents(),
  ];
  return reviews.toSorted(
    (a, b) => new Date(b.modified).getTime() - new Date(a.modified).getTime(),
  );
}

/** The start screen with gh signed in, the recents seeded, and the queue as `queue` says. */
function seedQueueScene(queue: QueueEntry["queue"] | null): void {
  useReviewStore.setState({ boot: "ready", sessions: {}, tabs: [], activeSessionId: null });
  useCliStore.setState({
    cli: { supported: true, installed: true, path: "/usr/local/bin/rvw", shadowedBy: null },
  });
  useGitHubStore.setState({
    status: { kind: "connected", login: QUEUE_LOGIN },
  });
  seedRecents(fixtureQueueRecents(), 14);
  useReviewQueueStore.setState({
    entry: queue === null ? null : { login: QUEUE_LOGIN, queue, outcomes: {} },
  });
}

/** The start tab scenes (layout A): the mock-up's pull requests, one in each stage, and its
 * reviews, newest first. */
type StartScene = "connected" | "quiet" | "nogh" | "signedout" | "first" | "unknown";

function seedStartScene(scene: StartScene): void {
  const pr = (owner: string, repo: string, number: number): PullRequest => ({
    host: "github.com",
    owner,
    repo,
    number,
  });
  const P = {
    ready: pr("acme", "widget", 490),
    reading: pr("acme", "billing", 233),
    pending: pr("acme", "widget", 486),
    asked: pr("acme", "widget", 501),
    moved: pr("acme", "api", 91),
    working: pr("northwind", "ingest-pipeline", 13077),
    changes: pr("acme", "widget", 90),
    approved: pr("acme", "web", 1201),
    commented: pr("acme", "widget", 77),
  };
  const at = (hoursAgo: number): string => new Date(Date.now() - hoursAgo * HOUR_MS).toISOString();
  const head = (pull: PullRequest): CommitSha => commitOf(String(pull.number % 10));
  const mineAt = (state: "approved" | "changesRequested" | "commented", pull: PullRequest) => ({
    state,
    at: at(30),
    commit: head(pull),
  });
  const waiting = [
    queueItem(P.changes, 48, "Rename the widget loader", head(P.changes), {
      author: "mira",
      mine: mineAt("changesRequested", P.changes),
    }),
    queueItem(P.approved, 72, "Bump vite to 7", head(P.approved), {
      author: "renovate",
      mine: mineAt("approved", P.approved),
    }),
    queueItem(P.commented, 96, "Drop the legacy cache flag", head(P.commented), {
      author: "mira",
      mine: mineAt("commented", P.commented),
    }),
  ];
  const items =
    scene === "quiet"
      ? waiting
      : [
          queueItem(P.ready, 1, "Cache the token lookup", head(P.ready), {
            author: "kim",
            requested: true,
          }),
          queueItem(P.reading, 3, "Split the billing export by account", head(P.reading), {
            author: "ana",
          }),
          queueItem(P.pending, 48, "Sketch the offline mode", head(P.pending)),
          queueItem(P.asked, 2, "Use websockets for the queue", head(P.asked), { requested: true }),
          queueItem(P.moved, 24, "Retry uploads with backoff", head(P.moved), { author: "lee" }),
          queueItem(
            P.working,
            8,
            "Move the ingest retry policy into each stage's own configuration",
            head(P.working),
            { author: "a-very-long-login", requested: true },
          ),
          ...waiting,
        ];
  const local = (
    hoursAgo: number,
    title: string,
    branch: string,
    verdict: ReviewVerdict,
    progress: RecentReview["progress"] = null,
  ): RecentReview => ({
    path: `/Users/demo/.rvw/reviews/reviewer-${branch}.reviewer`,
    modified: at(hoursAgo),
    summary: {
      repoPath: "/Users/demo/work/reviewer",
      repoName: "reviewer",
      base: "main",
      head: branch,
      title,
      comments: 2,
      blocking: 0,
      layers: 2,
      portable: false,
      verdict,
      pr: null,
      pending: 0,
      reviewedHead: null,
    },
    progress,
  });
  const reviews: RecentReview[] = [
    queueReview(
      P.ready,
      1,
      "Cache lookup: one blocking finding in the eviction path",
      "main",
      head(P.ready),
      {
        comments: 5,
        blocking: 1,
        verdict: "blocked",
      },
    ),
    queueReview(
      P.reading,
      3,
      "Billing export: sound, two naming nits",
      "main",
      head(P.reading),
      { comments: 6, verdict: "ready" },
      { read: 3, total: 6 },
    ),
    local(5, "because and about in review.md", "because", "ready"),
    local(24, "Queue watch: the Dock fallback never clears its badge", "watch", "caution", {
      read: 4,
      total: 4,
    }),
    queueReview(
      P.moved,
      48,
      "Retry uploads: two findings on the backoff cap",
      "main",
      commitOf("8"),
      { comments: 2, verdict: "caution" },
      { read: 5, total: 5 },
    ),
    queueReview(
      P.pending,
      50,
      "Offline mode sketch reads well",
      "main",
      head(P.pending),
      { comments: 4, verdict: "ready", pending: 4 },
      { read: 7, total: 7 },
    ),
    local(96, "Settings dialog as tabs", "settings-tabs", "ready", { read: 9, total: 9 }),
    local(144, "Worktree queue keys", "queue", "caution", { read: 3, total: 3 }),
  ];
  useReviewStore.setState({ boot: "ready", sessions: {}, tabs: [], activeSessionId: null });
  useCliStore.setState({
    cli: {
      supported: true,
      installed: scene !== "first",
      path: "/usr/local/bin/rvw",
      shadowedBy: null,
    },
  });
  const status: GitHubStatus | null =
    scene === "unknown"
      ? null
      : scene === "nogh" || scene === "first"
        ? { kind: "notInstalled" }
        : scene === "signedout"
          ? { kind: "signedOut" }
          : { kind: "connected", login: QUEUE_LOGIN };
  useGitHubStore.setState({ status });
  if (scene === "first") {
    seedRecents([]);
  } else {
    seedRecents(reviews, 26);
  }
  void useSettingsStore.getState().update({ queueWatch: "10m" });
  useReviewQueueStore.setState({
    entry: {
      login: QUEUE_LOGIN,
      queue: loadedQueue({ items, total: items.length }),
      outcomes: {},
    },
    presses: {
      [pullRequestKey(P.working)]: {
        head: head(P.working),
        at: Date.now() - 4 * 60_000,
        action: { kind: "review" },
      },
    },
  });
  useQueueWatchStore.setState({ marked: new Set([pullRequestKey(P.asked)]) });
}

/** The reader's own branches beside the start scene: one in each stage, a review of each that has
 * one in the recents, or (`withFolders` false) no projects folder chosen yet. */
function seedBranchesScene(withFolders: boolean): void {
  if (!withFolders) {
    useLocalBranchesStore.setState({ folders: [], scan: { phase: "idle" } });
    return;
  }
  const at = (hoursAgo: number): string => new Date(Date.now() - hoursAgo * HOUR_MS).toISOString();
  const repos: LocalRepo[] = [
    {
      path: "/Users/demo/code/reviewer",
      name: "reviewer",
      defaultBranch: "main",
      base: "main",
      worktrees: ["/Users/demo/code/reviewer"],
    },
    {
      path: "/Users/demo/code/ingest",
      name: "ingest",
      defaultBranch: "main",
      base: "main",
      worktrees: ["/Users/demo/code/ingest"],
    },
  ];
  const branch = (
    repo: LocalRepo,
    name: string,
    hoursAgo: number,
    tip: string,
    ahead: number,
  ): LocalBranch => ({
    repo: repo.path,
    name,
    tip: commitOf(tip),
    committedAt: at(hoursAgo),
    ahead,
    checkedOutAt: repo.path,
    appWorktree: `/Users/demo/Library/Application Support/Reviewer/worktrees/local/${repo.name}/${name}`,
  });
  const [reviewer, ingest] = repos as [LocalRepo, LocalRepo];
  const branches = [
    branch(reviewer, "own-branch-reviews", 0.5, "1", 4),
    branch(ingest, "retry-with-backoff", 2, "2", 2),
    branch(reviewer, "fix/summary-scroll-return", 5, "3", 1),
    branch(ingest, "stage-config", 26, "4", 7),
    branch(reviewer, "settings-branches-tab", 50, "5", 3),
    branch(reviewer, "spike/zip-worker", 70, "6", 2),
    branch(ingest, "drop-legacy-flag", 120, "7", 1),
  ];
  const reviewOf = (
    of: LocalBranch,
    reviewedHead: string,
    hoursAgo: number,
    title: string,
    progress: RecentReview["progress"],
    verdict: ReviewVerdict = "caution",
  ): RecentReview => ({
    path: `/Users/demo/.rvw/reviews/${of.name.replaceAll("/", "-")}.reviewer`,
    modified: at(hoursAgo),
    summary: {
      repoPath: of.repo,
      repoName: of.repo.split("/").at(-1) ?? "",
      base: "main",
      head: of.name,
      title,
      comments: 3,
      blocking: 0,
      layers: 2,
      portable: false,
      verdict,
      pr: null,
      pending: 0,
      reviewedHead: commitOf(reviewedHead),
    },
    progress,
  });
  const [, retry, scroll, stage, tab] = branches as [
    LocalBranch,
    LocalBranch,
    LocalBranch,
    LocalBranch,
    LocalBranch,
  ];
  const reviews = [
    reviewOf(retry, "2", 1, "Retry with backoff: the jitter is never applied", null),
    reviewOf(
      scroll,
      "3",
      4,
      "Scroll return: sound, one naming nit",
      { read: 2, total: 6 },
      "ready",
    ),
    reviewOf(stage, "9", 30, "Stage config: two findings in the loader", { read: 5, total: 5 }),
    reviewOf(tab, "5", 48, "Settings tab: clean", { read: 4, total: 4 }, "ready"),
  ];
  useRecentReviewsStore.setState((state) => ({ reviews: [...reviews, ...state.reviews] }));
  useLocalBranchesStore.setState({
    folders: ["/Users/demo/code"],
    scan: {
      phase: "loaded",
      value: { repos, branches, unreadable: [], scannedAt: at(0) },
      fetchedAt: Date.now(),
    },
  });
  const working = branches[0];
  if (working !== undefined) {
    useReviewQueueStore.setState((state) => ({
      presses: {
        ...state.presses,
        [localBranchKey(working.repo, working.name)]: {
          head: working.tip,
          at: Date.now() - 3 * 60_000,
          action: { kind: "review" },
        },
      },
    }));
  }
}

/** A loaded queue, asked a moment ago. */
function loadedQueue(value: GitHubQueue = fixtureQueue()): QueueEntry["queue"] {
  return { phase: "loaded", value, fetchedAt: Date.now() };
}

/** The reader's command scenes: a line that hands a wrapper the folder, the prompt file and the
 * title, in zsh. */
const COMMAND_LINE = "review-in-herdr {worktree} {prompt_file} {title}";
const COMMAND_SAVED: AgentCommandStatus = {
  command: COMMAND_LINE,
  refused: null,
  check: {
    kind: "found",
    program: "review-in-herdr",
    path: "/Users/lee/.local/bin/review-in-herdr",
    shellMeaning: null,
  },
  shell: { name: "zsh", family: "zsh" },
  off: null,
};
const COMMAND_NONE: AgentCommandStatus = {
  ...COMMAND_SAVED,
  command: null,
  check: { kind: "notChecked" },
};

/** The status each Settings command scene starts from, and the draft it types, if any. */
const COMMAND_SCENES: Readonly<
  Record<string, { status: AgentCommandStatus; draft: string | null }>
> = {
  "settings-command-empty": { status: COMMAND_NONE, draft: null },
  "settings-command-draft": { status: COMMAND_NONE, draft: COMMAND_LINE },
  "settings-command-problems": {
    status: COMMAND_NONE,
    draft: 'review-in-herdr ${worktree} {worktre} "{title}',
  },
  "settings-command-claude": {
    status: COMMAND_NONE,
    draft: 'claude --bg --name {label} "Read {prompt_file} and do what it says."',
  },
  "settings-command-and": {
    status: COMMAND_NONE,
    draft: "cd {worktree} && claude --bg {prompt} > out.log",
  },
  "settings-command-stored-refused": {
    status: {
      ...COMMAND_NONE,
      command: null,
      refused: {
        text: "cd {worktree} && review-in-herdr {prompt_file} $HOME",
        why: {
          code: "invalid",
          refusals: [
            { kind: "special", construct: "and", text: "&&" },
            { kind: "special", construct: "variable", text: "$HOME" },
          ],
        },
      },
    },
    draft: null,
  },
  "settings-command-found-alias": {
    status: {
      ...COMMAND_SAVED,
      command: "claude --bg --name {label} {prompt}",
      check: {
        kind: "found",
        program: "claude",
        path: "/Users/lee/.local/bin/claude",
        shellMeaning: "alias",
      },
    },
    draft: null,
  },
  "settings-command-alias": {
    status: {
      ...COMMAND_SAVED,
      check: {
        kind: "notFound",
        program: "review-in-herdr",
        searched: true,
        shellMeaning: "alias",
        passedOver: null,
      },
    },
    draft: null,
  },
  "settings-command-shell": {
    status: {
      ...COMMAND_SAVED,
      command: "review {worktree} {prompt_file}",
      check: {
        kind: "notFound",
        program: "review",
        searched: true,
        shellMeaning: "shell",
        passedOver: null,
      },
    },
    draft: null,
  },
  "settings-command-not-executable": {
    status: {
      ...COMMAND_SAVED,
      check: {
        kind: "notFound",
        program: "review-in-herdr",
        searched: true,
        shellMeaning: null,
        passedOver: { path: "/Users/lee/.local/bin/review-in-herdr", why: "notExecutable" },
      },
    },
    draft: null,
  },
  "settings-command-unsafe-path": {
    status: {
      ...COMMAND_SAVED,
      check: {
        kind: "unsafePath",
        program: "review-in-herdr",
        entries: [{ entry: ".", why: "notFull" }],
      },
    },
    draft: null,
  },
  "settings-command-relative": {
    status: COMMAND_NONE,
    draft: "tools/review {worktree} {prompt_file}",
  },
  "settings-command-saved-found": { status: COMMAND_SAVED, draft: null },
  "settings-command-not-found": {
    status: {
      ...COMMAND_SAVED,
      check: {
        kind: "notFound",
        program: "review-in-herdr",
        searched: true,
        shellMeaning: null,
        passedOver: null,
      },
    },
    draft: null,
  },
  "settings-command-exposed": {
    status: { ...COMMAND_SAVED, off: { kind: "exposed" } },
    draft: null,
  },
  "settings-command-no-worktree": { status: COMMAND_NONE, draft: COMMAND_LINE },
  "settings-command-examples": { status: COMMAND_NONE, draft: null },
  "settings-command-values": { status: COMMAND_NONE, draft: null },
};

/** Settings ▸ Pull requests over the start screen with gh signed in and the queue loaded, so the
 * preview takes its values from the reader's first queued pull request. The draft is typed a
 * moment after the row mounts, as a reader types it: one in the store at mount is a draft left
 * from before, which the row says is not saved yet. */
function seedCommandSettings(
  scene: { status: AgentCommandStatus; draft: string | null },
  worktreeMade = true,
): void {
  seedQueueScene(loadedQueue());
  usePullRequestStore.setState({
    worktrees: {
      phase: "loaded",
      rows: worktreeMade
        ? [
            {
              path: "/Users/sam/Library/Application Support/Reviewer/worktrees/acme/widget-482",
              pullRequest: PREVIEW_PR,
              checkout: "/Users/sam/code/widget",
              head: commitOf("1"),
              changes: "none",
              branch: null,
              locked: null,
            },
          ]
        : [],
    },
  });
  useAgentCommandStore.setState({ status: scene.status, draft: null });
  useSettingsStore.getState().openDialog("github");
  const { draft } = scene;
  if (draft !== null) {
    window.setTimeout(() => useAgentCommandStore.getState().setDraft(draft), 200);
  }
}

/** A run of the reader's command for acme/api #91, as main reports it. */
function commandRun(state: CommandRunState, startedSecondsAgo = 2): CommandRun {
  return {
    target: { kind: "pullRequest", pullRequest: QUEUE_PRS.moved },
    program: "review-in-herdr",
    shell: "/bin/zsh",
    startedAt: new Date(Date.now() - startedSecondsAgo * 1000).toISOString(),
    state,
  };
}

/** The queue with a command saved, and the re-review of acme/api #91 pressed: the run in `state`
 * (none drawn for `queue-command-line`). */
function seedQueueRun(run: CommandRun | null, status: AgentCommandStatus = COMMAND_SAVED): void {
  seedQueueScene(loadedQueue());
  useAgentCommandStore.setState({
    status,
    runs: run === null ? {} : { [commandTargetKey(run.target)]: run },
  });
  if (run !== null) {
    useReviewQueueStore.getState().setOutcome(QUEUE_LOGIN, refetchKey(QUEUE_PRS.moved), {
      kind: "prompt",
      prompt: "…",
      onClipboard: false,
      historyNotice: null,
      command: { kind: "started" },
    });
  }
}

const RUN_ENDED = new Date().toISOString();

const QUEUE_RUN_SCENES: Readonly<Record<string, CommandRun | null>> = {
  "queue-command-line": null,
  "queue-run-running": commandRun({ kind: "running" }),
  "queue-run-still-running": commandRun({ kind: "running" }, 34),
  "queue-run-finished": commandRun({ kind: "exited", code: 0, at: RUN_ENDED, tail: null }),
  "queue-run-failed": commandRun({
    kind: "exited",
    code: 3,
    at: RUN_ENDED,
    tail: 'herdr: no server is listening on /tmp/herdr-501/socket\nStart one with "herdr serve", then try again.',
  }),
  "queue-run-not-found": commandRun({
    kind: "envStartedNothing",
    code: 127,
    reason: "No such file or directory",
    at: RUN_ENDED,
  }),
  "queue-run-unsafe-path": commandRun({
    kind: "unsafePath",
    at: RUN_ENDED,
    entries: [
      {
        entry: "/Users/lee/Library/Application Support/Reviewer/worktrees/acme/api-91/bin",
        why: "inWorktree",
      },
    ],
  }),
};

/** Dev-only: `?state=<name>` seeds the store with a fixture so every diff-area state
 * is reachable by URL for the visual gates (shoot/checks run in a plain browser,
 * where no bridge and no repository exist). Dead code in production builds — the
 * import in main.tsx is guarded by `import.meta.env.DEV`. */
export function applyPreviewState(): void {
  const state = new URLSearchParams(window.location.search).get("state");
  if (state === null) {
    return;
  }

  switch (state) {
    case "loading":
      seedSession({
        log: { phase: "loading" },
        branches: { phase: "loading" },
        brush: null,
        selection: null,
        commitSelection: null,
        diff: { phase: "loading" },
      });
      break;
    case "empty":
      seedSession({ diff: { phase: "empty" } });
      break;
    case "error":
      seedSession({ diff: { phase: "failed", failure: { code: "unknownRevision" } } });
      break;
    case "log-error": {
      const failure = { code: "notARepo", path: "/preview/fixture" } as const;
      seedSession({
        log: { phase: "failed", failure },
        branches: { phase: "failed", failure },
        brush: null,
        selection: null,
        commitSelection: null,
        diff: { phase: "failed", failure },
      });
      break;
    }
    case "brush": {
      const files = parsePatch(MULTI_STATUS_PATCH, "preview:brush");
      seedSession({
        brush: { anchor: 0, focus: 3 },
        diff: { phase: "loaded", loadId: 1, files },
        selectedFilePath: files[0]?.path ?? null,
      });
      break;
    }
    case "branches": {
      const files = parsePatch(MULTI_STATUS_PATCH, "preview:branches");
      seedSession({
        base: "main",
        selection: {
          kind: "branches",
          base: "main",
          head: "feature/brush-selection",
        },
        diff: { phase: "loaded", loadId: 1, files },
        selectedFilePath: files[0]?.path ?? null,
      });
      break;
    }
    case "branch-empty":
      seedSession({
        base: "main",
        // What `base..head` actually walks: only the commits head adds, and never the
        // working-tree row — a comparison is between two committed refs.
        log: { phase: "loaded", entries: fixtureEntries().slice(1, 4) },
        brush: { anchor: 0, focus: 2 },
        selection: {
          kind: "branches",
          base: "main",
          head: "feature/brush-selection",
        },
        diff: { phase: "empty" },
      });
      break;
    case "loaded": {
      const files = parsePatch(MULTI_STATUS_PATCH, "preview:loaded");
      seedSession({
        diff: { phase: "loaded", loadId: 1, files },
        selectedFilePath: files[0]?.path ?? null,
      });
      break;
    }
    case "comments": {
      const files = parsePatch(MULTI_STATUS_PATCH, "preview:comments");
      seedSession({
        diff: { phase: "loaded", loadId: 1, files },
        selectedFilePath: files[0]?.path ?? null,
        comments: fixtureComments(),
      });
      break;
    }
    case "moved": {
      // A function that moved between two files and was re-indented on the way — the patch
      // `moved.test.ts` is built on — with a comment parked on the destination's first line,
      // which is the collision the render half had to settle: the note on top, the card under
      // it, both on line 3 of `src/moved-to.ts`. The other end carries the mirror note.
      const files = parsePatch(MOVED_BLOCK_PATCH, "preview:moved");
      seedSession({
        diff: { phase: "loaded", loadId: 1, files },
        selectedFilePath: files[0]?.path ?? null,
        comments: [
          {
            file: "src/moved-to.ts",
            side: "additions",
            startLine: 3,
            endLine: 3,
            body: "Worth a test now that it is on its own — `formatTitle` has three branches.",
            severity: "minor",
            tag: "refactor",
            id: "c0000000-0000-4000-8000-000000000031",
          },
        ],
      });
      break;
    }
    case "comments-pr": {
      // The same comments on a review that names its pull request: the postable block gains
      // "Copy & open on GitHub" beside Copy. The reviewed head is two commits back in
      // `fixtureEntries`, so the button's tooltip carries the moved-branch warning.
      const files = parsePatch(MULTI_STATUS_PATCH, "preview:comments-pr");
      seedSession({
        diff: { phase: "loaded", loadId: 1, files },
        selectedFilePath: files[0]?.path ?? null,
        comments: fixtureComments(),
        reviewDiff: { kind: "refs", base: "main", head: "feature/brush-selection" },
        reviewOrigin: {
          repo: { path: "/preview/fixture", name: "fixture" },
          base: "main",
          head: "feature/brush-selection",
          patch: null,
          reviewedHead: "2".repeat(40),
          pr: { host: "github.com", owner: "acme", repo: "fixture", number: 42 },
        },
      });
      break;
    }
    case "comments-pr-github": {
      // `comments-pr` after GitHub answered the check (B4) at the reviewed commit: its diff
      // leaves the first comment's lines out, so that card's postable block carries the note
      // beside Copy & open on GitHub. The reviewed head is GitHub's head, so the button's tooltip
      // drops the moved-branch warning — GitHub outranks the local branch.
      const files = parsePatch(MULTI_STATUS_PATCH, "preview:comments-pr-github");
      const reviewedHead = "2".repeat(40);
      seedSession({
        diff: { phase: "loaded", loadId: 1, files },
        selectedFilePath: files[0]?.path ?? null,
        comments: fixtureComments(),
        reviewDiff: { kind: "refs", base: "main", head: "feature/brush-selection" },
        reviewOrigin: {
          repo: { path: "/preview/fixture", name: "fixture" },
          base: "main",
          head: "feature/brush-selection",
          patch: null,
          reviewedHead,
          pr: { host: "github.com", owner: "acme", repo: "fixture", number: 42 },
        },
        githubCheck: {
          status: "checked",
          check: {
            kind: "compared",
            head: reviewedHead,
            outside: ["c0000000-0000-4000-8000-000000000001"],
          },
          staleBecause: null,
        },
      });
      break;
    }
    case "comments-pr-posting":
    case "comments-pr-head-moved": {
      // Layer C on the same review, with a token for its owner held in main: one comment
      // pending on GitHub (with Remove), one whose last post failed (the quiet "Not posted" note,
      // beside its Post), and one that went out with a submitted review. The rail's foot carries
      // Post to GitHub… with its ready count. `-head-moved` adds the one
      // question posting asks: the pull request moved past the reviewed commit.
      const files = parsePatch(MULTI_STATUS_PATCH, `preview:${state}`);
      const reviewedHead = "2".repeat(40);
      const [first, second, third] = fixtureComments();
      const comments: Comment[] = [
        ...(first === undefined ? [] : [first]),
        ...(second === undefined
          ? []
          : [
              {
                ...second,
                postable:
                  "Opening the file before writing the header would keep a failed open from leaving a half-written file behind.",
              },
            ]),
        ...(third === undefined
          ? []
          : [{ ...third, postable: "Does this still hold after the block moved?" }]),
      ];
      useGitHubStore.setState({
        status: { kind: "connected", login: "you" },
      });
      seedSession({
        diff: { phase: "loaded", loadId: 1, files },
        selectedFilePath: files[0]?.path ?? null,
        comments,
        reviewDiff: { kind: "refs", base: "main", head: "feature/brush-selection" },
        reviewOrigin: {
          repo: { path: "/preview/fixture", name: "fixture" },
          base: "main",
          head: "feature/brush-selection",
          patch: null,
          reviewedHead,
          pr: { host: "github.com", owner: "acme", repo: "fixture", number: 42 },
        },
        // A review opened from its file — the one kind that can post (`noRecord` otherwise).
        reviewPath: "/preview/fixture.reviewer.json",
        posting: {
          ...NO_POSTING,
          posted: {
            comments: {
              ...(first === undefined
                ? {}
                : {
                    [first.id]: {
                      state: "pending" as const,
                      postable: null,
                      url: "https://github.com/acme/fixture/pull/42#discussion_r1910000001",
                    },
                  }),
              ...(third === undefined
                ? {}
                : {
                    [third.id]: {
                      state: "submitted" as const,
                      postable: null,
                      url: "https://github.com/acme/fixture/pull/42#discussion_r1910000003",
                    },
                  }),
            },
            unverified: null,
          },
          outcomes:
            second === undefined
              ? {}
              : { [second.id]: { kind: "failed", failure: { code: "network" } } },
          headMoved:
            state === "comments-pr-head-moved" && second !== undefined
              ? { head: "9".repeat(40), ids: [second.id], submit: null }
              : null,
        },
      });
      break;
    }
    case "comments-resolved": {
      // The same three comments with the reader's marks on two of them: one addressed, one
      // disagreed with, one still open. What this scene is for is the comparison the design
      // rests on — the author's coloured pills against the reader's greyscale mark, and the
      // warning-toned drift row against both — plus the rail's "1 of 3 open" and the two-way
      // copy menu that only exists once something is marked.
      const files = parsePatch(MULTI_STATUS_PATCH, "preview:comments-resolved");
      const comments = fixtureComments();
      let discards = NO_DISCARDS;
      const [first, , drifted] = comments;
      if (first !== undefined) {
        discards = withDiscard(discards, first, { note: null });
      }
      if (drifted !== undefined) {
        discards = withDiscard(discards, drifted, { note: "Retries are bounded upstream." });
      }
      seedSession({
        diff: { phase: "loaded", loadId: 1, files },
        selectedFilePath: files[0]?.path ?? null,
        comments,
        discards,
      });
      break;
    }
    case "comments-many": {
      // A review-sized comment load: what the sidebar list is really sized for.
      const files = parsePatch(buildPathsPatch(MANY_COMMENT_PATHS, 40), "preview:comments-many");
      const comments = manyFixtureComments();
      seedSession({
        diff: { phase: "loaded", loadId: 1, files },
        selectedFilePath: files[0]?.path ?? null,
        comments,
        activeCommentId: comments[6]?.id ?? null,
      });
      break;
    }
    case "layers": {
      const files = parsePatch(MULTI_STATUS_PATCH, "preview:layers");
      seedSession({
        diff: { phase: "loaded", loadId: 1, files },
        selectedFilePath: files[0]?.path ?? null,
        comments: fixtureComments(),
        layers: fixtureLayers(),
      });
      break;
    }
    case "summary":
    case "summary-open":
    case "summary-marked":
    case "summary-bare":
    case "summary-legacy":
    case "summary-long-keys":
    case "summary-clean": {
      // The Summary page, the one a review opens on. `summary` is the verdict with its reason,
      // the line on what the change does, and seven findings in all four groups; `-open` opens
      // the blocking one in place; `-marked` adds the reader's marks and one draft pending on
      // GitHub, which dim their rows where they stand; `-bare` is a review with no verdict and no
      // severities, one flat list with the count on its heading; `-legacy` is a review written
      // before `about` and `because`, so the verdict stands alone and the body's opening leads,
      // with Continue in the guide; `-long-keys` has both keys at their 220-character longest;
      // `-clean` is a ready verdict over no findings at all.
      const files = parsePatch(MULTI_STATUS_PATCH, `preview:${state}`);
      const all = summaryComments();
      const comments =
        state === "summary-clean"
          ? []
          : state === "summary-bare"
            ? all.map(({ severity: _severity, ...rest }) => rest)
            : all;
      const base = fixtureOverview();
      const blocking = all[1];
      let discards = NO_DISCARDS;
      if (state === "summary-marked") {
        const [first, , third] = all;
        if (first !== undefined) {
          discards = withDiscard(discards, first, { note: null });
        }
        if (third !== undefined) {
          discards = withDiscard(discards, third, { note: "Not worth the churn here." });
        }
      }
      seedSession({
        diff: { phase: "loaded", loadId: 1, files },
        selectedFilePath: files[0]?.path ?? null,
        comments,
        layers: fixtureLayers(),
        overview: { title: base.title, body: base.body, ...summaryHead(state) },
        surface: "summary",
        discards,
        openFindings:
          state === "summary-open" && blocking !== undefined
            ? new Set([blocking.id])
            : NO_OPEN_FINDINGS,
        ...(state === "summary-marked" && blocking !== undefined
          ? {
              reviewOrigin: {
                repo: { path: "/preview/fixture", name: "fixture" },
                base: "main",
                head: "feature/greeting",
                patch: null,
                reviewedHead: null,
                pr: { host: "github.com", owner: "acme", repo: "fixture", number: 42 },
              },
              posting: {
                ...NO_POSTING,
                posted: {
                  comments: {
                    [blocking.id]: { state: "pending" as const, postable: null, url: null },
                  },
                  unverified: null,
                },
              },
            }
          : {}),
      });
      break;
    }
    case "summary-focused":
    case "summary-slices":
    case "summary-ten": {
      // The Summary's open rows with their code. `-focused` has the blocking finding open and
      // the second row focused, as `N` `N` leaves it; `-slices` opens an added line, two
      // deletion-side findings and one whose anchor drifted (the Outdated line, no slice);
      // `-ten` is ten findings, every one open, for the page with ten slices in the pool at once.
      const files = parsePatch(MULTI_STATUS_PATCH, `preview:${state}`);
      const comments = [...summaryComments(), ...moreSummaryComments()];
      const id = (n: number): string =>
        `c5000000-0000-4000-8000-0000000000${String(n).padStart(2, "0")}`;
      const open =
        state === "summary-ten"
          ? comments.map((comment) => comment.id)
          : state === "summary-slices"
            ? [id(2), id(6), id(7), id(8)]
            : [id(2)];
      seedSession({
        diff: { phase: "loaded", loadId: 1, files },
        selectedFilePath: files[0]?.path ?? null,
        comments: state === "summary-focused" ? summaryComments() : comments,
        layers: fixtureLayers(),
        overview: { ...fixtureOverview(), verdict: "caution", ...SUMMARY_KEYS },
        surface: "summary",
        openFindings: new Set(open),
        activeCommentId: state === "summary-focused" ? id(4) : null,
      });
      break;
    }
    case "summary-pr-posting":
    case "summary-pr-posting-diff":
    case "summary-pr-offline":
    case "summary-pr-offline-diff": {
      // The open rows of a review of a pull request beside the diff's cards for the same
      // findings: connected (a token for the owner, so Post) and not (Copy, Copy & open on
      // GitHub), with one finding pending, one failed and one submitted.
      seedSummaryPosting(
        state.endsWith("-diff") ? "diff" : "summary",
        state.startsWith("summary-pr-posting"),
      );
      break;
    }
    case "summary-pr":
    case "summary-pr-long-branch":
    case "summary-pr-long-branches": {
      // The Summary of a review of a pull request, with gh signed in: the
      // pull request's block above the title, and the Findings heading's Post 4 to GitHub….
      // The long scenes name branches of real length, into the default branch and into another.
      const branches: Partial<GitHubPullRequestInfo> =
        state === "summary-pr"
          ? {}
          : {
              headRef: "aleks/feature-very-long-branch-name-for-the-new-review-flow",
              ...(state === "summary-pr-long-branches"
                ? {
                    base: "release/2026.12-hotfix-train-for-the-ingest-service",
                    baseIsDefault: false,
                  }
                : {}),
            };
      useGitHubStore.setState({
        status: { kind: "connected", login: "you" },
      });
      const files = parsePatch(MULTI_STATUS_PATCH, "preview:summary-pr");
      const base = fixtureOverview();
      seedSession({
        diff: { phase: "loaded", loadId: 1, files },
        selectedFilePath: files[0]?.path ?? null,
        comments: summaryComments(),
        layers: fixtureLayers(),
        overview: { ...base, verdict: "blocked", ...SUMMARY_KEYS },
        surface: "summary",
        reviewDiff: { kind: "refs", base: "main", head: "ws-queue" },
        reviewOrigin: {
          repo: { path: "/preview/fixture", name: "fixture" },
          base: "main",
          head: "ws-queue",
          patch: null,
          reviewedHead: null,
          pr: PREVIEW_PR,
        },
        reviewPath: "/preview/fixture.reviewer.json",
      });
      seedFacts(PREVIEW_PR, {
        phase: "loaded",
        value: previewInfo(branches),
        fetchedAt: Date.now(),
      });
      break;
    }
    case "guide":
    case "overview": {
      // The Guide over the fixture's overview, the rail's Guide row selected beside it.
      const files = parsePatch(MULTI_STATUS_PATCH, "preview:overview");
      seedSession({
        diff: { phase: "loaded", loadId: 1, files },
        selectedFilePath: files[0]?.path ?? null,
        comments: fixtureComments(),
        layers: fixtureLayers(),
        overview: fixtureOverview(),
        surface: "guide",
      });
      break;
    }
    case "overview-components": {
      // Every component tag, fence and fallback the document tier draws, on one page
      // (`dev/component-gallery.ts`) — over the same fixture as `overview`, so its `<Chapter>`
      // opens the greeting layer, its `<Finding>` the gallery's comment, and its figures cut
      // from the greeting hunk. Its two wide diagrams are the ones to open in the viewer.
      const files = parsePatch(GALLERY_PATCH, "preview:overview-components");
      seedSession({
        diff: { phase: "loaded", loadId: 1, files },
        selectedFilePath: files[0]?.path ?? null,
        comments: galleryComments(),
        layers: fixtureLayers(),
        overview: galleryOverview(),
        surface: "guide",
      });
      break;
    }
    case "overview-wide": {
      // A doc whose layers span more files than a section lists, plus a rollup with its
      // sections under it: the file lists collapse, and the nesting is named in words
      // rather than indented, so every section keeps the same reading width.
      const files = parsePatch(buildManyFilesPatch(14, 4), "preview:overview-wide");
      const range = (index: number) =>
        ({
          file: `src/file-${String(index).padStart(2, "0")}.ts`,
          side: "additions",
          startLine: 1,
          endLine: 4,
        }) as const;
      seedSession({
        diff: { phase: "loaded", loadId: 1, files },
        selectedFilePath: files[0]?.path ?? null,
        layers: [
          {
            id: "wide",
            label: "Generated surface",
            summary: "Every module gains a constant table",
            description: "The bulk of the change.",
            ranges: Array.from({ length: 9 }, (_, index) => range(index)),
          },
          {
            id: "rollup",
            label: "Follow-on wiring",
            summary: "Everything that had to move once the tables existed",
            description:
              "The generated surface is inert until something reads it. This group is that something: the callers first, then the tests that pin them.",
            ranges: [],
          },
          {
            id: "rollup-a",
            label: "Callers",
            summary: "Point the callers at the table",
            description: "Two call sites, one direct and one behind a re-export.",
            parent: "rollup",
            ranges: [],
          },
          {
            id: "rollup-a1",
            label: "The direct call",
            summary: "The module that reads the table itself",
            parent: "rollup-a",
            ranges: [range(9)],
          },
          {
            id: "rollup-a2",
            label: "The re-export",
            summary: "The barrel that forwards it",
            parent: "rollup-a",
            ranges: [range(10)],
          },
          {
            id: "rollup-b",
            label: "Tests",
            summary: "Cover the new table",
            parent: "rollup",
            ranges: [range(11)],
          },
        ],
        overview: {
          title: "Generate the constant tables",
          body: "A wide, mechanical change: every module under `src/` gains a generated constant table, then two follow-on slices wire the callers and the tests.\n\nRead the generated surface once, then skim — the interesting review is in the follow-on layers.",
        },
        surface: "guide",
      });
      break;
    }
    case "overview-skim": {
      // The mechanical chapter and the moved branch, on one screen — the two halves of the
      // `skim` + `reviewedHead` release. A skim section is the same section set denser, with
      // the chip on its heading and on its index row; the drift line sits under the headline
      // stats, which is the one place the doc says *when* the review is from.
      const paths = [
        "src/engine.ts",
        "src/util.ts",
        "bun.lock",
        "generated/api-client.ts",
        "generated/schema.ts",
        "dist/bundle.min.js",
      ];
      const files = parsePatch(buildPathsPatch(paths, 4), "preview:overview-skim");
      const range = (file: string) =>
        ({ file, side: "additions", startLine: 1, endLine: 4 }) as const;
      const source = { path: "/preview/fixture", name: "fixture" };
      // A note per range, which is where the two halves of this scene meet: the skim chapter
      // is a list of paths nobody will open, so the line beside each one is the whole of what
      // the reader gets from it. The engine chapter carries them too, to show the same slot
      // at a section's full width — and `src/util.ts` deliberately carries none, since a row
      // without one is what the empty slot has to look like beside a row with one.
      const noted = (file: string, note: string) => ({ ...range(file), note });
      const skimLayers: ReviewLayer[] = [
        {
          id: "engine",
          label: "The retry budget",
          summary: "Retries now back off per host rather than per request",
          description:
            "The engine holds one budget per host and the util reads it. Everything below this chapter follows from that one decision.",
          ranges: [noted("src/engine.ts", "holds the per-host budget"), range("src/util.ts")],
        },
        {
          id: "mechanical",
          label: "Generated and locked",
          summary: "The regenerated client, its schema, the lockfile and the bundle",
          skim: true,
          ranges: [
            noted("bun.lock", "axios 1.6 → 1.7, one transitive bump"),
            noted("generated/api-client.ts", "regenerated from the schema below — no hand edits"),
            // Exactly the schema's 120-character cap, so the scene shows the longest note
            // there can be: it truncates against the row's measure rather than wrapping it,
            // and the hover carries the rest.
            noted(
              "generated/schema.ts",
              "the retry fields the engine reads, and nothing else moved in it — regenerated whenever the upstream API contract changes",
            ),
            noted("dist/bundle.min.js", "checked-in build output, regenerated"),
          ],
        },
      ];
      seedSession({
        diff: { phase: "loaded", loadId: 1, files },
        selectedFilePath: files[0]?.path ?? null,
        reviewDiff: { kind: "refs", base: "main", head: "feature/brush-selection" },
        reviewOrigin: {
          repo: source,
          base: "main",
          head: "feature/brush-selection",
          patch: null,
          // Two commits back in `fixtureEntries`, so the doc says the branch has moved twice
          // since — the case the field exists for.
          reviewedHead: "2".repeat(40),
          pr: null,
        },
        layers: skimLayers,
        // What the first diff load would have written (`lib/initial-folds.ts`): the harness
        // seeds slices directly rather than through `runDiffLoad`, so a scene that wants to
        // show the state *after* a load has to carry its result.
        collapsedFiles: withCollapsed(NO_COLLAPSED_FILES, initialFolds(files, skimLayers), true),
        overview: {
          title: "Back off per host",
          body: "The retry budget moves from the request to the host. One chapter of argument, and one of output the generator produced from it.",
          verdict: "ready",
        },
        surface: "guide",
      });
      break;
    }
    case "reading": {
      // Part-way through the walkthrough: the first chapter finished (its files folded away
      // in the code view), the second started. What the rail's rings, the band's control,
      // the tree's ticks and its status line all have to read correctly at once.
      const files = parsePatch(MULTI_STATUS_PATCH, "preview:reading");
      seedSession({
        diff: { phase: "loaded", loadId: 1, files },
        selectedFilePath: files[0]?.path ?? null,
        comments: fixtureComments(),
        layers: fixtureLayers(),
        ...readFixture(files, ["added.txt", "notes.txt"]),
      });
      break;
    }
    case "reading-overview": {
      // The same progress, seen from the hub: the headline's own tally, a ring per section,
      // ticks down the file lists, and a footer that offers the chapter to resume into
      // rather than the first one.
      const files = parsePatch(MULTI_STATUS_PATCH, "preview:reading-overview");
      seedSession({
        diff: { phase: "loaded", loadId: 1, files },
        selectedFilePath: files[0]?.path ?? null,
        comments: fixtureComments(),
        layers: fixtureLayers(),
        overview: fixtureOverview(),
        surface: "guide",
        ...readFixture(files, ["added.txt", "notes.txt"]),
      });
      break;
    }
    case "commits-many": {
      // The log at the cap `git log` is given (LOG_MAX_COUNT): what the picker's
      // virtualization is for, and the state to watch a drag-brush in.
      const entries: LogEntry[] = [{ kind: "uncommitted" }];
      for (let index = 0; index < 2000; index += 1) {
        const sha = index.toString(16).padStart(40, "0");
        entries.push({
          kind: "commit",
          commit: {
            sha,
            shortSha: sha.slice(0, 7),
            author: index % 3 === 0 ? "alex" : "mira",
            authoredAt: new Date(Date.now() - (index + 1) * HOUR_MS).toISOString(),
            subject: `${SUBJECTS[index % SUBJECTS.length]} (#${index})`,
          },
        });
      }
      seedSession({
        diff: { phase: "empty" },
        log: { phase: "loaded", entries },
        brush: { anchor: 0, focus: 0 },
      });
      break;
    }
    case "review-picker": {
      // A review session with its picker forced open (no diff to fall back to): the
      // review-scoped selector — the review's own commits, narrowed to two of them, and
      // no way out to another diff. Its endpoints are named by the bar above it.
      const source = {
        repo: { path: "/preview/fixture", name: "fixture" },
        base: "main",
        head: "feature/brush-selection",
      } as const;
      const entries = fixtureEntries();
      const first = entries[3];
      const last = entries[2];
      seedSession({
        diff: { phase: "empty" },
        selection: null,
        log: { phase: "loaded", entries },
        brush: { anchor: 2, focus: 3 },
        comments: fixtureComments(),
        layers: fixtureLayers(),
        reviewOrigin: { ...source, patch: null, reviewedHead: null, pr: null },
        reviewDiff: { kind: "refs", base: source.base, head: source.head },
        reviewSubrange:
          first !== undefined &&
          first.kind === "commit" &&
          last !== undefined &&
          last.kind === "commit"
            ? { kind: "commitRange", first: first.commit.sha, last: last.commit.sha }
            : null,
      });
      break;
    }
    case "layers-solo": {
      const files = parsePatch(MULTI_STATUS_PATCH, "preview:layers-solo");
      seedSession({
        diff: { phase: "loaded", loadId: 1, files },
        selectedFilePath: files[0]?.path ?? null,
        comments: fixtureComments(),
        layers: fixtureLayers(),
        activeLayerId: "layer-greeting",
      });
      break;
    }
    case "layers-outdated": {
      const files = parsePatch(MULTI_STATUS_PATCH, "preview:layers-outdated");
      seedSession({
        diff: { phase: "loaded", loadId: 1, files },
        selectedFilePath: files[0]?.path ?? null,
        comments: fixtureComments(),
        layers: fixtureLayers(),
        // The last layer's only range references a file the diff no longer carries,
        // so soloing it resolves to zero files — the dead-end empty state.
        activeLayerId: "layer-legacy",
      });
      break;
    }
    case "many": {
      const files = parsePatch(buildManyFilesPatch(24, 2000), "preview:many");
      seedSession({
        diff: { phase: "loaded", loadId: 1, files },
        selectedFilePath: files[0]?.path ?? null,
      });
      break;
    }
    case "huge": {
      const files = parsePatch(buildHugeAdditionPatch(100_000), "preview:huge");
      seedSession({
        diff: { phase: "loaded", loadId: 1, files },
        selectedFilePath: files[0]?.path ?? null,
      });
      break;
    }
    case "tabs": {
      const files = parsePatch(MULTI_STATUS_PATCH, "preview:tabs");
      seedSession({
        diff: { phase: "loaded", loadId: 1, files },
        selectedFilePath: files[0]?.path ?? null,
        // A review session, so the active tab is named by its title like the strip's others.
        overview: fixtureOverview(),
        reviewOrigin: {
          repo: { path: "/preview/fixture", name: "fixture" },
          base: "main",
          head: "feature/brush-selection",
          patch: null,
          reviewedHead: null,
          pr: null,
        },
        reviewDiff: { kind: "refs", base: "main", head: "feature/brush-selection" },
      });
      seedSiblingTabs(
        [{ name: "reviewer", title: "Name tabs after the review, not the repository" }],
        [{ name: "web-app" }],
      );
      break;
    }
    case "overview-pr":
      seedPullRequestOverview(PREVIEW_PR, 0);
      break;
    case "overview-pr-pending":
      // Anonymous, with GitHub's facts in: the pending line under the facts line, nothing else.
      useGitHubStore.setState({ status: { kind: "notInstalled" } });
      seedPullRequestOverview(
        LONG_PREVIEW_PR,
        3,
        "Retry flaky uploads with exponential backoff, and stop the ingest worker from re-queueing a batch the upstream already acknowledged",
      );
      seedFacts(LONG_PREVIEW_PR, {
        phase: "loaded",
        value: previewInfo({ title: "ingest: stop re-queueing acknowledged batches" }),
        fetchedAt: Date.now(),
      });
      break;
    case "overview-pr-loading":
      // Signed in, both of GitHub's answers on their way: the facts row, the strip's row and the
      // fold's row held, so the title sits where `overview-pr-activity-changes` has it.
      useGitHubStore.setState({
        status: { kind: "connected", login: "sam" },
      });
      seedPullRequestOverview(PREVIEW_PR, 0, undefined, ACTIVITY_HEAD);
      seedFacts(PREVIEW_PR, { phase: "loading" }, { phase: "loading" });
      break;
    case "comments-pr-card": {
      // A pull request review whose comments carry no text for the author, so each card's
      // toolbar holds the pull request glyph; the shot script hovers the first card to show it.
      const files = parsePatch(MULTI_STATUS_PATCH, "preview:comments-pr-card");
      seedSession({
        diff: { phase: "loaded", loadId: 1, files },
        selectedFilePath: files[0]?.path ?? null,
        comments: fixtureComments(),
        reviewDiff: { kind: "refs", base: "main", head: "feature/brush-selection" },
        reviewOrigin: {
          repo: { path: "/preview/widget-482", name: "widget-482" },
          base: "main",
          head: "feature/brush-selection",
          patch: null,
          reviewedHead: null,
          pr: PREVIEW_PR,
        },
      });
      break;
    }
    case "tabs-pr": {
      // A strip of pull request reviews: each tab led by its number, beside one review of a
      // local branch and one plain repository, which keep their old names.
      seedPullRequestOverview(PREVIEW_PR, 0);
      seedSiblingTabs(
        [
          {
            name: "ingest-pipeline-orchestration-service-13077",
            title: "Stop re-queueing acknowledged batches",
            pr: LONG_PREVIEW_PR,
          },
          { name: "reviewer", title: "Name tabs after the review, not the repository" },
        ],
        [
          {
            name: "gadget-97",
            title: "Validate settings on read",
            pr: { ...PREVIEW_PR, repo: "gadget", number: 97 },
          },
          { name: "web-app" },
        ],
      );
      break;
    }
    case "start-pr": {
      // The start screen with reviews of pull requests among the recents, two with drafts
      // still pending on GitHub.
      useReviewStore.setState({ boot: "ready", sessions: {}, tabs: [], activeSessionId: null });
      useCliStore.setState({
        cli: { supported: true, installed: true, path: "/usr/local/bin/rvw", shadowedBy: null },
      });
      seedRecents(fixturePullRequestRecents(), 14);
      break;
    }
    case "tabs-overflow": {
      const files = parsePatch(MULTI_STATUS_PATCH, "preview:tabs-overflow");
      seedSession({
        diff: { phase: "loaded", loadId: 1, files },
        selectedFilePath: files[0]?.path ?? null,
      });
      seedSiblingTabs(
        [
          { name: "reviewer", title: "Drop the env-var fallback from settings" },
          { name: "api-server", title: "Split the ingest worker in two" },
          { name: "very-long-repository-name" },
          // Two tabs whose reviews were given the same title, in the same project: the
          // qualifier has to fall through to the branch to tell them apart.
          { name: "dotfiles", title: "Move the shell config under XDG", head: "xdg" },
          { name: "dotfiles", title: "Move the shell config under XDG", head: "xdg-2" },
        ],
        [
          { name: "notes", title: "Retire the legacy exporter" },
          { name: "pierre-diffs" },
          { name: "electron-vite" },
          { name: "playground", title: "First pass at the parser" },
        ],
      );
      break;
    }
    case "open-failure": {
      const files = parsePatch(MULTI_STATUS_PATCH, "preview:open-failure");
      seedSession({
        diff: { phase: "loaded", loadId: 1, files },
        selectedFilePath: files[0]?.path ?? null,
      });
      seedSiblingTabs([{ name: "reviewer" }], []);
      useReviewStore.setState({
        openFailure: { code: "notARepo", path: "/Users/demo/Downloads/not-a-repo" },
      });
      break;
    }
    case "start-branches":
      seedStartScene("connected");
      seedBranchesScene(true);
      break;
    case "start-branches-nogh":
      seedStartScene("nogh");
      seedBranchesScene(true);
      break;
    case "start-branches-empty":
      seedStartScene("connected");
      seedBranchesScene(false);
      break;
    case "settings-branches":
      seedStartScene("connected");
      seedBranchesScene(true);
      useSettingsStore.getState().openDialog("branches");
      break;
    case "start-connected":
    case "start-quiet":
    case "start-nogh":
    case "start-signedout":
    case "start-first":
    case "start-unknown":
      seedStartScene(state.slice("start-".length) as StartScene);
      break;
    case "start-queue":
    case "start-queue-search":
      // gh signed in: the queue first in the scroller, in all three bands, a pull request with
      // three revisions, a long one, and the other reviews under it. The search scene is the
      // same, with a query typed by the shot (`preview-shots.mjs`'s `@selector|text`).
      seedQueueScene(loadedQueue());
      break;
    case "start-queue-paste": {
      // The queue's scene with GitHub's answer about a pull request it does not list, which the
      // shot pastes into the search (`@input|https://github.com/elsewhere/tool/pull/31`).
      seedQueueScene(loadedQueue());
      const pasted: PullRequest = {
        host: "github.com",
        owner: "elsewhere",
        repo: "tool",
        number: 31,
      };
      usePullRequestFactsStore.setState({
        facts: {
          [factsKey(pasted)]: {
            pr: pasted,
            info: {
              phase: "loaded",
              value: previewInfo({ title: "Speed up the tokenizer on long lines", author: "kim" }),
              fetchedAt: Date.now(),
            },
            activity: { phase: "idle" },
          },
        },
      });
      break;
    }
    case "start-queue-loading":
      // The first ask on its way: the heading and one quiet line, the list under it.
      seedQueueScene({ phase: "loading" });
      break;
    case "start-queue-failed":
      // GitHub refused gh's sign-in: one sentence, with the way to Settings.
      seedQueueScene({ phase: "failed", failure: { code: "unauthorized" } });
      break;
    case "start-queue-empty":
      // Nothing in the queue is the reader's to act on.
      seedQueueScene(loadedQueue({ items: [], total: 0 }));
      break;
    case "start-queue-copied":
    case "start-queue-no-history":
    case "start-queue-row-failed":
    case "start-queue-fetching": {
      // A row's action, as it came out: the prompt copied, the prompt copied naming no history
      // because the file could not be written, the fetch refused (the worktree holds the reader's
      // changes), or a fetch running, which every other row's button waits on.
      seedQueueScene(loadedQueue());
      const key = refetchKey(QUEUE_PRS.asked);
      if (state === "start-queue-copied" || state === "start-queue-no-history") {
        useReviewQueueStore.getState().setOutcome(QUEUE_LOGIN, key, {
          kind: "prompt",
          prompt: "…",
          onClipboard: true,
          historyNotice: state === "start-queue-no-history" ? HISTORY_NOT_WRITTEN : null,
          command: { kind: "none" },
        });
      } else if (state === "start-queue-row-failed") {
        useReviewQueueStore.getState().setOutcome(QUEUE_LOGIN, refetchKey(QUEUE_PRS.moved), {
          kind: "failed",
          failure: {
            code: "flow",
            failure: {
              code: "worktreeDirty",
              path: "/Users/demo/Library/Application Support/Reviewer/worktrees/acme/api-91",
              reason: "uncommitted",
            },
          },
        });
      } else {
        usePullRequestStore.setState({ refetch: { phase: "fetching", about: key } });
      }
      break;
    }
    case "no-sessions": {
      // The start screen proper: the guide already run, nothing open, a machine with a
      // history of reviews behind it. The prompt at the top, the banded list under it, and
      // more reviews than the page shows — so the handoff to the picker is visible too.
      useReviewStore.setState({ boot: "ready", sessions: {}, tabs: [], activeSessionId: null });
      useCliStore.setState({
        cli: { supported: true, installed: true, path: "/usr/local/bin/rvw", shadowedBy: null },
      });
      seedRecents(fixtureRecents(), 14);
      break;
    }
    case "start-first-run": {
      // The same screen on a machine that has never had a review on it: nothing to come
      // back to, so the list is the sentence that says so and the two other ways in.
      useReviewStore.setState({ boot: "ready", sessions: {}, tabs: [], activeSessionId: null });
      useCliStore.setState({
        cli: { supported: true, installed: true, path: "/usr/local/bin/rvw", shadowedBy: null },
      });
      seedRecents([]);
      break;
    }
    case "start-tab": {
      // The start screen as a *tab*, opened over a review that stays open behind it: the
      // strip carries both kinds of tab, and the start tab is the selected one.
      const files = parsePatch(MULTI_STATUS_PATCH, "preview:start-tab");
      seedSession({
        diff: { phase: "loaded", loadId: 1, files },
        selectedFilePath: files[0]?.path ?? null,
        comments: fixtureComments(),
        layers: fixtureLayers(),
        overview: fixtureOverview(),
        reviewOrigin: {
          repo: { path: "/preview/fixture", name: "fixture" },
          base: "main",
          head: "feature/brush-selection",
          patch: null,
          reviewedHead: null,
          pr: null,
        },
        reviewDiff: { kind: "refs", base: "main", head: "feature/brush-selection" },
      });
      seedSiblingTabs(
        [{ name: "reviewer", title: "Drop the env-var fallback from settings" }],
        [{ name: "web-app" }],
      );
      useReviewStore.getState().openStartTab();
      useCliStore.setState({
        cli: { supported: true, installed: true, path: "/usr/local/bin/rvw", shadowedBy: null },
      });
      seedRecents(fixtureRecents(), 14);
      break;
    }
    case "start-cli-missing": {
      // The standing "rvw is not installed" notice above the start screen: the heading starts
      // under the pill, never beneath it.
      useReviewStore.setState({ boot: "ready", sessions: {}, tabs: [], activeSessionId: null });
      useCliStore.setState({
        cli: { supported: true, installed: false, path: "/usr/local/bin/rvw", shadowedBy: null },
      });
      seedRecents(fixtureRecents(), 14);
      break;
    }
    case "cli-shadowed": {
      // Installed, and still unreachable: another launcher answers to `rvw` first.
      const files = parsePatch(MULTI_STATUS_PATCH, "preview:cli-shadowed");
      seedSession({
        diff: { phase: "loaded", loadId: 1, files },
        selectedFilePath: files[0]?.path ?? null,
      });
      useCliStore.setState({
        cli: {
          supported: true,
          installed: true,
          path: "/usr/local/bin/rvw",
          shadowedBy: "~/.local/bin/rvw",
        },
      });
      break;
    }
    case "cli-banner": {
      // The standing notice above a working session: the diff's first file header starts under
      // the pill, never beneath it.
      const files = parsePatch(MULTI_STATUS_PATCH, "preview:cli-banner");
      seedSession({
        diff: { phase: "loaded", loadId: 1, files },
        selectedFilePath: files[0]?.path ?? null,
        comments: fixtureComments(),
      });
      useCliStore.setState({
        cli: { supported: true, installed: false, path: "/usr/local/bin/rvw", shadowedBy: null },
      });
      break;
    }
    case "overview-pr-cli-shadowed": {
      // The standing notice above a pull request review's overview — the case that used to put
      // the pill over the pull request block's first line.
      seedPullRequestOverview(PREVIEW_PR, 0);
      useCliStore.setState({
        cli: {
          supported: true,
          installed: true,
          path: "/usr/local/bin/rvw",
          shadowedBy: "~/.local/bin/rvw",
        },
      });
      break;
    }
    case "settings": {
      // The settings sheet over the start screen, on the GitHub tab, gh signed in.
      seedPullRequestDialog("not-found");
      usePullRequestStore.setState({ open: false });
      useGitHubStore.setState({ status: { kind: "connected", login: "you" } });
      useSettingsStore.getState().openDialog("github");
      break;
    }
    case "pr-dialog":
      seedPullRequestDialog("prepared");
      break;
    case "pr-dialog-found":
      seedPullRequestDialog("found");
      break;
    case "pr-dialog-not-found":
      seedPullRequestDialog("not-found");
      break;
    case "pr-dialog-failure":
      seedPullRequestDialog("failure");
      break;
    case "pr-dialog-busy":
      seedPullRequestDialog("busy");
      break;
    case "settings-github-ready":
    case "settings-github-signed-out":
    case "settings-github-too-old":
    case "settings-github-missing":
    case "settings-github-exposed":
    case "settings-github-loading": {
      // Settings ▸ GitHub in each connection state, opened on its tab the way a "Settings ▸
      // GitHub" link opens it.
      seedPullRequestDialog("not-found");
      usePullRequestStore.setState({ open: false });
      useGitHubStore.setState({ status: SETTINGS_GITHUB_SCENES[state] ?? null });
      useSettingsStore.getState().openDialog("github");
      break;
    }
    case "overview-pr-facts-open":
    case "overview-pr-facts-draft":
    case "overview-pr-facts-merged":
    case "overview-pr-facts-fork":
    case "overview-pr-facts-long":
    case "overview-pr-facts-hidden":
    case "overview-pr-facts-unchecked":
      seedPullRequestFactsOverview(state);
      break;
    case "overview-pr-moved-ahead":
    case "overview-pr-moved-no-worktree":
    case "overview-pr-moved-force-pushed":
    case "overview-pr-moved-unreadable":
    case "overview-pr-moved-fetching":
    case "overview-pr-moved-refused":
    case "overview-pr-moved-fetched":
    case "overview-pr-moved-merged":
      seedPullRequestMovedOverview(state);
      break;
    case "overview-pr-activity-passing":
    case "overview-pr-activity-stack":
    case "overview-pr-activity-stack-long":
    case "overview-pr-activity-failing":
    case "overview-pr-activity-running":
    case "overview-pr-activity-changes":
    case "overview-pr-activity-no-reviewers":
    case "overview-pr-activity-threads":
    case "overview-pr-activity-description":
    case "overview-pr-activity-html":
    case "overview-pr-activity-withheld":
    case "overview-pr-activity-anonymous":
    case "overview-pr-activity-loading":
    case "overview-pr-activity-everything": {
      // What is happening on the pull request, under its name (`preview-activity.ts`).
      const scene = ACTIVITY_SCENES[state];
      if (scene !== undefined) {
        seedPullRequestActivityOverview(scene);
      }
      break;
    }
    case "comments-pr-gh":
      // Post through the reader's gh: no token held, gh signed in.
      seedPullRequestComments({ kind: "connected", login: "sam" });
      break;
    case "comments-pr-no-sign-in":
      // A comment for the author and nothing to post it with: the one line under Comments.
      seedPullRequestComments({ kind: "notInstalled" });
      break;
    case "pr-dialog-gh": {
      // The dialog as it opens while gh is signed in: no inbox, because the start screen's queue
      // is that list.
      seedPullRequestDialog("not-found");
      seedRecents(fixturePullRequestRecents(), 14);
      useGitHubStore.setState({
        status: { kind: "connected", login: "sam" },
      });
      usePullRequestStore.setState({
        input: "",
        target: null,
        checkout: { kind: "none" },
        info: { phase: "idle" },
      });
      break;
    }
    case "pr-dialog-reviewed": {
      // A pull request the reader already has a review of: Open existing review beside the fetch,
      // and the summary with GitHub's author and branches.
      seedPullRequestDialog("not-found");
      seedRecents(fixturePullRequestRecents(), 14);
      usePullRequestStore.setState({
        checkout: {
          kind: "found",
          checkout: {
            repo: { path: "/Users/you/code/widget", name: "widget" },
            remote: "upstream",
          },
          suggested: { name: "main", from: "remoteHead" },
        },
        info: { phase: "loaded", info: previewInfo({ headOwner: "sam", author: "sam" }) },
      });
      break;
    }
    case "settings-command-empty":
    case "settings-command-draft":
    case "settings-command-problems":
    case "settings-command-claude":
    case "settings-command-and":
    case "settings-command-stored-refused":
    case "settings-command-found-alias":
    case "settings-command-alias":
    case "settings-command-shell":
    case "settings-command-not-executable":
    case "settings-command-unsafe-path":
    case "settings-command-relative":
    case "settings-command-saved-found":
    case "settings-command-not-found":
    case "settings-command-exposed":
    case "settings-command-no-worktree":
    case "settings-command-examples":
    case "settings-command-values": {
      // "Start your agent with a command" in each of its states; the shots filter Settings to it
      // (`@input[type=search]|herdr`), or open its Examples menu or All values. `no-worktree` is
      // the preview before Review Pull Request… has made any worktree, so its paths start at
      // `…/Reviewer`.
      const scene = COMMAND_SCENES[state];
      if (scene !== undefined) {
        seedCommandSettings(scene, state !== "settings-command-no-worktree");
      }
      break;
    }
    case "queue-command-line":
    case "queue-run-running":
    case "queue-run-still-running":
    case "queue-run-finished":
    case "queue-run-failed":
    case "queue-run-not-found":
    case "queue-run-unsafe-path":
      // The queue with a command saved: the line under the heading, the glyphs, and a re-review
      // pressed on acme/api #91 in each state of its run.
      seedQueueRun(QUEUE_RUN_SCENES[state] ?? null);
      break;
    case "queue-command-not-found":
      // The queue with a saved command whose program the login shell last said it can't find.
      seedQueueRun(null, {
        ...COMMAND_SAVED,
        check: {
          kind: "notFound",
          program: "review-in-herdr",
          searched: true,
          shellMeaning: null,
          passedOver: null,
        },
      });
      break;
    case "overview-re-review-command":
      // The moved callout after a fetch, with a command saved: Re-review runs it.
      seedPullRequestMovedOverview("overview-pr-moved-fetched");
      useAgentCommandStore.setState({ status: COMMAND_SAVED });
      break;
    case "dialog-command-result":
      // Review Pull Request… after its fetch ran the command: the result, and the run under it.
      seedPullRequestDialog("prepared");
      useAgentCommandStore.setState({
        status: COMMAND_SAVED,
        runs: {
          [refetchKey(PREVIEW_PR)]: {
            ...commandRun({ kind: "running" }),
            target: { kind: "pullRequest", pullRequest: PREVIEW_PR },
          },
        },
      });
      break;
    default:
      if (!seedPostingScene(state) && !seedWatchScene(state)) {
        console.error(`Unknown preview state: ${state}`);
      }
  }
}
