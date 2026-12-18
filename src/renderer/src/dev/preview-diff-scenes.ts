import type { LogEntry } from "../../../shared/git";
import type { Comment } from "../../../shared/review";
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
import { NO_DISCARDS, withDiscard } from "../../../shared/comment-discard";
import { type SessionSlice } from "../stores/review";
import {
  HOUR_MS,
  SUBJECTS,
  fixtureEntries,
  fixtureComments,
  fixtureLayers,
  seedSession,
  type PreviewScene,
} from "./preview-fixtures";

const MANY_COMMENT_PATHS = [
  "src/renderer/src/components/CommentsPanel.tsx",
  "src/renderer/src/components/CommentThread.tsx",
  "src/renderer/src/lib/diff/comment-navigation.ts",
  "src/shared/review.ts",
  "README.md",
];

function manyFixtureComments(): Comment[] {
  const bodies: [file: string, startLine: number, endLine: number, body: string][] = [
    [
      "src/renderer/src/components/CommentsPanel.tsx",
      4,
      9,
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

function loadingScene(): void {
  seedSession({
    log: { phase: "loading" },
    branches: { phase: "loading" },
    brush: null,
    selection: null,
    commitSelection: null,
    diff: { phase: "loading" },
  });
}

function emptyScene(): void {
  seedSession({ diff: { phase: "empty" } });
}

function errorScene(): void {
  seedSession({ diff: { phase: "failed", failure: { code: "unknownRevision" } } });
}

function logErrorScene(): void {
  const failure = { code: "notARepo", path: "/preview/fixture" } as const;
  seedSession({
    log: { phase: "failed", failure },
    branches: { phase: "failed", failure },
    brush: null,
    selection: null,
    commitSelection: null,
    diff: { phase: "failed", failure },
  });
}

function brushScene(): void {
  const files = parsePatch(MULTI_STATUS_PATCH, "preview:brush");
  seedSession({
    brush: { anchor: 0, focus: 3 },
    diff: { phase: "loaded", loadId: 1, files },
    selectedFilePath: files[0]?.path ?? null,
  });
}

function branchesScene(): void {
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
}

function loadedScene(): void {
  const files = parsePatch(MULTI_STATUS_PATCH, "preview:loaded");
  seedSession({
    diff: { phase: "loaded", loadId: 1, files },
    selectedFilePath: files[0]?.path ?? null,
  });
}

function commentsScene(): void {
  const files = parsePatch(MULTI_STATUS_PATCH, "preview:comments");
  seedSession({
    diff: { phase: "loaded", loadId: 1, files },
    selectedFilePath: files[0]?.path ?? null,
    comments: fixtureComments(),
  });
}

function movedScene(): void {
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
}

function commentsResolvedScene(): void {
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
}

function commentsManyScene(): void {
  const files = parsePatch(buildPathsPatch(MANY_COMMENT_PATHS, 40), "preview:comments-many");
  const comments = manyFixtureComments();
  seedSession({
    diff: { phase: "loaded", loadId: 1, files },
    selectedFilePath: files[0]?.path ?? null,
    comments,
    activeCommentId: comments[6]?.id ?? null,
  });
}

function layersScene(): void {
  const files = parsePatch(MULTI_STATUS_PATCH, "preview:layers");
  seedSession({
    diff: { phase: "loaded", loadId: 1, files },
    selectedFilePath: files[0]?.path ?? null,
    comments: fixtureComments(),
    layers: fixtureLayers(),
  });
}

function layersManyScene(): void {
  const files = parsePatch(MULTI_STATUS_PATCH, "preview:layers-many");
  const extra = [
    "Tighten the retry",
    "Name the constants",
    "Split the loader",
    "Drop the shim",
    "Log the fallback",
    "Guard the cache",
  ];
  seedSession({
    diff: { phase: "loaded", loadId: 1, files },
    selectedFilePath: files[0]?.path ?? null,
    comments: fixtureComments(),
    layers: [
      ...fixtureLayers(),
      ...extra.map((label, index) => ({
        id: `layer-extra-${index}`,
        label,
        summary: label,
        ranges: [],
      })),
    ],
  });
}

function readingScene(): void {
  const files = parsePatch(MULTI_STATUS_PATCH, "preview:reading");
  seedSession({
    diff: { phase: "loaded", loadId: 1, files },
    selectedFilePath: files[0]?.path ?? null,
    comments: fixtureComments(),
    layers: fixtureLayers(),
    ...readFixture(files, ["added.txt", "notes.txt"]),
  });
}

function commitsManyScene(): void {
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
}

function reviewPickerScene(): void {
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
      first !== undefined && first.kind === "commit" && last !== undefined && last.kind === "commit"
        ? { kind: "commitRange", first: first.commit.sha, last: last.commit.sha }
        : null,
  });
}

function layersSoloScene(): void {
  const files = parsePatch(MULTI_STATUS_PATCH, "preview:layers-solo");
  seedSession({
    diff: { phase: "loaded", loadId: 1, files },
    selectedFilePath: files[0]?.path ?? null,
    comments: fixtureComments(),
    layers: fixtureLayers(),
    activeLayerId: "layer-greeting",
  });
}

function layersOutdatedScene(): void {
  const files = parsePatch(MULTI_STATUS_PATCH, "preview:layers-outdated");
  seedSession({
    diff: { phase: "loaded", loadId: 1, files },
    selectedFilePath: files[0]?.path ?? null,
    comments: fixtureComments(),
    layers: fixtureLayers(),
    activeLayerId: "layer-legacy",
  });
}

function manyScene(): void {
  const files = parsePatch(buildManyFilesPatch(24, 2000), "preview:many");
  seedSession({
    diff: { phase: "loaded", loadId: 1, files },
    selectedFilePath: files[0]?.path ?? null,
  });
}

function hugeScene(): void {
  const files = parsePatch(buildHugeAdditionPatch(100_000), "preview:huge");
  seedSession({
    diff: { phase: "loaded", loadId: 1, files },
    selectedFilePath: files[0]?.path ?? null,
  });
}

export const DIFF_SCENES: Readonly<Record<string, PreviewScene>> = {
  loading: loadingScene,
  empty: emptyScene,
  error: errorScene,
  "log-error": logErrorScene,
  brush: brushScene,
  branches: branchesScene,
  loaded: loadedScene,
  comments: commentsScene,
  moved: movedScene,
  "comments-resolved": commentsResolvedScene,
  "comments-many": commentsManyScene,
  layers: layersScene,
  "layers-many": layersManyScene,
  reading: readingScene,
  "commits-many": commitsManyScene,
  "review-picker": reviewPickerScene,
  "layers-solo": layersSoloScene,
  "layers-outdated": layersOutdatedScene,
  many: manyScene,
  huge: hugeScene,
};
