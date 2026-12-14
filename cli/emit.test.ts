import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ReviewArtifact } from "../src/shared/review";
import { REVIEW_JSON } from "../src/shared/review-files/names";
import { emitReviewArtifact } from "../src/tools/review-emit";
import { draftLine } from "./commands/emit";
import { capturePatch } from "./git";
import {
  draftFolderOf,
  FIXTURE_ENV,
  fixtureGit,
  minimalRepo,
  runCli,
  type DraftParts,
  type ForeignRepo,
} from "./fixtures";
import { loadReview } from "../src/shared/node/review-store/read";

// `rvw emit` driven against a real git fixture — the only honest proof of the contract: bytes
// reach disk only on a clean gate pass, exit 0/1/2 hold, the written artifact is byte-identical
// to what the pure `emitReviewArtifact` core assembles for the same inputs. Each draft is a folder
// pinned to the fixture's range, written from the parts a test names. Fixture construction is
// isolated from the developer's git config.
//
// Every run here passes `--no-open`. Opening is the default and is proven separately, on the
// one path that reaches the launcher without a window: a platform Reviewer does not ship for.

let root: string;
let repo: string;
let baseSha: string;
let headSha: string;

beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "reviewer-emit-")));
  repo = join(root, "work");
  mkdirSync(repo);
  fixtureGit(repo, "init", "-b", "main");

  writeFileSync(join(repo, "alpha.ts"), "a1\na2\na3\n");
  // Never touched by the head commit, so it is outside the diff: the file a reference or a
  // `<Code>` reads at the head.
  writeFileSync(join(repo, "gamma.ts"), "g1\ng2\ng3\n");
  fixtureGit(repo, "add", ".");
  fixtureGit(repo, "commit", "-m", "base");
  baseSha = fixtureGit(repo, "rev-parse", "HEAD").trim();

  // The head lands on its own branch, so `main` stays behind: a defaulted `--base` has a real
  // fork point to find, and a defaulted `--head` has a wrong answer available to it.
  fixtureGit(repo, "checkout", "-b", "feature");
  // alpha.ts line 2 rewritten (addition 2), line 4 appended; beta.ts added whole.
  writeFileSync(join(repo, "alpha.ts"), "a1\na2 changed\na3\na4\n");
  writeFileSync(join(repo, "beta.ts"), "b1\nb2\n");
  fixtureGit(repo, "add", ".");
  fixtureGit(repo, "commit", "-m", "head");
  headSha = fixtureGit(repo, "rev-parse", "HEAD").trim();
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

type Draft = DraftParts;

/** A draft every anchor of which places against the range's diff — the clean-pass input. */
const VALID_DRAFT: Draft = {
  comments: [
    { file: "alpha.ts", side: "additions", startLine: 2, endLine: 2, body: "line 2 rewritten" },
  ],
  layers: [
    {
      label: "Walk",
      summary: "the change",
      ranges: [
        { file: "alpha.ts", side: "additions", startLine: 2, endLine: 2 },
        { file: "beta.ts", side: "additions", startLine: 1, endLine: 2 },
      ],
    },
  ],
};

/** A draft whose comment anchors a line no hunk of the diff contains — the gate must
 * refuse it and write nothing. */
const MIS_ANCHORED_DRAFT: Draft = {
  comments: [
    { file: "alpha.ts", side: "additions", startLine: 999, endLine: 999, body: "nowhere" },
  ],
  layers: [],
};

/** `draft` as a draft folder pinned to `range`, the fixture's unless a test names its own repo. */
function draftFolder(draft: Draft, range?: ForeignRepo): string {
  return draftFolderOf(range ?? { path: repo, base: baseSha, head: headSha }, draft);
}

function outPath(name: string): string {
  return join(mkdtempSync(join(tmpdir(), "reviewer-emit-out-")), name);
}

/** The draft folder an `explicit` or `emitPr` call names. */
function draftArg(args: readonly string[]): string {
  return args[1] ?? "";
}

/** An emit of `draft` over the fixture's range. `--no-open` everywhere: see the file header. */
function explicit(draft: Draft, ...extra: readonly string[]): string[] {
  return ["emit", draftFolder(draft), "--no-open", ...extra];
}

async function readArtifact(path: string): Promise<ReviewArtifact> {
  const loaded = await loadReview(path, "strict");
  if (!loaded.ok) {
    throw new Error(`${path} did not load: ${loaded.code}`);
  }
  return loaded.artifact;
}

describe("rvw emit", () => {
  it("writes the artifact and exits 0 on a valid draft", async () => {
    const out = outPath("change.reviewer");
    const result = await runCli(explicit(VALID_DRAFT, "--out", out));
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("written");
    expect(existsSync(out)).toBe(true);
    // Refs-only: the written artifact carries no embedded patch — the app re-derives
    // the diff from the recorded repo/refs on open.
    expect(await readArtifact(out)).not.toHaveProperty("patch");
  });

  it("carries the diff into the file under --embed-patch, and says it did", async () => {
    // The CI handoff: the artifact has to be readable on a machine that has neither this
    // checkout path nor these refs, so the diff rides inside it. Proven against the same
    // capture the gate used, through the real `git` the fixture repo answers with.
    const out = outPath("portable.reviewer");
    const result = await runCli(explicit(VALID_DRAFT, "--out", out, "--embed-patch"));
    expect(result.code).toBe(0);

    const captured = capturePatch(FIXTURE_ENV, repo, baseSha, headSha);
    expect(captured.ok).toBe(true);
    if (!captured.ok) return;
    expect((await readArtifact(out)).patch).toBe(captured.patch);

    // Reported, not silent: which of the two forms was written changes what the app can do
    // with it, so a caller must never have to open the file to find out which one they got.
    expect(result.stdout).toContain("opens without the repo");
    const asJson = await runCli(
      explicit(VALID_DRAFT, "--out", outPath("p.reviewer"), "--embed-patch", "--json"),
    );
    expect(JSON.parse(asJson.stdout)).toMatchObject({ ok: true, embedded: true });
  });

  it("reports embedded: false when the flag was not given, so the default is legible too", async () => {
    const result = await runCli(
      explicit(VALID_DRAFT, "--out", outPath("plain.reviewer"), "--json"),
    );
    expect(JSON.parse(result.stdout)).toMatchObject({ ok: true, embedded: false });
    expect(result.stdout).not.toContain("opens without the repo");
  });

  it("echoes the repo and range it gated", async () => {
    const out = outPath("echo.reviewer");
    const result = await runCli(explicit(VALID_DRAFT, "--out", out));
    expect(result.stdout).toContain(`${repo}: ${baseSha}...${headSha}`);
  });

  it("carries an authored overview into the artifact, and gates its links too", async () => {
    const out = outPath("tour.reviewer");
    const withTour: Draft = {
      ...VALID_DRAFT,
      overview: {
        title: "Rewrite line 2",
        body: "Starts in `alpha.ts`, lands in [beta](beta.ts).",
      },
    };
    const result = await runCli(explicit(withTour, "--out", out));
    expect(result.code).toBe(0);
    expect((await readArtifact(out)).overview).toEqual(withTour.overview);

    // A link to a path outside the diff is refused exactly like one in a layer
    // description — and nothing reaches disk.
    const dead = outPath("dead.reviewer");
    const refused = await runCli(
      explicit(
        { ...VALID_DRAFT, overview: { title: "T", body: "See [x](gone.ts)." } },
        "--out",
        dead,
      ),
    );
    expect(refused.code).toBe(1);
    expect(refused.stderr).toContain("overview body links");
    expect(existsSync(dead)).toBe(false);
  });

  it("writes an over-long overview, exits 0, and says so as a warning — text and --json", async () => {
    const long: Draft = {
      ...VALID_DRAFT,
      overview: { title: "Long", body: Array.from({ length: 450 }, () => "word").join(" ") },
    };
    const out = outPath("long.reviewer");
    const text = await runCli(explicit(long, "--out", out));
    expect(text.code).toBe(0);
    expect(existsSync(out)).toBe(true);
    expect(text.stderr).toMatch(
      /^warning: review\.md:4:1 overviewLong the overview body is 450 words/mu,
    );

    const json = await runCli(explicit(long, "--out", outPath("long2.reviewer"), "--json"));
    expect(json.code).toBe(0);
    expect(JSON.parse(json.stdout)).toMatchObject({
      ok: true,
      warnings: [{ kind: "overviewLong", words: 450 }],
    });
  });

  it("places a <Diff> slice against the real diff: writes one that places, refuses one that does not", async () => {
    // alpha.ts line 2 is the rewritten line (VALID_DRAFT's own anchor), so a slice of it
    // places; line 999 is in no hunk.
    const slice = (at: string): Draft => ({
      ...VALID_DRAFT,
      overview: { title: "T", body: `The rewrite.\n\n<Diff at='${at}' title='Line 2' />` },
    });
    const out = outPath("slice.reviewer");
    const placed = await runCli(explicit(slice("alpha.ts:2"), "--out", out));
    expect(placed.code).toBe(0);
    expect((await readArtifact(out)).overview?.body).toContain("<Diff at='alpha.ts:2'");

    const dead = outPath("slice-dead.reviewer");
    const refused = await runCli(explicit(slice("alpha.ts:999"), "--out", dead));
    expect(refused.code).toBe(1);
    expect(refused.stderr).toContain("overview body 3:1 <Diff> at does not place in the diff");
    expect(existsSync(dead)).toBe(false);
  });

  it("reads code outside the diff at the head: writes what is there, refuses what is not", async () => {
    // gamma.ts is unchanged — not in the diff — and has three lines at the head.
    const outside = (body: string): Draft => ({ ...VALID_DRAFT, overview: { title: "T", body } });
    const out = outPath("outside.reviewer");
    const args = explicit(
      outside("Leans on [the helper](gamma.ts:2-3).\n\n<Code at='gamma.ts:1-3' title='Gamma' />"),
      "--out",
      out,
    );
    const written = await runCli(args);
    expect(written.code).toBe(0);
    expect(written.stderr).toBe(`${draftLine(draftArg(args))}\n`);

    const beyond = outPath("outside-beyond.reviewer");
    const refused = await runCli(
      explicit(outside("[past the end](gamma.ts:3-9)\n\n<Code at='gone.ts:1' />"), "--out", beyond),
    );
    expect(refused.code).toBe(1);
    expect(refused.stderr).toContain(
      `overview body links [past the end](gamma.ts:3-9) — gamma.ts is not in the diff, so it is read at the head (${headSha.slice(0, 12)}): the file has 3 lines`,
    );
    expect(refused.stderr).toContain("overview body 3:1 <Code> at is read at the head");
    expect(existsSync(beyond)).toBe(false);

    // The written review checks clean where its repository is — the same head, read again.
    const checked = await runCli(["check", out]);
    expect(checked.code).toBe(0);
  });

  it("will not call a review ready or not on a head it could not read: exit 2", async () => {
    const out = outPath("outside-unread.reviewer");
    const draft: Draft = {
      ...VALID_DRAFT,
      overview: { title: "T", body: "Leans on [the helper](gamma.ts:2)." },
    };
    expect((await runCli(explicit(draft, "--out", out))).code).toBe(0);
    // Hand-edit the recorded head to a commit this repository does not have.
    const reviewJson = join(out, REVIEW_JSON);
    const sealed = JSON.parse(readFileSync(reviewJson, "utf8")) as Record<string, unknown>;
    writeFileSync(reviewJson, JSON.stringify({ ...sealed, reviewedHead: "0".repeat(40) }));
    const checked = await runCli(["check", out, "--json"]);
    expect(checked.code).toBe(2);
    expect(JSON.parse(checked.stdout)).toMatchObject({
      ok: false,
      error: { code: "gitFailed" },
    });
  });

  it("draws a reladraw fence before writing: refuses one that does not draw, at its line in the field", async () => {
    const fenced = (source: string): Draft => ({
      ...VALID_DRAFT,
      overview: { title: "T", body: `How it flows.\n\n\`\`\`reladraw\n${source}\n\`\`\`` },
    });
    const dead = outPath("reladraw-dead.reviewer");
    // The fence opens on the body's line 3, so reladraw's line 2 is the body's line 5.
    const refused = await runCli(
      explicit(fenced('node a "A"\nnode b "B" right of nowhere'), "--out", dead),
    );
    expect(refused.code).toBe(1);
    expect(refused.stderr).toContain("overview body 5:1 the reladraw diagram does not draw:");
    expect(refused.stderr).toContain('"nowhere"');
    expect(existsSync(dead)).toBe(false);

    // A colour written by hand draws, so it is written — and said, as a warning, in both forms.
    const out = outPath("reladraw.reviewer");
    const colored = fenced('node a "A" fill: #ff00ff\nnode b "B" right of a\nedge a -> b');
    const written = await runCli(explicit(colored, "--out", out));
    expect(written.code).toBe(0);
    expect(existsSync(out)).toBe(true);
    expect(written.stderr).toMatch(
      /^warning: review\.md:7:1 diagramFinding overview body 4:1 reladraw diagram: fill: #ff00ff/mu,
    );

    const json = await runCli(explicit(colored, "--out", outPath("reladraw2.reviewer"), "--json"));
    expect(json.code).toBe(0);
    expect(JSON.parse(json.stdout)).toMatchObject({
      ok: true,
      warnings: [
        {
          kind: "diagramFinding",
          site: { at: "overview" },
          line: 4,
          language: "reladraw",
          finding: { kind: "color", key: "fill", value: "#ff00ff" },
        },
      ],
    });
  });

  it("carries a comment's postable into the artifact, and gates its links too", async () => {
    const comment = {
      file: "alpha.ts",
      side: "additions",
      startLine: 2,
      endLine: 2,
      body: "line 2 rewritten",
    };
    const out = outPath("postable.reviewer");
    const postable = "Could [this line](alpha.ts:2) say why it changed?";
    const result = await runCli(
      explicit({ ...VALID_DRAFT, comments: [{ ...comment, postable }] }, "--out", out),
    );
    expect(result.code).toBe(0);
    expect((await readArtifact(out)).comments[0]?.postable).toBe(postable);

    // Posted, a dead reference is a broken link in front of the change's author, so the gate
    // refuses it in `postable` as it does in the overview — and nothing reaches disk.
    const dead = outPath("dead-postable.reviewer");
    const refused = await runCli(
      explicit(
        { ...VALID_DRAFT, comments: [{ ...comment, postable: "See [x](gone.ts)." }] },
        "--out",
        dead,
      ),
    );
    expect(refused.code).toBe(1);
    expect(refused.stderr).toContain(
      "postable of the comment at alpha.ts additions 2-2 links [x](gone.ts)",
    );
    expect(existsSync(dead)).toBe(false);
  });

  it("writes the review the pure emit core assembles", async () => {
    const out = outPath("parity.reviewer");
    await runCli(explicit(VALID_DRAFT, "--out", out));

    // The review `rvw emit` wrote must be the pure core's for the same repo/refs/patch/draft.
    const patch = capturePatch(FIXTURE_ENV, repo, baseSha, headSha);
    if (!patch.ok) throw new Error(patch.message);
    const expected = emitReviewArtifact({
      repo,
      base: baseSha,
      head: headSha,
      // The range resolves `--head <sha>` to itself, so the provenance the shell threads in
      // is that same sha — and the bytes only match if the shell actually threads it.
      reviewedHead: headSha,
      patch: patch.patch,
      comments: VALID_DRAFT.comments,
      layers: VALID_DRAFT.layers,
    });
    if (!expected.ok) throw new Error("expected a clean emit");
    expect(await readArtifact(out)).toEqual(expected.artifact);
  });

  it("writes nothing and exits 1 with the locator on a mis-anchored draft, naming the draft", async () => {
    const out = outPath("bad.reviewer");
    const draft = draftFolder(MIS_ANCHORED_DRAFT);
    const result = await runCli(["emit", draft, "--no-open", "--out", out]);
    expect(result.code).toBe(1);
    // Nothing written on failure — the whole reason the gate lives in the return value.
    expect(existsSync(out)).toBe(false);
    expect(result.stderr).toContain("nothing written");
    expect(result.stderr).toContain("alpha.ts");
    // The refusal names the *draft*, the thing the agent can edit. It used to name the derived
    // output path — a timestamped file that was never a candidate and never existed.
    expect(result.stderr).toContain(`draft ${draft} refused`);
    expect(result.stderr).not.toContain(out);
  });

  it("leaves an existing --out untouched when the gate refuses", async () => {
    // "Nothing written" is about the bytes on disk, not just about creating a file: a refused
    // emit aimed at a file that already exists must not truncate or clobber it.
    const out = outPath("existing.reviewer");
    const sentinel = '{"kept":"the previous artifact"}';
    writeFileSync(out, sentinel);
    const result = await runCli(explicit(MIS_ANCHORED_DRAFT, "--out", out));
    expect(result.code).toBe(1);
    expect(readFileSync(out, "utf8")).toBe(sentinel);
  });

  it("writes to the managed reviews dir when --out is omitted, never into the repo", async () => {
    // RVW_HOME points the store at a throwaway dir so the test never writes to the real home —
    // handed to the run through its context rather than set on the real environment. The managed
    // dir need not pre-exist — emit creates it — so this also proves the mkdir.
    const store = realpathSync(mkdtempSync(join(tmpdir(), "reviewer-rvw-home-")));
    try {
      const result = await runCli(explicit(VALID_DRAFT), {
        env: { ...FIXTURE_ENV, RVW_HOME: store },
      });
      expect(result.code).toBe(0);
      expect(result.stdout).toContain("written");

      const reviewsDir = join(store, "reviews");
      const written = readdirSync(reviewsDir);
      expect(written).toHaveLength(1);
      const only = written[0] ?? "";
      // A folder, the default form, whatever form the draft came in.
      expect(only.endsWith(".reviewer")).toBe(true);
      // The printed path is the managed dir's, so an agent can hand it straight to `rvw open`.
      expect(result.stdout).toContain(join(reviewsDir, only));
      // Nothing was written into the reviewed repo — the whole point of the managed dir.
      expect(existsSync(join(repo, only))).toBe(false);
      // Refs-only whichever path chose the destination.
      const loaded = await loadReview(join(reviewsDir, only), "strict");
      expect(loaded.ok && loaded.artifact).not.toHaveProperty("patch");
      expect(loaded).toMatchObject({ ok: true, digest: "matches" });
    } finally {
      rmSync(store, { recursive: true, force: true });
    }
  });

  it("exits 2 when --out does not end .reviewer or .reviewer.zip, before any capture", async () => {
    for (const name of ["change.json", "change.reviewer.json"]) {
      const result = await runCli(explicit(VALID_DRAFT, "--out", outPath(name)));
      expect(result.code).toBe(2);
      expect(result.stderr).toContain("--out must end with .reviewer (a folder) or .reviewer.zip");
    }
  });

  it("exits 2 on an unreadable draft rather than a stack trace", async () => {
    const result = await runCli([
      "emit",
      "--draft",
      join(root, "no-such-draft.json"),
      "--no-open",
      "--out",
      outPath("change.reviewer"),
    ]);
    expect(result.code).toBe(2);
    expect(result.stderr).toContain("is not a draft folder");
    expect(result.stderr).not.toContain("at Object.");
  });
});

describe("rvw emit --dry-run", () => {
  it("gates and reports as emit does, writes nothing to the managed dir, and opens nothing", async () => {
    // Agents iterate on a draft; every iteration used to be a new file in ~/.rvw/reviews and
    // a new row in Recent Reviews. RVW_HOME points the store at a throwaway dir, and no
    // `--no-open` is passed: a dry run must not need it.
    const store = realpathSync(mkdtempSync(join(tmpdir(), "reviewer-rvw-dry-")));
    try {
      const args = explicit(VALID_DRAFT, "--dry-run").filter((arg) => arg !== "--no-open");
      const result = await runCli(args, { env: { ...FIXTURE_ENV, RVW_HOME: store } });
      expect(result.code).toBe(0);
      expect(result.stdout).toContain("dry run: nothing written — every anchor places");
      expect(result.stdout).toContain("overview prose: 0 words (aim 100–250; warns past 400)");
      expect(result.stdout).not.toContain("opening");
      expect(existsSync(join(store, "reviews"))).toBe(false);

      const json = await runCli([...args, "--json"], { env: { ...FIXTURE_ENV, RVW_HOME: store } });
      expect(JSON.parse(json.stdout)).toMatchObject({
        ok: true,
        dryRun: true,
        out: null,
        opened: false,
        coverage: expect.anything(),
      });
      expect(existsSync(join(store, "reviews"))).toBe(false);
    } finally {
      rmSync(store, { recursive: true, force: true });
    }
  });

  it("leaves a given --out unwritten, and exits 1 with the problems on a refused draft", async () => {
    const out = outPath("dry.reviewer");
    const clean = await runCli(explicit(VALID_DRAFT, "--out", out, "--dry-run"));
    expect(clean.code).toBe(0);
    expect(existsSync(out)).toBe(false);

    const refused = await runCli(explicit(MIS_ANCHORED_DRAFT, "--out", out, "--dry-run", "--json"));
    expect(refused.code).toBe(1);
    expect(JSON.parse(refused.stdout)).toMatchObject({
      ok: false,
      dryRun: true,
      problems: [expect.objectContaining({ kind: "commentAnchorOutdated" })],
    });
    expect(existsSync(out)).toBe(false);
  });

  it("keeps emit's cannot-run refusals: a bad --out is still exit 2", async () => {
    const result = await runCli(explicit(VALID_DRAFT, "--out", outPath("dry.json"), "--dry-run"));
    expect(result.code).toBe(2);
  });
});

describe("rvw emit — the overview word count", () => {
  it("prints the overview's running prose on every gated run, refused ones included", async () => {
    const body =
      "# Heading words here\n\nOne two three.\n\n| not | counted |\n|---|---|\n| x | y |";
    const tour: Draft = { ...VALID_DRAFT, overview: { title: "T", body } };
    const written = await runCli(explicit(tour, "--out", outPath("words.reviewer")));
    expect(written.code).toBe(0);
    expect(written.stdout).toContain("overview prose: 3 words (aim 100–250; warns past 400)\n");
    const asJson = await runCli(explicit(tour, "--dry-run", "--json"));
    expect(JSON.parse(asJson.stdout)).toMatchObject({ overviewWords: 3 });

    const refused = await runCli(
      explicit({ ...MIS_ANCHORED_DRAFT, overview: { title: "T", body } }, "--dry-run"),
    );
    expect(refused.code).toBe(1);
    expect(refused.stdout).toContain("overview prose: 3 words (aim 100–250; warns past 400)\n");
  });

  it("says in the warning what it counted, and that the budget is a default", async () => {
    const long: Draft = {
      ...VALID_DRAFT,
      overview: { title: "Long", body: Array.from({ length: 450 }, () => "word").join(" ") },
    };
    const result = await runCli(explicit(long, "--dry-run"));
    expect(result.code).toBe(0);
    expect(result.stderr).toContain("paragraphs, list items and callout text");
    expect(result.stderr).toContain("a prompt that asks for a longer overview may exceed it");
  });
});

/** A draft folder holding `layers`, each a layer file's path and text as written by hand: the
 * whole-file range is a bare path in `ranges:`, which no artifact holds. */
function draftWithLayerFiles(layers: Readonly<Record<string, string>>): string {
  const folder = draftFolder({});
  for (const [path, text] of Object.entries(layers)) {
    mkdirSync(join(folder, path, ".."), { recursive: true });
    writeFileSync(join(folder, path), text);
  }
  return folder;
}

describe("rvw emit — whole-file ranges", () => {
  it("expands a bare path into the file's hunks and writes the expanded form", async () => {
    const out = outPath("whole.reviewer");
    const draft = draftWithLayerFiles({
      "layers/010-alpha.md": "---\nlabel: Alpha\nranges: |\n  alpha.ts | all of it\n---\n",
      "layers/020-beta.md": "---\nlabel: Beta\nranges: |\n  beta.ts\n---\n",
    });
    const result = await runCli(["emit", draft, "--no-open", "--out", out, "--json"]);
    expect(result.code).toBe(0);
    // Every changed line is in a layer: the expansion covers the whole file on both sides.
    expect(JSON.parse(result.stdout)).toMatchObject({
      coverage: expect.objectContaining({ complete: true, files: [] }),
    });
    const written = await readArtifact(out);
    expect(written.layers[0]?.ranges).toEqual([
      { file: "alpha.ts", note: "all of it", side: "deletions", startLine: 1, endLine: 3 },
      { file: "alpha.ts", side: "additions", startLine: 1, endLine: 4 },
    ]);
    expect(written.layers[1]?.ranges).toEqual([
      { file: "beta.ts", side: "additions", startLine: 1, endLine: 2 },
    ]);
  });

  it("refuses a file not in the diff, naming the layer", async () => {
    const draft = draftWithLayerFiles({
      "layers/010-a/index.md": "---\nlabel: A\n---\n",
      "layers/010-a/010-b.md": "---\nlabel: B\nranges: |\n  gamma.ts\n---\n",
    });
    const result = await runCli(["emit", draft, "--no-open", "--dry-run"]);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain(
      "layer 1.1, range 1 names the whole of gamma.ts, which is not in the diff",
    );
  });
});

describe("rvw emit — the draft", () => {
  it("presents a comments-only draft, and a layers-only one", async () => {
    // Layers are the product's differentiator, not the price of entry: an agent arriving with
    // six findings from its own review command must be able to show them.
    const commentsOnly = outPath("comments.reviewer");
    const withComments = await runCli(
      explicit({ comments: VALID_DRAFT.comments }, "--out", commentsOnly),
    );
    expect(withComments.code).toBe(0);
    expect((await readArtifact(commentsOnly)).layers).toEqual([]);

    const layersOnly = outPath("layers.reviewer");
    const withLayers = await runCli(explicit({ layers: VALID_DRAFT.layers }, "--out", layersOnly));
    expect(withLayers.code).toBe(0);
    expect((await readArtifact(layersOnly)).comments).toEqual([]);
  });
});

describe("rvw emit — layer coverage", () => {
  it("says which changed lines no layer covers, by file and side, without moving the exit", async () => {
    // VALID_DRAFT's layer covers alpha.ts addition 2 and beta.ts whole, and nothing on the
    // deletions side: the removed line 2 and the appended line 4 are the gap. That shape — an
    // additions-only range beside a rewrite — is the one authors miss.
    const result = await runCli(explicit(VALID_DRAFT, "--out", outPath("cov.reviewer")));
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("1 added and 1 removed line(s) are in no layer");
    expect(result.stdout).toContain("  alpha.ts: deletions 2; additions 4");

    const asJson = await runCli(explicit(VALID_DRAFT, "--out", outPath("covj.reviewer"), "--json"));
    expect(asJson.code).toBe(0);
    expect(JSON.parse(asJson.stdout)).toMatchObject({
      ok: true,
      coverage: {
        complete: false,
        headline: { coverableChangedLines: 5, coveredChangedLines: 3 },
        uncovered: { additions: 1, deletions: 1 },
        files: ["alpha.ts"],
      },
    });
  });

  it("says it in one line when the layers cover everything", async () => {
    const full: Draft = {
      layers: [
        {
          label: "Walk",
          ranges: [
            { file: "alpha.ts", side: "deletions", startLine: 2, endLine: 2 },
            { file: "alpha.ts", side: "additions", startLine: 2, endLine: 4 },
            { file: "beta.ts", side: "additions", startLine: 1, endLine: 2 },
          ],
        },
      ],
    };
    const result = await runCli(explicit(full, "--out", outPath("full.reviewer")));
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("layers cover every changed line (5)");
  });

  it("is silent about coverage for a comments-only review, which claims no walkthrough", async () => {
    const result = await runCli(
      explicit({ comments: VALID_DRAFT.comments }, "--out", outPath("c.reviewer")),
    );
    expect(result.stdout).not.toContain("layers cover");
    const asJson = await runCli(
      explicit({ comments: VALID_DRAFT.comments }, "--out", outPath("cj.reviewer"), "--json"),
    );
    expect(JSON.parse(asJson.stdout)).toMatchObject({ ok: true, coverage: null });
  });
});

describe("rvw emit — presenting it", () => {
  it("does not launch under --no-open, and says so under --json", async () => {
    const out = outPath("quiet.reviewer");
    const result = await runCli(explicit(VALID_DRAFT, "--out", out, "--json"));
    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ ok: true, opened: false });
    expect(result.stderr).toBe("");
  });

  it("opens by default, and a launch that fails still exits 0 with the artifact on disk", async () => {
    // Opening is the default — presenting a review is meant to be one call. Driving that
    // without a window means driving it on a platform Reviewer does not ship for, which is the
    // same code path a missing install takes: the launcher declines, the file is still real,
    // and the exit code says so.
    const out = outPath("presented.reviewer");
    const result = await runCli(explicitOpen(VALID_DRAFT, "--out", out), { platform: "linux" });
    expect(result.code).toBe(0);
    expect(existsSync(out)).toBe(true);
    expect(result.stdout).toContain("written");
    expect(result.stderr).toContain("linux");
    expect(result.stderr).toContain(`rvw open ${out}`);

    const asJson = await runCli(
      explicitOpen(VALID_DRAFT, "--out", outPath("j.reviewer"), "--json"),
      { platform: "linux" },
    );
    expect(asJson.code).toBe(0);
    expect(JSON.parse(asJson.stdout)).toMatchObject({ ok: true, opened: false });
  });
});

/** `explicit`, minus the `--no-open`: the default-on launch is the thing under test. */
function explicitOpen(draft: Draft, ...extra: readonly string[]): string[] {
  return explicit(draft, ...extra).filter((arg) => arg !== "--no-open");
}

describe("rvw emit --pr", () => {
  // Each case gets a repo of its own, because what is under test is the `origin` remote a bare
  // number is completed from, and a remote added to the shared fixture would leak into every
  // other case in the file.
  const repos: string[] = [];
  afterAll(() => {
    for (const path of repos) {
      rmSync(path, { recursive: true, force: true });
    }
  });

  function repoWithOrigin(origin: string | null): ForeignRepo {
    const made = minimalRepo();
    repos.push(made.path);
    if (origin !== null) {
      fixtureGit(made.path, "remote", "add", "origin", origin);
    }
    return made;
  }

  const anchor = { file: "a.txt", side: "additions", startLine: 2, endLine: 2 } as const;
  const POSTED: Draft = {
    comments: [
      { ...anchor, body: "first", postable: "Could this line say why it changed?" },
      { ...anchor, body: "second" },
      { ...anchor, body: "third" },
    ],
  };

  function emitPr(target: ForeignRepo, pr: string, draft: Draft, ...extra: string[]): string[] {
    return ["emit", draftFolder(draft, target), "--no-open", "--pr", pr, ...extra];
  }

  it("completes a bare number from an ssh origin, records it, and echoes it", async () => {
    const target = repoWithOrigin("git@github.com:acme/widgets.git");
    const out = outPath("pr.reviewer");
    const result = await runCli(emitPr(target, "42", POSTED, "--out", out));
    expect(result.code).toBe(0);
    expect((await readArtifact(out)).pr).toEqual({
      host: "github.com",
      owner: "acme",
      repo: "widgets",
      number: 42,
    });
    // Echoed like the range: the owner and repo were worked out, not typed.
    expect(result.stdout).toContain("pull request: https://github.com/acme/widgets/pull/42\n");
  });

  it("takes a URL or owner/repo#n as written, with no origin to consult", async () => {
    const target = repoWithOrigin(null);
    for (const pr of ["https://github.com/other/thing/pull/7/files", "other/thing#7"]) {
      const out = outPath("named.reviewer");
      const result = await runCli(emitPr(target, pr, POSTED, "--out", out));
      expect(result.code, pr).toBe(0);
      expect((await readArtifact(out)).pr).toEqual({
        host: "github.com",
        owner: "other",
        repo: "thing",
        number: 7,
      });
    }
  });

  it("says how many comments have no postable text — on stdout, and without moving the exit code", async () => {
    const target = repoWithOrigin("https://github.com/acme/widgets");
    const args = emitPr(target, "42", POSTED, "--out", outPath("gap.reviewer"));
    const result = await runCli(args);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("2 of 3 comments have no postable text\n");
    expect(result.stderr).toBe(`${draftLine(draftArg(args))}\n`);

    // Under --json it is a field of the success document, never a line beside it.
    const asJson = await runCli(
      emitPr(target, "42", POSTED, "--out", outPath("gap-json.reviewer"), "--json"),
    );
    expect(asJson.code).toBe(0);
    expect(JSON.parse(asJson.stdout)).toMatchObject({
      ok: true,
      pr: { host: "github.com", owner: "acme", repo: "widgets", number: 42 },
      withoutPostable: 2,
    });
  });

  it("is silent about postable text when every comment has some, and without --pr at all", async () => {
    const target = repoWithOrigin("https://github.com/acme/widgets");
    const allPosted: Draft = {
      comments: [{ ...anchor, body: "first", postable: "Could this say why?" }],
    };
    const posted = await runCli(emitPr(target, "42", allPosted, "--out", outPath("all.reviewer")));
    expect(posted.code).toBe(0);
    expect(posted.stdout).not.toContain("postable");

    // A review of one's own branch posts nothing, so its missing postables are not news.
    const own = await runCli(explicit(VALID_DRAFT, "--out", outPath("own.reviewer"), "--json"));
    expect(JSON.parse(own.stdout)).toMatchObject({
      ok: true,
      pr: null,
      withoutPostable: null,
      postableWithoutPr: 0,
    });
    expect(await readArtifact(JSON.parse(own.stdout).out)).not.toHaveProperty("pr");
  });

  it("says when comments carry postable text but no --pr names the pull request", async () => {
    // The turn-round of the gap above: text written for an author on a review that records
    // no pull request, which the app can copy but not link or post — said, never refused.
    const target = repoWithOrigin("https://github.com/acme/widgets");
    const args = emitPr(target, "42", POSTED, "--out", outPath("unlinked.reviewer"));
    const withoutPr = args.slice(0, args.indexOf("--pr"));
    const result = await runCli([...withoutPr, "--out", outPath("unlinked.reviewer")]);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain(
      "1 of 3 comments has postable text, which is for copying or for posting to a pull request — if this review is of a pull request, pass --pr so the app can link and post it; otherwise it is fine to keep\n",
    );

    const asJson = await runCli([
      ...withoutPr,
      "--out",
      outPath("unlinked-json.reviewer"),
      "--json",
    ]);
    expect(JSON.parse(asJson.stdout)).toMatchObject({
      ok: true,
      pr: null,
      withoutPostable: null,
      postableWithoutPr: 1,
    });

    // With --pr the field is null: `withoutPostable` tells that story instead.
    const linked = await runCli(
      emitPr(target, "42", POSTED, "--out", outPath("linked.reviewer"), "--json"),
    );
    expect(JSON.parse(linked.stdout)).toMatchObject({
      withoutPostable: 2,
      postableWithoutPr: null,
    });
  });

  it("exits 2 with badPullRequest when a bare number has no origin to complete it from", async () => {
    const target = repoWithOrigin(null);
    const out = outPath("none.reviewer");
    const result = await runCli(emitPr(target, "42", POSTED, "--out", out, "--json"));
    expect(result.code).toBe(2);
    const envelope = JSON.parse(result.stdout);
    expect(envelope).toMatchObject({ ok: false, error: { code: "badPullRequest" } });
    expect(envelope.error.message).toContain("origin");
    expect(envelope.error.message).toContain("owner/repo#42");
    expect(existsSync(out)).toBe(false);
  });

  it("exits 2 when origin is not on github.com, without echoing a credential in its URL", async () => {
    const target = repoWithOrigin("https://oauth2:s3cret@gitlab.com/acme/widgets.git");
    const out = outPath("gitlab.reviewer");
    const result = await runCli(emitPr(target, "42", POSTED, "--out", out));
    expect(result.code).toBe(2);
    expect(result.stderr).toContain("https://gitlab.com/acme/widgets.git");
    expect(result.stderr).toContain("only github.com is supported");
    expect(result.stderr).not.toContain("s3cret");
    expect(existsSync(out)).toBe(false);
  });

  it("asks ssh about an aliased ssh origin, and refuses it when ssh does not map it to github.com", async () => {
    // `.invalid` is reserved, so no reader's ssh configuration maps it anywhere: ssh -G answers
    // with the alias itself (or cannot run at all), and either way it is not GitHub.
    const target = repoWithOrigin("git@rvw-alias.invalid:acme/widgets.git");
    const result = await runCli(emitPr(target, "42", POSTED, "--json"));
    expect(result.code).toBe(2);
    const envelope = JSON.parse(result.stdout);
    expect(envelope).toMatchObject({ ok: false, error: { code: "badPullRequest" } });
    expect(envelope.error.message).toContain(
      "origin is git@rvw-alias.invalid:acme/widgets.git, not a github.com repository",
    );
  });

  it("exits 2 when origin is on github.com but names no owner/repo", async () => {
    const target = repoWithOrigin("https://github.com/acme");
    const result = await runCli(emitPr(target, "42", POSTED, "--json"));
    expect(result.code).toBe(2);
    const envelope = JSON.parse(result.stdout);
    expect(envelope).toMatchObject({ ok: false, error: { code: "badPullRequest" } });
    expect(envelope.error.message).toContain("names no github.com owner/repo");
    expect(envelope.error.message).toContain("owner/repo#42");
  });

  it("redacts a password holding an @ in its entirety, not up to the first one", async () => {
    const target = repoWithOrigin("https://user:p@ss@gitlab.com/acme/widgets.git");
    const result = await runCli(emitPr(target, "42", POSTED));
    expect(result.code).toBe(2);
    expect(result.stderr).toContain("origin is https://gitlab.com/acme/widgets.git,");
    expect(result.stderr).not.toContain("ss@");
  });

  it("never echoes a credential carried in the --pr value it refuses", async () => {
    const target = repoWithOrigin(null);
    const result = await runCli(
      emitPr(target, "https://glpat-SECRET@gitlab.com/o/r/-/merge_requests/1", POSTED),
    );
    expect(result.code).toBe(2);
    expect(result.stderr).toContain("--pr https://gitlab.com/o/r/-/merge_requests/1 is not");
    expect(result.stderr).not.toContain("SECRET");
  });

  it("exits 2 on a value that names no pull request, before reading the draft", async () => {
    const target = repoWithOrigin("git@github.com:acme/widgets.git");
    for (const pr of ["acme/widgets", "0", "https://gitlab.com/acme/widgets/-/merge_requests/1"]) {
      const result = await runCli([
        "emit",
        "--repo",
        target.path,
        "--draft",
        join(root, "no-such-draft.json"),
        "--no-open",
        "--pr",
        pr,
        "--json",
      ]);
      expect(result.code, pr).toBe(2);
      // The flag is refused, not the draft that was never read.
      expect(JSON.parse(result.stdout), pr).toMatchObject({
        ok: false,
        error: { code: "badPullRequest" },
      });
    }
  });
});
