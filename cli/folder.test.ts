import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { draftLine } from "./commands/emit";
import { loadReview } from "../src/shared/node/review-store/read";
import type { ReviewKind } from "../src/shared/review-kind";
import { DRAFT_EXCLUDE } from "./draft";
import {
  deprecationLines,
  FIXTURE_ENV,
  fixtureGit,
  minimalRepo,
  runCli,
  SPAWN_SUITE_TIMEOUT_MS,
  type CliResult,
  type ForeignRepo,
} from "./fixtures";

// The folder form end to end, in process, against real temp repositories: `rvw init` writes a
// draft in the checkout, `check` and `emit` read it with no flags and hold it to its pins, a
// problem is printed at the file and line it sits on, `emit` writes a sealed folder (or a zip, or a
// deprecated JSON), and `unpack` / `pack` move a review between its forms. Every run's home is a
// temp directory, so nothing here touches the real `~/.rvw`.

vi.setConfig({ testTimeout: SPAWN_SUITE_TIMEOUT_MS });

/** A minimal repo and a run of `rvw` standing in it, with `RVW_HOME` in a temp dir. */
type Bench = {
  readonly repo: ForeignRepo;
  readonly home: string;
  readonly draft: string;
  readonly reviews: string;
  run(args: readonly string[], stdin?: string): Promise<CliResult>;
};

function bench(): Bench {
  const repo = minimalRepo();
  const home = realpathSync(mkdtempSync(join(tmpdir(), "rvw-home-")));
  return {
    repo,
    home,
    draft: join(repo.path, ".rvw", "review"),
    reviews: join(home, "reviews"),
    run: (args, stdin) =>
      runCli(args, {
        cwd: repo.path,
        home,
        env: { ...FIXTURE_ENV, RVW_HOME: home },
        ...(stdin === undefined ? {} : { readStdin: () => ({ ok: true, bytes: stdin }) }),
      }),
  };
}

function put(root: string, path: string, text: string): void {
  const file = join(root, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
}

/** `minimalRepo`'s change: line 2 rewritten, line 4 added, so `a.txt:2-4` is the new side's hunk. */
const OVERVIEW =
  "---\ntitle: Capitalise two\nverdict: ready\n---\nTwo is shouted now, and four is new.\n";
const FINDING = "---\nat: a.txt:4\nseverity: minor\ntag: nit\n---\nFour has no trailing context.\n";
const LAYER =
  "---\nlabel: The text\nranges: |\n  a.txt:1-4\n  a.txt:2@deletions\n---\nThe one file.\n";

/** A draft that passes: `rvw init` plus an overview, one finding and one layer. */
async function writtenDraft(): Promise<Bench> {
  const b = bench();
  const init = await b.run(["init", "--base", b.repo.base]);
  expect(init.code).toBe(0);
  put(b.draft, "review.md", OVERVIEW);
  put(b.draft, "findings/010-four.md", FINDING);
  put(b.draft, "layers/010-text.md", LAYER);
  return b;
}

function onlyEntry(dir: string): string {
  const entries = readdirSync(dir);
  expect(entries).toHaveLength(1);
  return join(dir, entries[0] ?? "");
}

describe("rvw init", () => {
  it("writes the draft's refs and pins, an overview stub, and /.rvw/ in info/exclude once", async () => {
    const b = bench();
    const first = await b.run(["init", "--base", b.repo.base, "--json"]);
    expect(first.code).toBe(0);
    expect(JSON.parse(readFileSync(join(b.draft, "review.json"), "utf8"))).toEqual({
      format: 2,
      repo: b.repo.path,
      base: b.repo.base,
      head: "main",
      pinned: { base: b.repo.base, head: b.repo.head },
    });
    expect(readFileSync(join(b.draft, "review.md"), "utf8")).toBe("---\ntitle:\n---\n");
    expect(JSON.parse(first.stdout)).toMatchObject({ draft: b.draft, excluded: true });

    rmSync(b.draft, { recursive: true });
    const again = await b.run(["init", "--base", b.repo.base, "--json"]);
    expect(JSON.parse(again.stdout)).toMatchObject({ excluded: false });
    const exclude = readFileSync(join(b.repo.path, ".git", "info", "exclude"), "utf8");
    expect(exclude.split("\n").filter((line) => line === DRAFT_EXCLUDE)).toHaveLength(1);
    expect(fixtureGit(b.repo.path, "status", "--porcelain")).toBe("");
  });

  it("--layers files names every changed file whole in layers/999-unsorted.md", async () => {
    const b = bench();
    expect((await b.run(["init", "--base", b.repo.base, "--layers", "files"])).code).toBe(0);
    expect(readFileSync(join(b.draft, "layers", "999-unsorted.md"), "utf8")).toBe(
      "---\nlabel: Unsorted\nranges: |\n  a.txt\n---\n",
    );
  });

  it("refuses a draft that is already there", async () => {
    const b = bench();
    await b.run(["init", "--base", b.repo.base]);
    const second = await b.run(["init", "--json"]);
    expect(second.code).toBe(2);
    expect(JSON.parse(second.stdout)).toMatchObject({ ok: false, error: { code: "draftExists" } });
  });

  it("--repin moves only the pins to where the refs are now", async () => {
    const b = await writtenDraft();
    put(b.repo.path, "a.txt", "one\nTWO\nthree\nfour\nfive\n");
    fixtureGit(b.repo.path, "commit", "-qam", "five");
    const tip = fixtureGit(b.repo.path, "rev-parse", "HEAD").trim();
    const before = readFileSync(join(b.draft, "findings", "010-four.md"), "utf8");

    const moved = await b.run(["check", "--json"]);
    expect(moved.code).toBe(2);
    expect(JSON.parse(moved.stdout)).toMatchObject({ error: { code: "pinMoved" } });

    expect((await b.run(["init", "--repin"])).code).toBe(0);
    expect(JSON.parse(readFileSync(join(b.draft, "review.json"), "utf8"))).toMatchObject({
      base: b.repo.base,
      head: "main",
      pinned: { base: b.repo.base, head: tip },
    });
    expect(readFileSync(join(b.draft, "findings", "010-four.md"), "utf8")).toBe(before);
    expect((await b.run(["check"])).code).toBe(0);
  });

  it("refuses --repin with --pr or --layers, which are for a new draft", async () => {
    const b = bench();
    for (const flag of [
      ["--pr", "1"],
      ["--layers", "files"],
    ]) {
      const run = await b.run(["init", "--repin", ...flag, "--json"]);
      expect(run.code).toBe(2);
      expect(JSON.parse(run.stdout)).toMatchObject({ error: { code: "flagConflict" } });
    }
  });

  it("--repin --head <the pinned commit> keeps a draft whose head branch was deleted", async () => {
    const b = bench();
    fixtureGit(b.repo.path, "branch", "topic", b.repo.head);
    expect((await b.run(["init", "--base", b.repo.base, "--head", "topic"])).code).toBe(0);
    put(b.draft, "review.md", OVERVIEW);
    put(b.draft, "findings/010-four.md", FINDING);
    fixtureGit(b.repo.path, "branch", "-D", "topic");

    const gone = await b.run(["check"]);
    expect(gone.code).toBe(2);
    expect(gone.stderr).toContain(
      `topic no longer resolves — rvw init --repin --head ${b.repo.head} keeps reviewing the pinned commit, or --repin --head <ref> moves the draft onto another ref; its files are kept either way`,
    );
    expect((await b.run(["init", "--repin", "--head", b.repo.head])).code).toBe(0);
    expect(JSON.parse(readFileSync(join(b.draft, "review.json"), "utf8"))).toMatchObject({
      head: b.repo.head,
      pinned: { base: b.repo.base, head: b.repo.head },
    });
    expect(readFileSync(join(b.draft, "findings", "010-four.md"), "utf8")).toBe(FINDING);
    expect((await b.run(["check"])).code).toBe(0);
  });

  it("in a linked worktree writes the draft there and the exclude line in the common git dir", async () => {
    const b = bench();
    const worktree = join(realpathSync(mkdtempSync(join(tmpdir(), "rvw-wt-"))), "wt");
    fixtureGit(b.repo.path, "worktree", "add", "-q", "-b", "side", worktree, b.repo.head);
    const run = await runCli(["init", "--base", b.repo.base], {
      cwd: worktree,
      home: b.home,
      env: { ...FIXTURE_ENV, RVW_HOME: b.home },
    });
    expect(run.code).toBe(0);
    expect(existsSync(join(worktree, ".rvw", "review", "review.json"))).toBe(true);
    const exclude = readFileSync(join(b.repo.path, ".git", "info", "exclude"), "utf8");
    expect(exclude).toContain(`${DRAFT_EXCLUDE}\n`);
    expect(fixtureGit(worktree, "status", "--porcelain")).toBe("");
  });
});

describe("rvw check on a draft", () => {
  it("with no path reads .rvw/review/, says the overview is not written yet, and reports coverage anyway", async () => {
    const b = bench();
    await b.run(["init", "--base", b.repo.base]);
    const run = await b.run(["check"]);
    expect(run.code).toBe(1);
    expect(run.stderr).toBe(
      `${b.draft}: 1 problem(s) — not ready\nreview.md:1:1 noOverview no overview yet — write it last: rvw add overview --title 'The change in one line' < overview.md\n`,
    );
    expect(run.stdout).toContain(
      `${b.draft}: everything else is valid — every anchor places, every link resolves\n`,
    );
    expect(run.stdout).toContain("uncovered, as ranges to paste under a layer's `ranges: |`:\n");
    const json = await b.run(["check", "--json"]);
    expect(JSON.parse(json.stdout)).toMatchObject({
      ok: false,
      stage: "overview",
      located: [{ file: "review.md", line: 1, column: 1, kind: "noOverview" }],
      complete: false,
    });
    const dryRun = await b.run(["emit", "--no-open", "--dry-run"]);
    expect(dryRun.code).toBe(1);
    expect(dryRun.stderr).toContain("review.md:1:1 noOverview no overview yet");
  });

  it("passes a draft that places", async () => {
    const b = await writtenDraft();
    const run = await b.run(["check"]);
    expect(run).toEqual({
      code: 0,
      stdout: `${b.draft}: valid — every anchor places, every link resolves\noverview prose: 8 words (aim 100–250; warns past 400)\n`,
      stderr: "",
    });
  });

  it("locates each problem at the file and line where its text sits", async () => {
    const b = await writtenDraft();
    // A place with no lines: the folder's own problem, at the `at:` line.
    put(b.draft, "findings/020-whole.md", "---\nat: a.txt\n---\nNo lines.\n");
    const first = await b.run(["check"]);
    expect(first.stderr).toContain(
      'findings/020-whole.md:2:1 badPlace "a.txt" is not a place; it reads path:12-30, or path:12-30@deletions for the old side\n',
    );
    rmSync(join(b.draft, "findings", "020-whole.md"));

    // The gate's problems: a range that does not place (the line of its item), a link in a finding's
    // postable to a file not at the head (where the link's target starts), and a tag in a layer description (the
    // tag's own line and column, counted from the file's first line).
    put(
      b.draft,
      "layers/020-more.md",
      "---\nlabel: More\nranges: |\n  a.txt:2-4\n  a.txt:40-41\n---\nFirst line.\nSee <Bogus /> here.\n",
    );
    put(b.draft, "findings/010-four.postable.md", "Please look at [this](nope.ts:3).\n");
    const run = await b.run(["check"]);
    expect(run.code).toBe(1);
    const lines = run.stderr.split("\n");
    expect(lines[0]).toBe(`${b.draft}: 3 problem(s) — not ready`);
    expect(lines.slice(1, 4).map((line) => line.split(" ").slice(0, 2).join(" "))).toEqual([
      "findings/010-four.postable.md:1:23 referenceNotAtHead",
      "layers/020-more.md:5:1 layerRangeOutdated",
      "layers/020-more.md:8:5 documentTag",
    ]);
  });

  it("under --json reports the located problems beside the gate's own", async () => {
    const b = await writtenDraft();
    put(b.draft, "findings/010-four.md", FINDING.replace("a.txt:4", "a.txt:9"));
    const run = await b.run(["check", "--json"]);
    expect(run.code).toBe(1);
    const report = JSON.parse(run.stdout);
    expect(report.problems.map((problem: { kind: string }) => problem.kind)).toEqual([
      "commentAnchorOutdated",
    ]);
    expect(report.located).toEqual([
      {
        file: "findings/010-four.md",
        line: 2,
        column: 1,
        kind: "commentAnchorOutdated",
        message:
          "comment anchor does not place in the diff: a.txt additions 9-9 — it must sit inside one hunk; nearest on that side: 1-4; did you mean `a.txt:1-4` (hunk extent)",
      },
    ]);
  });
});

/** Emits the bench's draft in `kind` and returns the path written. */
async function emitted(b: Bench, kind: ReviewKind): Promise<string> {
  const run = await b.run(["emit", "--no-open", "--format", kind]);
  expect(run.code).toBe(0);
  return onlyEntry(b.reviews);
}

describe("rvw emit from the draft folder", () => {
  it("refuses an --out inside the draft, and unpack an --out inside a review folder, writing nothing", async () => {
    const b = await writtenDraft();
    const inside = join(b.draft, "inner.reviewer");
    for (const args of [
      ["emit", "--no-open", "--out", inside],
      ["emit", "--no-open", "--dry-run", "--out", inside],
    ]) {
      const run = await b.run(args);
      expect(run.code).toBe(2);
      expect(run.stderr).toContain(`--out ${inside} is inside the review folder ${b.draft}`);
    }
    expect(existsSync(inside)).toBe(false);
    const zip = await emitted(b, "zip");
    const unpacked = await b.run(["unpack", zip, "--out", join(b.draft, "layers", "x.reviewer")]);
    expect(unpacked.code).toBe(2);
    expect(unpacked.stderr).toContain(`is inside the review folder ${b.draft}`);
    expect((await b.run(["check"])).code).toBe(0);
  });

  it("refuses an --out that reaches a review folder through a symbolic link, and pack's inside its own folder", async () => {
    const b = await writtenDraft();
    const link = join(b.home, "to-draft");
    symlinkSync(b.draft, link);
    const through = join(link, "y.reviewer");
    const emit = await b.run(["emit", "--no-open", "--out", through]);
    expect(emit.code).toBe(2);
    expect(emit.stderr).toContain(`--out ${through} is inside the review folder ${b.draft}`);
    expect((await b.run(["check"])).code).toBe(0);

    const folder = await emitted(b, "folder");
    const zip = join(folder, "x.reviewer.zip");
    const pack = await b.run(["pack", folder, "--out", zip]);
    expect(pack.code).toBe(2);
    expect(pack.stderr).toContain(`is inside the review folder ${folder}`);
    expect(existsSync(zip)).toBe(false);
    expect((await b.run(["check", folder])).code).toBe(0);
  });

  it("writes a sealed .reviewer folder in the managed dir by default", async () => {
    const b = await writtenDraft();
    const run = await b.run(["emit", "--no-open", "--json"]);
    expect(run.code).toBe(0);
    const out = onlyEntry(b.reviews);
    expect(out.endsWith(".reviewer")).toBe(true);
    expect(JSON.parse(run.stdout)).toMatchObject({ ok: true, out, kind: "folder", warnings: [] });
    const loaded = await loadReview(out, "strict");
    expect(loaded).toMatchObject({
      ok: true,
      kind: "folder",
      digest: "matches",
      artifact: { base: b.repo.base, head: "main", reviewedHead: b.repo.head },
    });
  });

  it("--zip writes one .reviewer.zip", async () => {
    const b = await writtenDraft();
    expect((await b.run(["emit", "--no-open", "--zip"])).code).toBe(0);
    const out = onlyEntry(b.reviews);
    expect(out.endsWith(".reviewer.zip")).toBe(true);
    expect(await loadReview(out, "strict")).toMatchObject({ ok: true, digest: "matches" });
  });

  it("--format json still writes a .reviewer.json, and says it is deprecated", async () => {
    const b = await writtenDraft();
    const run = await b.run(["emit", "--no-open", "--format", "json"]);
    expect(run.code).toBe(0);
    expect(onlyEntry(b.reviews).endsWith(".reviewer.json")).toBe(true);
    expect(run.stderr).toBe(`${deprecationLines("jsonOutput")}${draftLine(b.draft)}\n`);
  });

  it("--dry-run gates the draft and writes nothing", async () => {
    const b = await writtenDraft();
    const run = await b.run(["emit", "--dry-run", "--json"]);
    expect(run.code).toBe(0);
    expect(JSON.parse(run.stdout)).toMatchObject({ ok: true, out: null, dryRun: true });
    expect(existsSync(b.reviews)).toBe(false);
  });

  it("refuses a draft whose ref moved off its pin", async () => {
    const b = await writtenDraft();
    put(b.repo.path, "a.txt", "moved\n");
    fixtureGit(b.repo.path, "commit", "-qam", "moved");
    const run = await b.run(["emit", "--no-open", "--json"]);
    expect(run.code).toBe(2);
    expect(JSON.parse(run.stdout)).toMatchObject({ error: { code: "pinMoved" } });
    expect(existsSync(b.reviews)).toBe(false);
  });

  it("refuses an existing --out rather than replacing it", async () => {
    const b = await writtenDraft();
    const out = join(b.home, "taken.reviewer");
    mkdirSync(out);
    const run = await b.run(["emit", "--no-open", "--out", out, "--json"]);
    expect(run.code).toBe(2);
    expect(JSON.parse(run.stdout)).toMatchObject({ error: { code: "outExists" } });
  });
});

describe("rvw emit's deprecated JSON forms", () => {
  const draft = JSON.stringify({
    overview: { title: "Capitalise two" },
    comments: [{ file: "a.txt", side: "additions", startLine: 4, endLine: 4, body: "New." }],
  });

  it("a JSON draft on stdin writes the folder and warns, under --json as a warning", async () => {
    const b = bench();
    const body = join(b.home, "overview.md");
    writeFileSync(body, "The body.\n");
    const run = await b.run(
      ["emit", "--no-open", "--base", b.repo.base, "--body", body, "--json"],
      draft,
    );
    expect(run.code).toBe(0);
    expect(JSON.parse(run.stdout).warnings).toEqual([
      { kind: "deprecated", use: "jsonDraft" },
      { kind: "deprecated", use: "bodyFlag" },
    ]);
    expect(onlyEntry(b.reviews).endsWith(".reviewer")).toBe(true);
  });

  it("a JSON draft carries because and about into the review, and refuses a misspelt one", async () => {
    const b = bench();
    const overview = {
      title: "Capitalise two",
      body: "The body.",
      verdict: "ready",
      because: "Nothing here stops it.",
      about: "Two is shouted now.",
    };
    const keyed = JSON.stringify({ ...JSON.parse(draft), overview });
    const run = await b.run(
      ["emit", "--no-open", "--base", b.repo.base, "--format", "json"],
      keyed,
    );
    expect(run.code).toBe(0);
    const out = onlyEntry(b.reviews);
    expect(JSON.parse(readFileSync(out, "utf8")).overview).toEqual(overview);
    const misspelt = JSON.stringify({
      ...JSON.parse(draft),
      overview: { title: "T", body: "B.", becuase: "typo" },
    });
    const refused = await b.run(["emit", "--no-open", "--base", b.repo.base, "--json"], misspelt);
    expect(refused.code).toBe(1);
    expect(JSON.parse(refused.stdout).problems).toEqual([
      expect.objectContaining({ kind: "schema", path: "overview.becuase" }),
    ]);
  });

  it("says the deprecation on a refused run too, above the problems", async () => {
    const b = bench();
    const bad = JSON.stringify({
      comments: [{ file: "a.txt", side: "additions", startLine: 9, endLine: 9, body: "Off." }],
    });
    const run = await b.run(["emit", "--no-open", "--base", b.repo.base], bad);
    expect(run.code).toBe(1);
    expect(run.stderr.split("\n").slice(0, 2)).toEqual([
      "warning: a JSON draft is deprecated — run rvw init and write the review as files under .rvw/review/, which rvw check and rvw emit read with no flags",
      "draft stdin refused: 1 problem(s) — nothing written",
    ]);
  });
});

describe("rvw check on each written form", () => {
  it.each(["folder", "zip", "json"] as const)("passes the %s emit wrote", async (kind) => {
    const b = await writtenDraft();
    const out = await emitted(b, kind);
    const run = await b.run(["check", out]);
    expect(run.code).toBe(0);
    expect(run.stdout).toContain(`${out}: valid`);
  });

  it.each(["folder", "zip", "json"] as const)(
    "places a written %s at its head, where the app places it, never at reviewedHead",
    async (kind) => {
      const b = await writtenDraft();
      const out = await emitted(b, kind);
      // Back to the base's text: `base...main` is now an empty diff, so the window shows no
      // change for the review's anchors to sit on, though reviewedHead still holds one.
      put(b.repo.path, "a.txt", "one\ntwo\nthree\n");
      fixtureGit(b.repo.path, "commit", "-qam", "undo");
      const run = await b.run(["check", out, "--json"]);
      expect(run.code).toBe(1);
      expect(JSON.parse(run.stdout).problems).toEqual([{ kind: "missingPatch" }]);
    },
  );

  it("places a written review that embeds its diff against that diff, wherever the branch is", async () => {
    const b = await writtenDraft();
    expect((await b.run(["emit", "--no-open", "--embed-patch"])).code).toBe(0);
    const out = onlyEntry(b.reviews);
    put(b.repo.path, "a.txt", "one\ntwo\nthree\n");
    fixtureGit(b.repo.path, "commit", "-qam", "undo");
    expect((await b.run(["check", out])).code).toBe(0);
  });
});

describe("the overview's because and about", () => {
  const BECAUSE = "Four has no trailing context, which is fine here.";
  const ABOUT = "Two is shouted now, and four is new.";
  const KEYED = `---\ntitle: Capitalise two\nverdict: ready\nbecause: ${BECAUSE}\nabout: ${ABOUT}\n---\nThe argument.\n`;
  const BECAUSE_LINE =
    "review.md:3:1 becauseWithoutVerdict the overview's because is the reason for a verdict, and it has none — set verdict, or remove because";

  it.each(["folder", "zip", "json"] as const)(
    "ride from the draft into the %s emit writes, which check passes",
    async (kind) => {
      const b = await writtenDraft();
      put(b.draft, "review.md", KEYED);
      const out = await emitted(b, kind);
      const shown = await b.run(["check", out, "--json"]);
      expect(shown.code).toBe(0);
      const loaded = await loadReview(out, "strict");
      expect(loaded.ok && loaded.artifact.overview).toEqual({
        title: "Capitalise two",
        verdict: "ready",
        because: BECAUSE,
        about: ABOUT,
        body: "The argument.",
      });
    },
  );

  it("check and emit refuse a because with no verdict, at the because line", async () => {
    const b = await writtenDraft();
    put(b.draft, "review.md", `---\ntitle: Capitalise two\nbecause: ${BECAUSE}\n---\nBody.\n`);
    const check = await b.run(["check"]);
    expect(check.code).toBe(1);
    expect(check.stderr).toContain(`${BECAUSE_LINE}\n`);
    const emit = await b.run(["emit", "--dry-run"]);
    expect(emit.code).toBe(1);
    expect(emit.stderr).toContain(`${BECAUSE_LINE}\n`);
  });

  it("check and emit refuse a because with no verdict on an overview with no body, beside the body", async () => {
    const b = await writtenDraft();
    put(b.draft, "review.md", `---\ntitle: Capitalise two\nbecause: ${BECAUSE}\n---\n`);
    for (const args of [["check"], ["emit", "--dry-run"]]) {
      const run = await b.run(args);
      expect(run.code).toBe(1);
      expect(run.stderr).toContain("review.md:5:1 emptyText");
      expect(run.stderr).toContain(`${BECAUSE_LINE}\n`);
    }
  });

  it("check refuses a because with no verdict in a .reviewer.json, by its path", async () => {
    const b = await writtenDraft();
    put(b.draft, "review.md", KEYED);
    const out = await emitted(b, "json");
    const artifact = JSON.parse(readFileSync(out, "utf8"));
    delete artifact.overview.verdict;
    writeFileSync(out, JSON.stringify(artifact));
    const run = await b.run(["check", out, "--json"]);
    expect(run.code).toBe(1);
    expect(JSON.parse(run.stdout).problems).toEqual([{ kind: "becauseWithoutVerdict" }]);
  });
});

describe("rvw unpack and rvw pack", () => {
  it("unpacks a .reviewer.json into a sealed folder beside it, which packs", async () => {
    const b = await writtenDraft();
    const json = await emitted(b, "json");
    const run = await b.run(["unpack", json]);
    expect(run.code).toBe(0);
    const folder = json.replace(/\.json$/u, "");
    const fromFolder = await loadReview(folder, "strict");
    const fromJson = await loadReview(json, "strict");
    expect(fromFolder).toMatchObject({ ok: true, digest: "matches" });
    expect(fromFolder.ok && fromJson.ok ? fromFolder.artifact : null).toEqual(
      fromJson.ok ? fromJson.artifact : undefined,
    );
    expect((await b.run(["pack", folder])).code).toBe(0);
    expect(await loadReview(`${folder}.zip`, "strict")).toMatchObject({
      ok: true,
      digest: "matches",
    });
  });

  it("unpacks a zip into the folder it holds, and refuses a destination that exists", async () => {
    const b = await writtenDraft();
    const zip = await emitted(b, "zip");
    const out = join(b.home, "copy.reviewer");
    expect((await b.run(["unpack", zip, "--out", out])).code).toBe(0);
    expect(await loadReview(out, "strict")).toMatchObject({ ok: true, digest: "matches" });
    const again = await b.run(["unpack", zip, "--out", out, "--json"]);
    expect(again.code).toBe(2);
    expect(JSON.parse(again.stdout)).toMatchObject({ error: { code: "outExists" } });
  });

  it("--draft makes a sealed review an editable draft pinned at its reviewedHead", async () => {
    const b = await writtenDraft();
    const folder = await emitted(b, "folder");
    rmSync(b.draft, { recursive: true });
    const run = await b.run(["unpack", folder, "--draft"]);
    expect(run.code).toBe(0);
    expect(JSON.parse(readFileSync(join(b.draft, "review.json"), "utf8"))).toMatchObject({
      head: "main",
      pinned: { base: b.repo.base, head: b.repo.head },
    });
    expect((await b.run(["check"])).code).toBe(0);
  });

  it("--draft of an edited folder names the key and the file it left out", async () => {
    const b = await writtenDraft();
    const folder = await emitted(b, "folder");
    rmSync(b.draft, { recursive: true });
    const finding = join(folder, "findings", readdirSync(join(folder, "findings"))[0] ?? "");
    writeFileSync(
      finding,
      readFileSync(finding, "utf8").replace("severity: minor\n", "severity: minor\nfoo: bar\n"),
    );
    writeFileSync(join(folder, "notes.txt"), "hi\n");

    const run = await b.run(["unpack", folder, "--draft"]);
    expect(run.code).toBe(0);
    expect(run.stderr).toBe("warning: left out what this rvw does not read: foo, notes.txt\n");

    rmSync(b.draft, { recursive: true });
    const json = await b.run(["unpack", folder, "--draft", "--json"]);
    expect(JSON.parse(json.stdout).leftOut).toEqual({
      fields: ["foo"],
      moreFields: 0,
      wholeFileRanges: 0,
      files: ["notes.txt"],
      moreFiles: 0,
    });
  });

  it("refuses to pack a folder edited since it was sealed", async () => {
    const b = await writtenDraft();
    const folder = await emitted(b, "folder");
    const finding = readdirSync(join(folder, "findings"))[0] ?? "";
    writeFileSync(join(folder, "findings", finding), FINDING.replace("trailing", "any"));
    const run = await b.run(["pack", folder]);
    expect(run.code).toBe(1);
    expect(run.stderr).toContain("was edited since rvw sealed it");
    expect(existsSync(`${folder}.zip`)).toBe(false);
  });
});

describe("the whole loop", () => {
  it("init → files by hand → check → emit → check → pack → check → unpack → check", async () => {
    const b = bench();
    expect((await b.run(["init", "--base", b.repo.base, "--layers", "files"])).code).toBe(0);
    put(b.draft, "review.md", OVERVIEW);
    put(b.draft, "findings/010-four.md", FINDING);
    put(b.draft, "layers/010-text.md", LAYER);
    expect((await b.run(["check"])).code).toBe(0);
    expect((await b.run(["emit", "--no-open"])).code).toBe(0);
    const folder = onlyEntry(b.reviews);
    expect((await b.run(["check", folder])).code).toBe(0);
    expect((await b.run(["pack", folder])).code).toBe(0);
    expect((await b.run(["check", `${folder}.zip`])).code).toBe(0);
    const copy = join(b.home, "copy.reviewer");
    expect((await b.run(["unpack", `${folder}.zip`, "--out", copy])).code).toBe(0);
    expect((await b.run(["check", copy])).code).toBe(0);
  });
});

describe("which draft a path-less verb means", () => {
  const PIPED = JSON.stringify({ overview: { title: "Piped", body: "From stdin." } });

  it("refuses a draft piped beside a draft folder, naming both and how to pick one", async () => {
    const b = await writtenDraft();
    const run = await b.run(["emit", "--no-open", "--json"], PIPED);
    expect(run.code).toBe(2);
    const { error } = JSON.parse(run.stdout);
    expect(error.code).toBe("twoDrafts");
    expect(error.message).toContain(`rvw emit ${b.draft}`);
    expect(error.message).toContain("--draft -");
    expect(existsSync(b.reviews)).toBe(false);
    // Each named one is taken as named.
    expect((await b.run(["emit", "--no-open", b.draft], PIPED)).code).toBe(0);
    expect(
      (await b.run(["emit", "--no-open", "--draft", "-", "--base", b.repo.base], PIPED)).code,
    ).toBe(0);
  });

  it("takes the folder when stdin holds nothing but whitespace", async () => {
    const b = await writtenDraft();
    const run = await b.run(["emit", "--no-open"], " \n\t\n");
    expect(run.code).toBe(0);
    expect(run.stderr).not.toContain("stdin");
  });

  it("takes the folder from a stdin still open and silent at the peek, warning nothing and naming the draft", async () => {
    // An agent harness's stdin is an open pipe nobody writes to, on every call, so this is the
    // path the skill teaches: it must be quiet. The draft line is what still tells a slow JSON
    // piper the folder won.
    const b = await writtenDraft();
    const silent = (args: readonly string[]): Promise<CliResult> =>
      runCli(args, {
        cwd: b.repo.path,
        home: b.home,
        env: { ...FIXTURE_ENV, RVW_HOME: b.home },
        peekStdin: () => "silent",
      });
    const text = await silent(["emit", "--no-open", "--dry-run"]);
    expect(text.code).toBe(0);
    expect(text.stderr).toBe(`${draftLine(b.draft)}\n`);
    const json = await silent(["emit", "--no-open", "--dry-run", "--json"]);
    expect(json.code).toBe(0);
    expect(JSON.parse(json.stdout)).toMatchObject({ draft: b.draft, warnings: [] });
  });

  it("with no folder, an empty stdin is no draft, pointing at rvw init", async () => {
    const b = bench();
    const run = await b.run(["emit", "--no-open", "--json"], "");
    expect(run.code).toBe(2);
    expect(JSON.parse(run.stdout)).toMatchObject({
      error: { code: "noDraft", message: expect.stringContaining("run rvw init") },
    });
  });

  it("does not read the repository's root as a review because a review.json is there", async () => {
    const b = await writtenDraft();
    put(b.repo.path, "review.json", '{"name": "a file this repository happens to have"}\n');
    const checked = await b.run(["check"]);
    expect(checked.code).toBe(0);
    expect(checked.stdout).toContain(`${b.draft}: valid`);
    expect((await b.run(["emit", "--no-open", "--dry-run"])).code).toBe(0);
    // Standing in the draft itself still means the draft.
    const inside = await runCli(["check"], {
      cwd: b.draft,
      home: b.home,
      env: { ...FIXTURE_ENV, RVW_HOME: b.home },
    });
    expect(inside.code).toBe(0);
  });

  it("refuses a .reviewer.zip handed to emit as a draft, naming rvw unpack --draft", async () => {
    const b = await writtenDraft();
    const zip = await emitted(b, "zip");
    const run = await b.run(["emit", "--no-open", zip, "--json"]);
    expect(run.code).toBe(2);
    expect(JSON.parse(run.stdout)).toMatchObject({
      error: {
        code: "badArtifactPath",
        message: expect.stringContaining(`rvw unpack --draft ${zip}`),
      },
    });
  });
});

describe("where a problem about one of two findings on one anchor sits", () => {
  it("names each finding's own file for an anchor that does not place", async () => {
    const b = await writtenDraft();
    put(b.draft, "findings/010-four.md", FINDING.replace("a.txt:4", "a.txt:9"));
    put(b.draft, "findings/020-again.md", FINDING.replace("a.txt:4", "a.txt:9"));
    const run = await b.run(["check", "--json"]);
    expect(run.code).toBe(1);
    expect(JSON.parse(run.stdout).located.map((at: { file: string }) => at.file)).toEqual([
      "findings/010-four.md",
      "findings/020-again.md",
    ]);
  });

  it("names the postable that holds the dead link, the second finding's", async () => {
    const b = await writtenDraft();
    put(b.draft, "findings/020-again.md", FINDING);
    put(b.draft, "findings/020-again.postable.md", "See [x](nope.txt:1).\n");
    const run = await b.run(["check"]);
    expect(run.code).toBe(1);
    expect(run.stderr).toContain("findings/020-again.postable.md:1:9 ");
  });

  it("names both postables when both hold the same dead link", async () => {
    const b = await writtenDraft();
    put(b.draft, "findings/010-four.postable.md", "Look: [x](nope.txt:1).\n");
    put(b.draft, "findings/020-again.md", FINDING);
    put(b.draft, "findings/020-again.postable.md", "See [x](nope.txt:1).\n");
    const run = await b.run(["check", "--json"]);
    expect(run.code).toBe(1);
    expect(
      JSON.parse(run.stdout).located.map(
        (at: { file: string; column: number }) => `${at.file}:${at.column}`,
      ),
    ).toEqual(["findings/010-four.postable.md:11", "findings/020-again.postable.md:9"]);
  });

  it("names the postable holding a definition, not the one linking the same target inline", async () => {
    const b = await writtenDraft();
    put(b.draft, "findings/010-four.postable.md", "See [x][r].\n\n[r]: nope.txt:1\n");
    put(b.draft, "findings/020-again.md", FINDING);
    put(b.draft, "findings/020-again.postable.md", "And [x](nope.txt:1).\n");
    const run = await b.run(["check", "--json"]);
    expect(run.code).toBe(1);
    expect(
      JSON.parse(run.stdout).located.map(
        (at: { file: string; line: number; column: number; kind: string }) =>
          `${at.file}:${at.line}:${at.column} ${at.kind}`,
      ),
    ).toEqual([
      "findings/010-four.postable.md:3:6 malformedReference",
      "findings/020-again.postable.md:1:9 referenceNotAtHead",
    ]);
  });

  it("tells a definition of nope.txt:1 from one of nope.txt:10", async () => {
    const b = await writtenDraft();
    put(b.draft, "findings/010-four.postable.md", "See [x][r].\n\n[r]: nope.txt:10\n");
    put(b.draft, "findings/020-again.md", FINDING);
    put(b.draft, "findings/020-again.postable.md", "See [y][s].\n\n[s]: nope.txt:1\n");
    const run = await b.run(["check", "--json"]);
    expect(run.code).toBe(1);
    const located = JSON.parse(run.stdout).located as { file: string; message: string }[];
    const where = (target: string): string | undefined =>
      located.find((at) => at.message.includes(`]: ${target} `))?.file;
    expect(where("nope.txt:10")).toBe("findings/010-four.postable.md");
    expect(where("nope.txt:1")).toBe("findings/020-again.postable.md");
  });
});

describe("rvw unpack --draft in another repository", () => {
  it("refuses to pin a head that repository does not have", async () => {
    const a = await writtenDraft();
    // A clone holds the base, so the head is the one thing it lacks once the review moves on to a
    // commit made after it was cloned.
    const clone = join(realpathSync(mkdtempSync(join(tmpdir(), "rvw-clone-"))), "repo");
    fixtureGit(a.home, "clone", "-q", a.repo.path, clone);
    fixtureGit(a.repo.path, "commit", "--amend", "-qm", "only in the original");
    expect((await a.run(["init", "--repin"])).code).toBe(0);
    const folder = await emitted(a, "folder");

    const run = await runCli(["unpack", folder, "--draft", "--json"], {
      cwd: clone,
      home: a.home,
      env: { ...FIXTURE_ENV, RVW_HOME: a.home },
    });
    expect(run.code).toBe(2);
    expect(JSON.parse(run.stdout)).toMatchObject({
      error: { code: "badRef", message: expect.stringContaining("head") },
    });
    expect(existsSync(join(clone, ".rvw"))).toBe(false);
  });
});

describe("what rvw says beside the result", () => {
  it("emit's help says which destinations are replaced", async () => {
    const help = await runCli(["emit", "--help"]);
    expect(help.stdout).not.toContain("an existing destination is refused, never replaced");
    expect(help.stdout).toContain("existing folder or zip is refused, never replaced");
    expect(help.stdout).toContain("overwritten");
  });

  it("names the JSON field holding a carriage return, and --format json still writes it", async () => {
    const b = bench();
    const draft = join(b.home, "draft.json");
    writeFileSync(
      draft,
      JSON.stringify({ overview: { title: "T", body: "Line one.\r\nLine two." } }),
    );
    const run = await b.run([
      "emit",
      "--no-open",
      "--draft",
      draft,
      "--base",
      b.repo.base,
      "--json",
    ]);
    expect(run.code).toBe(1);
    const report = JSON.parse(run.stdout);
    expect(report.problems).toEqual([
      expect.objectContaining({ kind: "schema", path: "overview.body" }),
    ]);
    expect(report.problems[0].message).toContain("--format json");
    expect(report).not.toHaveProperty("located");
    const json = await b.run([
      "emit",
      "--no-open",
      "--draft",
      draft,
      "--base",
      b.repo.base,
      "--format",
      "json",
    ]);
    expect(json.code).toBe(0);
  });

  it("init --layers files names no layer file it did not write", async () => {
    const b = bench();
    // A range whose one change is a binary: nothing to range over.
    put(b.repo.path, "blob.bin", "\u0000\u0001\u0002binary\u0000");
    fixtureGit(b.repo.path, "add", "blob.bin");
    fixtureGit(b.repo.path, "commit", "-qm", "binary");
    const run = await b.run(["init", "--base", b.repo.head, "--layers", "files"]);
    expect(run.code).toBe(0);
    expect(existsSync(join(b.draft, "layers", "999-unsorted.md"))).toBe(false);
    expect(run.stdout).not.toContain("layers/999-unsorted.md: 0");
    expect(run.stdout).toContain("no layers/999-unsorted.md was written");
  });

  it("check warns once that a sealed review was edited since sealing, and still exits 0", async () => {
    const b = await writtenDraft();
    const folder = await emitted(b, "folder");
    const finding = readdirSync(join(folder, "findings"))[0] ?? "";
    writeFileSync(join(folder, "findings", finding), FINDING.replace("trailing", "any"));
    const run = await b.run(["check", folder]);
    expect(run.code).toBe(0);
    expect(run.stderr.match(/^warning: .*edited since rvw sealed it/gmu)).toHaveLength(1);
  });

  it("says each deprecated form on a run that could not run, too", async () => {
    const b = bench();
    const draft = join(b.home, "draft.json");
    writeFileSync(draft, JSON.stringify({ comments: [] }));
    const args = ["emit", "--no-open", "--base", "nope", "--draft", draft, "--format", "json"];
    const text = await b.run(args);
    expect(text.code).toBe(2);
    expect(text.stderr.startsWith(deprecationLines("jsonOutput", "jsonDraft"))).toBe(true);
    const json = await b.run([...args, "--json"]);
    expect(json.code).toBe(2);
    expect(JSON.parse(json.stdout)).toMatchObject({
      error: { code: "badRef" },
      warnings: [
        { kind: "deprecated", use: "jsonOutput" },
        { kind: "deprecated", use: "jsonDraft" },
      ],
    });
  });
});
