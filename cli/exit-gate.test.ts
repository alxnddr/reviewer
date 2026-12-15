import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  pinReview,
  ReviewArtifact,
  type ReviewAnchor,
  type ReviewComment,
  type ReviewLayerDraft,
  type ReviewOverview,
  type ReviewStamp,
} from "../src/shared/review";
import { importReviewFromPath, reviewOpenFromArgv } from "../src/main/review/guard";
import { loadReview } from "../src/shared/node/review-store/read";
import { PATCH_DIFF, REVIEW_JSON } from "../src/shared/review-files/names";
import { filesOfArtifact } from "../src/shared/review-files/write";
import { parsePatch } from "../src/shared/diff/patch";
import { NO_DISCARDS } from "../src/shared/comment-discard";
import { buildDiffItems, type DiffItemsInput } from "../src/shared/diff/comment-annotations";
import type { FileUniverse } from "../src/tools/review-coverage";
import { artifactDiff } from "./git";
import type { CheckReport } from "./commands/check";
import {
  draftFolderOf,
  installBundle,
  rvw,
  rvwWithPausedStdin,
  SPAWN_SUITE_TIMEOUT_MS,
  walkthroughRepo,
  writeSealedFolder,
  type ForeignRepo,
  type InstalledCli,
  type RvwResult,
} from "./fixtures";

vi.setConfig({ testTimeout: SPAWN_SUITE_TIMEOUT_MS, hookTimeout: SPAWN_SUITE_TIMEOUT_MS });

const ARTIFACT = "walkthrough.reviewer";

const ENGINE_LAYER: ReviewLayerDraft = {
  label: "Engine",
  summary: "Two entry points rewritten, far apart in the file",
  description: "Rewrites the [engine](src/engine.ts) entry points.",
  ranges: [
    { file: "src/engine.ts", side: "deletions", startLine: 2, endLine: 2 },
    { file: "src/engine.ts", side: "deletions", startLine: 18, endLine: 18 },
    { file: "src/engine.ts", side: "additions", startLine: 2, endLine: 2 },
    { file: "src/engine.ts", side: "additions", startLine: 18, endLine: 18 },
  ],
};
const UTIL_LAYER: ReviewLayerDraft = {
  label: "Util",
  summary: "The helper the engine leans on follows suit",
  ranges: [
    { file: "src/util.ts", side: "deletions", startLine: 2, endLine: 2 },
    { file: "src/util.ts", side: "additions", startLine: 2, endLine: 2 },
  ],
};
const CHANGELOG_LAYER: ReviewLayerDraft = {
  label: "Changelog",
  summary: "The change is announced",
  ranges: [{ file: "docs/CHANGELOG.md", side: "additions", startLine: 2, endLine: 3 }],
};

const COMMENTS: ReviewComment[] = [
  {
    file: "src/engine.ts",
    side: "additions",
    startLine: 2,
    endLine: 2,
    body: "why the first entry point moved",
  },
  {
    file: "src/util.ts",
    side: "additions",
    startLine: 2,
    endLine: 2,
    body: "why the helper had to follow",
  },
];

const MIS_ANCHOR: ReviewAnchor = {
  file: "src/engine.ts",
  side: "additions",
  startLine: 900,
  endLine: 901,
};
const MIS_ANCHOR_LOCATOR = "src/engine.ts additions 900-901";

type Draft = {
  overview?: ReviewOverview | undefined;
  comments?: ReviewComment[] | undefined;
  layers?: ReviewLayerDraft[] | undefined;
};

const GAP_DRAFT: Draft = { comments: COMMENTS, layers: [ENGINE_LAYER, UTIL_LAYER] };
const COMPLETE_DRAFT: Draft = {
  comments: COMMENTS,
  layers: [ENGINE_LAYER, UTIL_LAYER, CHANGELOG_LAYER],
};

let cli: InstalledCli;
let repo: ForeignRepo;

beforeAll(() => {
  cli = installBundle();
  repo = walkthroughRepo();
  expect(existsSync(cli.bundle)).toBe(true);
  expect(existsSync(join(cli.root, "node_modules"))).toBe(false);
  expect(existsSync(join(repo.path, "node_modules"))).toBe(false);
});

afterAll(() => {
  rmSync(cli.root, { recursive: true, force: true });
  rmSync(repo.path, { recursive: true, force: true });
});

function run(...args: readonly string[]): RvwResult {
  return rvw(cli, repo, args);
}

function range(): string[] {
  return ["--base", repo.base, "--head", repo.head];
}

function output(result: RvwResult): string {
  return `${result.stdout}${result.stderr}`;
}

function emitFolder(
  draft: Draft,
  ...args: readonly string[]
): { result: RvwResult; draft: string } {
  const folder = draftFolderOf(repo, draft);
  return { result: rvw(cli, repo, ["emit", folder, "--no-open", ...args]), draft: folder };
}

function emit(draft: Draft, ...args: readonly string[]): RvwResult {
  return emitFolder(draft, ...args).result;
}

function initDraft(draft: Draft, ...initArgs: readonly string[]): string {
  const root = join(repo.path, ".rvw", "review");
  rmSync(root, { recursive: true, force: true });
  const init = run("init", ...initArgs);
  expect(init.status, output(init)).toBe(0);
  const artifact = ReviewArtifact.parse({
    repo: repo.path,
    base: repo.base,
    head: repo.head,
    ...draft,
  });
  for (const [path, bytes] of filesOfArtifact(artifact)) {
    if (path !== REVIEW_JSON && path !== PATCH_DIFF) {
      mkdirSync(join(root, path, ".."), { recursive: true });
      writeFileSync(join(root, path), bytes);
    }
  }
  return root;
}

function universe(): FileUniverse[] {
  const result = run("diff", ...range(), "--json");
  expect(result.status, output(result)).toBe(0);
  return JSON.parse(result.stdout) as FileUniverse[];
}

function emitComplete(out: string): void {
  rmSync(join(repo.path, out), { recursive: true, force: true });
  const result = emit(COMPLETE_DRAFT, "--out", out);
  expect(result.status, output(result)).toBe(0);
  expect(existsSync(join(repo.path, out))).toBe(true);
}

async function readArtifact(out: string): Promise<ReviewArtifact> {
  const loaded = await loadReview(join(repo.path, out), "strict");
  if (!loaded.ok) {
    throw new Error(`${out} did not load: ${loaded.code}`);
  }
  return loaded.artifact;
}

function withinUniverse(files: readonly FileUniverse[], anchor: ReviewAnchor): boolean {
  const file = files.find((candidate) => candidate.file === anchor.file);
  if (file === undefined || !file.coverable) {
    return false;
  }
  return file.spans.some(
    (span) =>
      span.side === anchor.side &&
      span.startLine <= anchor.startLine &&
      anchor.endLine <= span.endLine,
  );
}

function stamp(): ReviewStamp {
  let n = 0;
  return { newId: () => `id-${(n += 1)}` };
}

const PLAIN: Omit<DiffItemsInput, "files" | "comments" | "frozen"> = {
  ui: { editing: null, draft: null },
  diffStyle: "unified",
  collapsedPaths: new Set(),
  discards: NO_DISCARDS,
  movedBlocks: [],
};

type PlacedAnnotation = { lineNumber: number; outdated: boolean };

function annotationFor(items: ReturnType<typeof buildDiffItems>, file: string): PlacedAnnotation {
  const annotation = items.find((item) => item.id === file)?.annotations?.[0];
  if (annotation === undefined || annotation.metadata.kind !== "comment") {
    throw new Error(`no comment annotation for ${file}`);
  }
  return { lineNumber: annotation.lineNumber, outdated: annotation.metadata.outdated };
}

describe("exit gate: the agent's toolchain, end to end in a foreign repo", () => {
  it("authored anchors are read from the printed universe, not guessed", () => {
    const files = universe();

    expect(files.map((file) => file.file)).toEqual([
      "assets/logo.png",
      "docs/CHANGELOG.md",
      "src/engine.ts",
      "src/new-name.ts",
      "src/util.ts",
    ]);
    expect(files.find((file) => file.file === "src/engine.ts")).toEqual({
      file: "src/engine.ts",
      status: "modified",
      coverable: true,
      spans: [
        { side: "deletions", startLine: 2, endLine: 2 },
        { side: "deletions", startLine: 18, endLine: 18 },
        { side: "additions", startLine: 2, endLine: 2 },
        { side: "additions", startLine: 18, endLine: 18 },
      ],
      hunks: [
        { side: "deletions", startLine: 1, endLine: 5 },
        { side: "deletions", startLine: 15, endLine: 20 },
        { side: "additions", startLine: 1, endLine: 5 },
        { side: "additions", startLine: 15, endLine: 20 },
      ],
    });

    const authored: ReviewAnchor[] = [
      ...COMMENTS,
      ...(COMPLETE_DRAFT.layers ?? []).flatMap((layer) => layer.ranges ?? []),
    ];
    for (const anchor of authored) {
      expect(withinUniverse(files, anchor), `${anchor.file} ${anchor.side}`).toBe(true);
    }
    expect(withinUniverse(files, MIS_ANCHOR)).toBe(false);
  });

  it("prints the same diff the gate judges against, so nothing has to be reproduced by hand", async () => {
    const printed = run("diff", ...range());
    expect(printed.status, output(printed)).toBe(0);

    emitComplete(ARTIFACT);
    const gated = artifactDiff(process.env, await readArtifact(ARTIFACT));
    if (!gated.ok) throw new Error(gated.message);
    expect(printed.stdout).toBe(gated.patch);
  });

  it("reports the binary and the pure rename non-coverable, never as a gap to close", () => {
    const files = universe();
    expect(files.find((file) => file.file === "assets/logo.png")).toEqual({
      file: "assets/logo.png",
      status: "modified",
      coverable: false,
      reason: "binary",
      hunks: [],
    });
    expect(files.find((file) => file.file === "src/new-name.ts")).toEqual({
      file: "src/new-name.ts",
      status: "renamed",
      coverable: false,
      reason: "pureRename",
      hunks: [],
    });

    const out = "gap.reviewer";
    expect(emit(GAP_DRAFT, "--out", out).status).toBe(0);
    const scored = run("check", out, "--coverage", "--json");
    expect(scored.status, output(scored)).toBe(0);
    const report = JSON.parse(scored.stdout) as Extract<CheckReport, { stage: "coverage" }>;

    expect(report.coverage.files).toContainEqual({
      file: "assets/logo.png",
      status: "nonCoverable",
      reason: "binary",
    });
    expect(report.coverage.files).toContainEqual({
      file: "src/new-name.ts",
      status: "nonCoverable",
      reason: "pureRename",
    });
    expect(report.coverage.headline.coverableChangedLines).toBe(8);
    for (const span of report.coverage.uncoveredSpans) {
      expect(span.file).not.toBe("assets/logo.png");
      expect(span.file).not.toBe("src/new-name.ts");
    }
  });

  it("runs the whole authoring loop: draft → gap → layer → complete → ready", async () => {
    const files = universe();
    expect(files.length).toBe(5);

    const gapOut = "loop.gap.reviewer";
    const emitted = emit(GAP_DRAFT, "--out", gapOut);
    expect(emitted.status, output(emitted)).toBe(0);
    expect(existsSync(join(repo.path, gapOut))).toBe(true);

    const advisory = run("check", gapOut, "--coverage");
    expect(advisory.status, output(advisory)).toBe(0);
    expect(advisory.stdout).toContain("uncovered      docs/CHANGELOG.md");
    expect(advisory.stdout).toContain("coverage 75% (6/8 changed lines)");
    expect(advisory.stdout).not.toContain("uncovered spans:");
    expect(advisory.stderr).toContain("warning: a coverable changed line is in no layer");

    const gated = run("check", gapOut, "--require-complete");
    expect(gated.status, output(gated)).toBe(1);
    expect(gated.stdout).toContain("uncovered      docs/CHANGELOG.md");
    expect(gated.stdout).not.toContain("ready to hand over");
    const gapReport = JSON.parse(run("check", gapOut, "--coverage", "--json").stdout) as Extract<
      CheckReport,
      { stage: "coverage" }
    >;
    expect(gapReport.coverage.uncoveredSpans).toEqual([
      { file: "docs/CHANGELOG.md", side: "additions", startLine: 2, endLine: 3 },
    ]);

    emitComplete(ARTIFACT);
    const checked = run("check", ARTIFACT, "--require-complete");
    expect(checked.status, output(checked)).toBe(0);
    expect(checked.stdout).toContain("valid — every anchor places, every link resolves");
    expect(checked.stdout).toContain("coverage 100% (8/8 changed lines)");
    expect(checked.stdout).toContain("ready to hand over");

    expect(await readArtifact(ARTIFACT)).toMatchObject({
      repo: repo.path,
      base: repo.base,
      head: repo.head,
    });
  });

  it("presents a comments-only review — layers are the product, not the price of entry", async () => {
    const out = "comments-only.reviewer";
    const emitted = emit({ comments: COMMENTS }, "--out", out);
    expect(emitted.status, output(emitted)).toBe(0);
    expect((await readArtifact(out)).layers).toEqual([]);

    const checked = run("check", out, "--coverage");
    expect(checked.status, output(checked)).toBe(0);
    expect(checked.stderr).toBe("");
  });

  it("works out the range when the agent names none of it", async () => {
    const out = "defaulted.reviewer";
    const overview = { title: "Two entry points move", body: "The helper follows them." };
    const draft = initDraft({ ...COMPLETE_DRAFT, overview }, "--base", repo.base);
    const emitted = run("emit", "--no-open", "--out", out, "--json");
    rmSync(draft, { recursive: true });
    expect(emitted.status, output(emitted)).toBe(0);
    expect(JSON.parse(emitted.stdout)).toMatchObject({
      ok: true,
      repo: repo.path,
      base: repo.base,
      head: "main",
      opened: false,
    });
    expect((await readArtifact(out)).head).toBe("main");
  });

  it("refuses a mis-anchored draft at emit — exit 1, exact locator, nothing written", () => {
    const out = "mis-anchored.reviewer";
    const { result, draft } = emitFolder(
      {
        comments: [{ ...MIS_ANCHOR, body: "a line number nobody read" }],
        layers: COMPLETE_DRAFT.layers,
      },
      "--out",
      out,
    );
    expect(result.status, output(result)).toBe(1);
    expect(result.stderr).toContain("nothing written");
    expect(result.stderr).toContain(
      `comment anchor does not place in the diff: ${MIS_ANCHOR_LOCATOR}`,
    );
    expect(result.stderr).toContain(`draft ${draft} refused`);
    expect(result.stderr).not.toContain(out);
    expect(existsSync(join(repo.path, out))).toBe(false);
  });

  it("reads a 2 MB body to its end from a writer that pauses mid-text — exit 0, every byte", async () => {
    const draft = initDraft({}, "--base", repo.base, "--head", repo.head);
    const line = "x".repeat(200);
    const body = Array.from({ length: Math.ceil(2_000_000 / (line.length + 1)) }, () => line).join(
      "\n",
    );
    const result = await rvwWithPausedStdin(
      cli,
      repo,
      ["add", "finding", "src/util.ts:2", "-s", "minor", "-t", "nit"],
      { stdin: body, pauseMs: 500 },
    );
    const findings = join(draft, "findings");
    const written = existsSync(findings)
      ? readdirSync(findings).map((name) => readFileSync(join(findings, name), "utf8"))
      : [];
    rmSync(draft, { recursive: true });
    expect(result.status, output(result)).toBe(0);
    expect(written).toHaveLength(1);
    expect(written[0]?.endsWith(`---\n${body}\n`)).toBe(true);
  });

  it("catches a mis-anchor on the wire: check refuses with the locator and scores nothing", async () => {
    emitComplete(ARTIFACT);
    const artifact = await readArtifact(ARTIFACT);
    const tampered: ReviewArtifact = {
      ...artifact,
      comments: artifact.comments.map((comment) =>
        comment.file === MIS_ANCHOR.file ? { ...comment, ...MIS_ANCHOR } : comment,
      ),
    };
    const path = "tampered.reviewer";
    writeSealedFolder(join(repo.path, path), tampered);

    const checked = run("check", path);
    expect(checked.status, output(checked)).toBe(1);
    expect(checked.stderr).toContain(
      `comment anchor does not place in the diff: ${MIS_ANCHOR_LOCATOR}`,
    );

    const asJson = run("check", path, "--coverage", "--json");
    expect(asJson.status, output(asJson)).toBe(1);
    const report = JSON.parse(asJson.stdout) as CheckReport;
    expect(report.ok).toBe(false);
    expect(report.stage).toBe("validate");
    expect(report).not.toHaveProperty("coverage");
    expect(run("check", path).stdout).not.toContain("ready to hand over");
  });

  it.each([ARTIFACT, "walkthrough.reviewer.zip"])(
    "opens %s in Reviewer with zero manual fixing: every comment on its authored line",
    async (out) => {
      emitComplete(out);

      const request = reviewOpenFromArgv(["electron", ".", out], repo.path);
      expect(request).toEqual({ path: join(repo.path, out), repo: null });
      if (request === null) return;
      const path = request.path;

      const opened = await importReviewFromPath(path, stamp());
      expect(opened.ok).toBe(true);
      if (!opened.ok) return;
      const review = opened.review;

      const pin = pinReview(review, { kind: "live", repo: review.repo });
      expect(pin.ok && pin.reviewDiff.kind).toBe("refs");
      expect(review.patch).toBeNull();
      expect(review.digest).toBe("matches");

      const captured = artifactDiff(process.env, await readArtifact(out));
      if (!captured.ok) throw new Error(captured.message);
      const files = parsePatch(captured.patch, "m6-exit-gate");

      const derived = buildDiffItems({ ...PLAIN, files, comments: review.comments, frozen: false });
      expect(annotationFor(derived, "src/engine.ts")).toEqual({ lineNumber: 2, outdated: false });
      expect(annotationFor(derived, "src/util.ts")).toEqual({ lineNumber: 2, outdated: false });

      expect(review.layers.map((layer) => layer.label)).toEqual(["Engine", "Util", "Changelog"]);
    },
  );

  it("opens a review emitted with --pr, and keeps the pull request it names", async () => {
    const out = "pull-request.reviewer";
    const result = emit(
      COMPLETE_DRAFT,
      "--out",
      out,
      "--pr",
      "https://github.com/acme/widgets/pull/42",
    );
    expect(result.status, output(result)).toBe(0);

    const opened = await importReviewFromPath(join(repo.path, out), stamp());
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;
    expect(opened.review.pr).toEqual({
      host: "github.com",
      owner: "acme",
      repo: "widgets",
      number: 42,
    });
  });
});
