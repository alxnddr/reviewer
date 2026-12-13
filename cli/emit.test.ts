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
import { errorMessage } from "../src/shared/errors";
import type { ReviewArtifact } from "../src/shared/review";
import { emitReviewArtifact } from "../src/tools/review-emit";
import { draftLine, readDraft } from "./commands/emit";
import { capturePatch } from "./git";
import {
  deprecationLines,
  FIXTURE_ENV,
  fixtureGit,
  minimalRepo,
  runCli,
  type ForeignRepo,
} from "./fixtures";
import { loadReview } from "../src/shared/node/review-store/read";
import type { Deprecation } from "./warnings";

/** The JSON forms these runs use are deprecated (`cli/warnings.ts`): a JSON draft, and an `--out`
 * naming a `.reviewer.json`. Each says so on every run, first, and as a `warnings` entry. */
const JSON_OUTPUT: Deprecation = { kind: "deprecated", use: "jsonOutput" };
const JSON_DRAFT: Deprecation = { kind: "deprecated", use: "jsonDraft" };
const JSON_DEPRECATIONS = deprecationLines("jsonOutput", "jsonDraft");

// `rvw emit` driven against a real git fixture — the only honest proof of the contract: bytes
// reach disk only on a clean gate pass, exit 0/1/2 hold, the written artifact is byte-identical
// to what the pure `emitReviewArtifact` core assembles for the same inputs, and the range
// nobody typed is the range the agent meant.
//
// The fixture is deliberately shaped so the defaults have something to get *wrong*: two
// branches, so a defaulted `--head` must pick the checked-out one and a defaulted `--base` must
// find the fork point rather than the tip. Fixture construction is isolated from the
// developer's git config.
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

type Draft = { comments?: unknown; layers?: unknown; overview?: unknown };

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

function draftFile(draft: Draft): string {
  const dir = mkdtempSync(join(tmpdir(), "reviewer-emit-draft-"));
  const file = join(dir, "draft.json");
  writeFileSync(file, JSON.stringify(draft));
  return file;
}

function outPath(name: string): string {
  return join(mkdtempSync(join(tmpdir(), "reviewer-emit-out-")), name);
}

/** The explicit-range invocation, so a test that is about something *else* states the range
 * once. `--no-open` everywhere: see the file header. */
/** The draft file an `explicit` or `emitPr` call names. */
function draftArg(args: readonly string[]): string {
  return args[args.indexOf("--draft") + 1] ?? "";
}

function explicit(draft: Draft, ...extra: readonly string[]): string[] {
  return [
    "emit",
    "--repo",
    repo,
    "--base",
    baseSha,
    "--head",
    headSha,
    "--draft",
    draftFile(draft),
    "--no-open",
    ...extra,
  ];
}

function readArtifact(path: string): ReviewArtifact {
  return JSON.parse(readFileSync(path, "utf8")) as ReviewArtifact;
}

describe("rvw emit", () => {
  it("writes the artifact and exits 0 on a valid draft", async () => {
    const out = outPath("change.reviewer.json");
    const result = await runCli(explicit(VALID_DRAFT, "--out", out));
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("written");
    expect(existsSync(out)).toBe(true);
    // Refs-only: the written artifact carries no embedded patch — the app re-derives
    // the diff from the recorded repo/refs on open.
    expect(readArtifact(out)).not.toHaveProperty("patch");
  });

  it("carries the diff into the file under --embed-patch, and says it did", async () => {
    // The CI handoff: the artifact has to be readable on a machine that has neither this
    // checkout path nor these refs, so the diff rides inside it. Proven against the same
    // capture the gate used, through the real `git` the fixture repo answers with.
    const out = outPath("portable.reviewer.json");
    const result = await runCli(explicit(VALID_DRAFT, "--out", out, "--embed-patch"));
    expect(result.code).toBe(0);

    const captured = capturePatch(FIXTURE_ENV, repo, baseSha, headSha);
    expect(captured.ok).toBe(true);
    if (!captured.ok) return;
    expect(readArtifact(out).patch).toBe(captured.patch);

    // Reported, not silent: which of the two forms was written changes what the app can do
    // with it, so a caller must never have to open the file to find out which one they got.
    expect(result.stdout).toContain("opens without the repo");
    const asJson = await runCli(
      explicit(VALID_DRAFT, "--out", outPath("p.reviewer.json"), "--embed-patch", "--json"),
    );
    expect(JSON.parse(asJson.stdout)).toMatchObject({ ok: true, embedded: true });
  });

  it("reports embedded: false when the flag was not given, so the default is legible too", async () => {
    const result = await runCli(
      explicit(VALID_DRAFT, "--out", outPath("plain.reviewer.json"), "--json"),
    );
    expect(JSON.parse(result.stdout)).toMatchObject({ ok: true, embedded: false });
    expect(result.stdout).not.toContain("opens without the repo");
  });

  it("echoes the resolved repo and range, so a defaulted one is never silent", async () => {
    const out = outPath("echo.reviewer.json");
    const result = await runCli(explicit(VALID_DRAFT, "--out", out));
    expect(result.stdout).toContain(`${repo}: ${baseSha}...${headSha}`);
    // A given --base is the caller's own decision, so there is no fork point to explain.
    expect(result.stdout).not.toContain("fork point");
    const asJson = await runCli(
      explicit(VALID_DRAFT, "--out", outPath("e.reviewer.json"), "--json"),
    );
    expect(JSON.parse(asJson.stdout)).toMatchObject({ ok: true, baseFrom: null });

    const defaulted = await runCli(
      ["emit", "--draft", draftFile(VALID_DRAFT), "--no-open", "--out", outPath("d.reviewer.json")],
      { cwd: repo },
    );
    expect(defaulted.stdout).toContain("base: the fork point with main");
  });

  it("carries an authored overview into the artifact, and gates its links too", async () => {
    const out = outPath("tour.reviewer.json");
    const withTour: Draft = {
      ...VALID_DRAFT,
      overview: {
        title: "Rewrite line 2",
        body: "Starts in `alpha.ts`, lands in [beta](beta.ts).",
      },
    };
    const result = await runCli(explicit(withTour, "--out", out));
    expect(result.code).toBe(0);
    expect(readArtifact(out).overview).toEqual(withTour.overview);

    // A link to a path outside the diff is refused exactly like one in a layer
    // description — and nothing reaches disk.
    const dead = outPath("dead.reviewer.json");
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

  it("reads the overview body from --body, gating it with problems at the file's own lines", async () => {
    const dir = mkdtempSync(join(tmpdir(), "reviewer-emit-body-"));
    const body = join(dir, "overview.md");
    const text =
      "Rewrites \"line 2\" in [alpha](alpha.ts:2).\n\n<Callout tone='risk'>\nNothing else moves.\n</Callout>\n";
    writeFileSync(body, text);
    const draft: Draft = { ...VALID_DRAFT, overview: { title: "Rewrite line 2" } };
    const out = outPath("body.reviewer.json");
    const written = await runCli(explicit(draft, "--out", out, "--body", body));
    expect(written.code).toBe(0);
    expect(readArtifact(out).overview).toEqual({ title: "Rewrite line 2", body: text });

    // A problem in the file is located in the file: line 3, where the bad tag opens.
    const broken = join(dir, "broken.md");
    writeFileSync(broken, "Intro.\n\n<Callout tone='loud'>\nx\n</Callout>\n");
    const refused = await runCli(
      explicit(draft, "--out", outPath("broken.reviewer.json"), "--body", broken),
    );
    expect(refused.code).toBe(1);
    expect(refused.stderr).toContain("overview body 3:1 <Callout> tone:");

    // The same file, checked against the written artifact in place of the body it carries.
    const checked = await runCli(["check", out, "--body", broken]);
    expect(checked.code).toBe(1);
    expect(checked.stderr).toContain("overview body 3:1 <Callout> tone:");
    expect((await runCli(["check", out, "--body", body])).code).toBe(0);
  });

  it("refuses --body beside a draft body, and an unreadable --body, as cannot-run", async () => {
    const dir = mkdtempSync(join(tmpdir(), "reviewer-emit-body-"));
    const body = join(dir, "overview.md");
    writeFileSync(body, "Body.\n");
    const both: Draft = { ...VALID_DRAFT, overview: { title: "T", body: "Inline." } };
    const conflict = await runCli(
      explicit(both, "--out", outPath("both.reviewer.json"), "--body", body, "--json"),
    );
    expect(conflict.code).toBe(2);
    expect(JSON.parse(conflict.stdout)).toMatchObject({
      ok: false,
      error: { code: "bodyConflict" },
    });

    const missing = await runCli(
      explicit(
        VALID_DRAFT,
        "--out",
        outPath("missing.reviewer.json"),
        "--body",
        join(dir, "no.md"),
      ),
    );
    expect(missing.code).toBe(2);
    expect(missing.stderr).toContain("cannot read --body");
  });

  it("writes an over-long overview, exits 0, and says so as a warning — text and --json", async () => {
    const long: Draft = {
      ...VALID_DRAFT,
      overview: { title: "Long", body: Array.from({ length: 450 }, () => "word").join(" ") },
    };
    const out = outPath("long.reviewer.json");
    const text = await runCli(explicit(long, "--out", out));
    expect(text.code).toBe(0);
    expect(existsSync(out)).toBe(true);
    expect(text.stderr).toMatch(/^warning: the overview body is 450 words/mu);

    const json = await runCli(explicit(long, "--out", outPath("long2.reviewer.json"), "--json"));
    expect(json.code).toBe(0);
    expect(JSON.parse(json.stdout)).toMatchObject({
      ok: true,
      warnings: [JSON_OUTPUT, JSON_DRAFT, { kind: "overviewLong", words: 450 }],
    });
  });

  it("places a <Diff> slice against the real diff: writes one that places, refuses one that does not", async () => {
    // alpha.ts line 2 is the rewritten line (VALID_DRAFT's own anchor), so a slice of it
    // places; line 999 is in no hunk.
    const slice = (at: string): Draft => ({
      ...VALID_DRAFT,
      overview: { title: "T", body: `The rewrite.\n\n<Diff at='${at}' title='Line 2' />` },
    });
    const out = outPath("slice.reviewer.json");
    const placed = await runCli(explicit(slice("alpha.ts:2"), "--out", out));
    expect(placed.code).toBe(0);
    expect(readArtifact(out).overview?.body).toContain("<Diff at='alpha.ts:2'");

    const dead = outPath("slice-dead.reviewer.json");
    const refused = await runCli(explicit(slice("alpha.ts:999"), "--out", dead));
    expect(refused.code).toBe(1);
    expect(refused.stderr).toContain("overview body 3:1 <Diff> at does not place in the diff");
    expect(existsSync(dead)).toBe(false);
  });

  it("reads code outside the diff at the head: writes what is there, refuses what is not", async () => {
    // gamma.ts is unchanged — not in the diff — and has three lines at the head.
    const outside = (body: string): Draft => ({ ...VALID_DRAFT, overview: { title: "T", body } });
    const out = outPath("outside.reviewer.json");
    const args = explicit(
      outside("Leans on [the helper](gamma.ts:2-3).\n\n<Code at='gamma.ts:1-3' title='Gamma' />"),
      "--out",
      out,
    );
    const written = await runCli(args);
    expect(written.code).toBe(0);
    expect(written.stderr).toBe(`${JSON_DEPRECATIONS}${draftLine(draftArg(args))}\n`);

    const beyond = outPath("outside-beyond.reviewer.json");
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
    const out = outPath("outside-unread.reviewer.json");
    const draft: Draft = {
      ...VALID_DRAFT,
      overview: { title: "T", body: "Leans on [the helper](gamma.ts:2)." },
    };
    expect((await runCli(explicit(draft, "--out", out))).code).toBe(0);
    // Hand-edit the recorded head to a commit this repository does not have.
    const artifact = readArtifact(out);
    writeFileSync(out, JSON.stringify({ ...artifact, reviewedHead: "0".repeat(40) }));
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
    const dead = outPath("reladraw-dead.reviewer.json");
    // The fence opens on the body's line 3, so reladraw's line 2 is the body's line 5.
    const refused = await runCli(
      explicit(fenced('node a "A"\nnode b "B" right of nowhere'), "--out", dead),
    );
    expect(refused.code).toBe(1);
    expect(refused.stderr).toContain("overview body 5:1 the reladraw diagram does not draw:");
    expect(refused.stderr).toContain('"nowhere"');
    expect(existsSync(dead)).toBe(false);

    // A colour written by hand draws, so it is written — and said, as a warning, in both forms.
    const out = outPath("reladraw.reviewer.json");
    const colored = fenced('node a "A" fill: #ff00ff\nnode b "B" right of a\nedge a -> b');
    const written = await runCli(explicit(colored, "--out", out));
    expect(written.code).toBe(0);
    expect(existsSync(out)).toBe(true);
    expect(written.stderr).toMatch(/^warning: overview body 4:1 reladraw diagram: fill: #ff00ff/mu);

    const json = await runCli(
      explicit(colored, "--out", outPath("reladraw2.reviewer.json"), "--json"),
    );
    expect(json.code).toBe(0);
    expect(JSON.parse(json.stdout)).toMatchObject({
      ok: true,
      warnings: [
        JSON_OUTPUT,
        JSON_DRAFT,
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
    const out = outPath("postable.reviewer.json");
    const postable = "Could [this line](alpha.ts:2) say why it changed?";
    const result = await runCli(
      explicit({ ...VALID_DRAFT, comments: [{ ...comment, postable }] }, "--out", out),
    );
    expect(result.code).toBe(0);
    expect(readArtifact(out).comments[0]?.postable).toBe(postable);

    // Posted, a dead reference is a broken link in front of the change's author, so the gate
    // refuses it in `postable` as it does in the overview — and nothing reaches disk.
    const dead = outPath("dead-postable.reviewer.json");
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

  it("writes an artifact byte-identical to what the pure emit core assembles", async () => {
    const out = outPath("parity.reviewer.json");
    await runCli(explicit(VALID_DRAFT, "--out", out));

    // The file `rvw emit` wrote must equal the pure core's bytes for the same
    // repo/refs/patch/draft (same `JSON.stringify(candidate, null, 2)`).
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
    expect(readFileSync(out, "utf8")).toBe(expected.bytes);
  });

  it("writes nothing and exits 1 with the locator on a mis-anchored draft, naming the draft", async () => {
    const out = outPath("bad.reviewer.json");
    const draft = draftFile(MIS_ANCHORED_DRAFT);
    const result = await runCli([
      "emit",
      "--repo",
      repo,
      "--base",
      baseSha,
      "--head",
      headSha,
      "--draft",
      draft,
      "--no-open",
      "--out",
      out,
    ]);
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
    const out = outPath("existing.reviewer.json");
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

  it("exits 2 when --out does not end .reviewer.json, before any capture", async () => {
    const result = await runCli(explicit(VALID_DRAFT, "--out", outPath("change.json")));
    expect(result.code).toBe(2);
    expect(result.stderr).toContain(".reviewer.json");
  });

  it("exits 2 on an unreadable draft rather than a stack trace", async () => {
    const result = await runCli([
      "emit",
      "--repo",
      repo,
      "--base",
      baseSha,
      "--head",
      headSha,
      "--draft",
      join(root, "no-such-draft.json"),
      "--no-open",
      "--out",
      outPath("change.reviewer.json"),
    ]);
    expect(result.code).toBe(2);
    expect(result.stderr).toContain("cannot read draft");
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
    const out = outPath("dry.reviewer.json");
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
    const written = await runCli(explicit(tour, "--out", outPath("words.reviewer.json")));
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

describe("rvw emit — whole-file ranges", () => {
  it("expands { file } into the file's hunks and writes the expanded form", async () => {
    const out = outPath("whole.reviewer.json");
    const draft: Draft = {
      layers: [
        { label: "Alpha", ranges: [{ file: "alpha.ts", note: "all of it" }] },
        { label: "Beta", ranges: [{ file: "beta.ts" }] },
      ],
    };
    const result = await runCli(explicit(draft, "--out", out, "--json"));
    expect(result.code).toBe(0);
    // Every changed line is in a layer: the expansion covers the whole file on both sides.
    expect(JSON.parse(result.stdout)).toMatchObject({
      coverage: expect.objectContaining({ complete: true, files: [] }),
    });
    const written = readArtifact(out);
    expect(written.layers[0]?.ranges).toEqual([
      { file: "alpha.ts", note: "all of it", side: "deletions", startLine: 1, endLine: 3 },
      { file: "alpha.ts", side: "additions", startLine: 1, endLine: 4 },
    ]);
    expect(written.layers[1]?.ranges).toEqual([
      { file: "beta.ts", side: "additions", startLine: 1, endLine: 2 },
    ]);
  });

  it("refuses a file not in the diff, naming the layer", async () => {
    const result = await runCli(
      explicit(
        { layers: [{ label: "A", children: [{ label: "B", ranges: [{ file: "gamma.ts" }] }] }] },
        "--dry-run",
      ),
    );
    expect(result.code).toBe(1);
    expect(result.stderr).toContain(
      "layer 1.1, range 1 names the whole of gamma.ts, which is not in the diff",
    );
  });
});

describe("rvw emit — the range nobody typed", () => {
  it("defaults --repo to the cwd's toplevel, --head to the checked-out branch, --base to the fork point", async () => {
    // The agent is standing in the repo it just reviewed; every flag it has to type about that
    // repo is a flag it can get wrong. Driven from inside the repo — the context's cwd, not a
    // `process.chdir` every other test in the worker would have shared — with no range at all.
    const out = outPath("defaults.reviewer.json");
    const result = await runCli(
      ["emit", "--draft", draftFile(VALID_DRAFT), "--no-open", "--out", out, "--json"],
      { cwd: repo },
    );
    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({
      ok: true,
      repo,
      // `main` is where `feature` forked, and its tip is the base commit.
      base: baseSha,
      // A branch, stored as a branch: the review is meant to follow it.
      head: "feature",
      // ...and which ref that fork point was measured from, since the sha alone cannot say.
      baseFrom: "main",
    });
    // ...and the commit that branch pointed at, recorded beside it. This is the case the
    // field exists for: `head` alone cannot say which commit was reviewed, because tomorrow
    // it names a different one.
    expect(readArtifact(out)).toMatchObject({ head: "feature", reviewedHead: headSha });
  });

  it("records the reviewed head for a sha-pinned range too, where it merely agrees", async () => {
    // Stated as its own case because the alternative — writing it only when `head` is a name —
    // is a conditional on both sides of the wire to save one line in the file.
    const out = outPath("pinned.reviewer.json");
    const result = await runCli(explicit(VALID_DRAFT, "--out", out));
    expect(result.code).toBe(0);
    expect(readArtifact(out)).toMatchObject({ head: headSha, reviewedHead: headSha });
  });

  it("resolves a rev expression to a sha rather than refusing it", async () => {
    // `HEAD~1`, `v1^`, a short sha: all things git resolves and an agent will type. The old
    // refusal ("not a valid ref") sent the agent to pre-resolve them by hand.
    const out = outPath("revexpr.reviewer.json");
    const result = await runCli([
      "emit",
      "--repo",
      repo,
      "--base",
      "HEAD~1",
      "--head",
      headSha.slice(0, 8),
      "--draft",
      draftFile(VALID_DRAFT),
      "--no-open",
      "--out",
      out,
      "--json",
    ]);
    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ ok: true, base: baseSha, head: headSha });
    expect(readArtifact(out)).toMatchObject({ base: baseSha, head: headSha });
  });

  it("never lets HEAD or @ reach the artifact — they name a different commit every read", async () => {
    // The one ref that used to get through: `--head HEAD` was accepted as a "branch name" and
    // written verbatim, so the app re-derived it at open time and the review silently repointed
    // to whatever was checked out then.
    for (const moving of ["HEAD", "@"]) {
      const out = outPath(`moving-${moving === "@" ? "at" : "head"}.reviewer.json`);
      const result = await runCli([
        "emit",
        "--repo",
        repo,
        "--base",
        baseSha,
        "--head",
        moving,
        "--draft",
        draftFile(VALID_DRAFT),
        "--no-open",
        "--out",
        out,
      ]);
      expect(result.code).toBe(0);
      const artifact = readArtifact(out);
      expect(artifact.head).toBe(headSha);
      expect(artifact.head).not.toBe(moving);
    }
  });

  it("pins a base that is not a local branch, and follows one that is", async () => {
    // A base is a fixed point, so a tag or a remote-tracking ref becomes the sha it named. A
    // local branch stays a name: that is the ref a reader is meant to follow.
    fixtureGit(repo, "tag", "v1", baseSha);
    const tagged = outPath("tagged.reviewer.json");
    const byTag = await runCli([
      "emit",
      "--repo",
      repo,
      "--base",
      "v1",
      "--head",
      "feature",
      "--draft",
      draftFile(VALID_DRAFT),
      "--no-open",
      "--out",
      tagged,
    ]);
    expect(byTag.code).toBe(0);
    expect(readArtifact(tagged)).toMatchObject({ base: baseSha, head: "feature" });
  });

  it("exits 2 with badRef on a revision the repo cannot resolve, and on one that could be a flag", async () => {
    const unknown = await runCli([
      "emit",
      "--repo",
      repo,
      "--base",
      "no-such-branch",
      "--draft",
      draftFile(VALID_DRAFT),
      "--no-open",
      "--json",
    ]);
    expect(unknown.code).toBe(2);
    expect(JSON.parse(unknown.stdout)).toMatchObject({ ok: false, error: { code: "badRef" } });

    // Validated before the spawn, as every ref-bearing path in this codebase is: a leading `-`
    // is the injection-critical shape, and `--base=…` is how it would get past the scanner and
    // reach us as a value. It never reaches `git`.
    const flagShaped = await runCli([
      "emit",
      "--repo",
      repo,
      "--base=--upload-pack=evil",
      "--draft",
      draftFile(VALID_DRAFT),
      "--no-open",
      "--json",
    ]);
    expect(flagShaped.code).toBe(2);
    expect(JSON.parse(flagShaped.stdout)).toMatchObject({ ok: false, error: { code: "badRef" } });
  });
});

describe("rvw emit — the draft", () => {
  it("presents a comments-only draft, and a layers-only one", async () => {
    // Layers are the product's differentiator, not the price of entry: an agent arriving with
    // six findings from its own review command must be able to show them.
    const commentsOnly = outPath("comments.reviewer.json");
    const withComments = await runCli(
      explicit({ comments: VALID_DRAFT.comments }, "--out", commentsOnly),
    );
    expect(withComments.code).toBe(0);
    expect(readArtifact(commentsOnly)).not.toHaveProperty("layers");

    const layersOnly = outPath("layers.reviewer.json");
    const withLayers = await runCli(explicit({ layers: VALID_DRAFT.layers }, "--out", layersOnly));
    expect(withLayers.code).toBe(0);
    expect(readArtifact(layersOnly)).not.toHaveProperty("comments");
  });

  it("refuses a draft that presents nothing, before it spawns git, and points at the guide", async () => {
    const result = await runCli(explicit({}, "--json"));
    expect(result.code).toBe(2);
    expect(JSON.parse(result.stdout)).toMatchObject({
      ok: false,
      error: { code: "draftEmpty" },
    });
    expect(result.stdout).toContain("rvw skills present-review");
  });

  it("refuses a top-level key it would otherwise have dropped, writing nothing", async () => {
    // `"layer"` for `"layers"`: before, emit picked out its three keys, never read this one,
    // and wrote a review with no walkthrough at exit 0.
    const out = outPath("typo.reviewer.json");
    const result = await runCli(
      explicit(
        { comments: VALID_DRAFT.comments, layer: VALID_DRAFT.layers } as Draft,
        "--out",
        out,
      ),
    );
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('schema: layer — unknown key "layer"');
    expect(existsSync(out)).toBe(false);
  });

  it("refuses the range keys emit fills in itself, saying so", async () => {
    const result = await runCli(
      explicit({ ...VALID_DRAFT, repo, base: "main" } as Draft, "--json"),
    );
    expect(result.code).toBe(1);
    const outcome = JSON.parse(result.stdout) as { ok: false; problems: unknown[] };
    expect(outcome.problems).toEqual([
      {
        kind: "schema",
        path: "repo",
        message: '"repo" is filled in by rvw emit — remove it from the draft',
      },
      {
        kind: "schema",
        path: "base",
        message: '"base" is filled in by rvw emit — remove it from the draft',
      },
    ]);
  });

  it("refuses a stray key on a comment, a range, a nested layer and the overview, located", async () => {
    // Comments, ranges and the overview are plain objects in the artifact schema, so these
    // passed the gate and were written into the file, to vanish when the app opened it.
    const draft = {
      overview: { title: "T", body: "B", summary: "not a field" },
      comments: [{ ...(VALID_DRAFT.comments as object[])[0], suggestion: "use x" }],
      layers: [
        {
          label: "Walk",
          ranges: [{ file: "alpha.ts", side: "additions", startLine: 2, endLine: 2, why: "w" }],
          children: [
            {
              label: "Inner",
              ranges: [{ file: "beta.ts", side: "additions", startLine: 1, endLine: 2 }],
              order: 1,
            },
          ],
        },
      ],
    };
    const result = await runCli(explicit(draft as Draft, "--json"));
    expect(result.code).toBe(1);
    const outcome = JSON.parse(result.stdout) as {
      ok: false;
      problems: { kind: string; path: string }[];
    };
    // Each typo once: a nested layer's stray key is also the strict layer schema's to refuse,
    // and the two reports of it are folded into this one.
    expect(outcome.problems.map((problem) => problem.path)).toEqual([
      "overview.summary",
      "comments[0].suggestion",
      "layers[0].ranges[0].why",
      "layers[0].children[0].order",
    ]);
  });

  it("reports its unknown keys beside the gate's other problems, all in one run", async () => {
    const draft = {
      comments: [
        { file: "alpha.ts", side: "additions", startLine: 999, endLine: 999, body: "x", line: 9 },
      ],
    };
    const result = await runCli(explicit(draft as Draft, "--json"));
    expect(result.code).toBe(1);
    const outcome = JSON.parse(result.stdout) as { problems: { kind: string }[] };
    expect(outcome.problems.map((problem) => problem.kind)).toEqual([
      "schema",
      "commentAnchorOutdated",
    ]);
  });
});

describe("rvw emit — a draft nested deeper than any review", () => {
  // The draft's own read is the first thing in `rvw emit` that holds the whole document, and the
  // key walk and the artifact's assembly after it both recurse as deep as it goes: a draft 100000
  // levels deep threw `RangeError` out of the command (exit 2, a stack trace) where one 101 deep
  // was refused with a sentence. Written as text, because `JSON.stringify` cannot write them.

  /** `count` arrays, each inside the last, as JSON text. */
  const nestedArrays = (count: number): string => `${"[".repeat(count)}${"]".repeat(count)}`;
  /** A draft's text with `marker`'s JSON string replaced by `json`. */
  const withJsonAt = (draft: Draft, marker: string, json: string): string =>
    JSON.stringify(draft).replace(JSON.stringify(marker), json);
  /** A comment with a key the review has no place for, holding `marker`. */
  const commentWith = (marker: string): Draft => ({
    comments: [{ ...(VALID_DRAFT.comments as object[])[0], deep: marker }],
  });
  /** The draft handed in on stdin, the way an agent hands it. */
  const piped = (bytes: string) => ({ readStdin: () => ({ ok: true as const, bytes }) });
  const TOO_DEEP = {
    kind: "refused",
    label: "draft stdin",
    problems: [
      {
        kind: "schema",
        path: "",
        message: "The file nests more than 100 levels deep, and no review does.",
      },
    ],
  };
  const LEVELS = 100_000;
  /** What `JSON.parse` itself says about `text`, which the refusal quotes. */
  const jsonParseMessage = (text: string): string => {
    try {
      JSON.parse(text);
    } catch (error) {
      return errorMessage(error);
    }
    throw new Error(`${text} parsed`);
  };

  it("refuses 100000 levels under a comment's unknown key as a problem, without recursing", () => {
    expect(
      readDraft(piped(withJsonAt(commentWith("DEEP"), "DEEP", nestedArrays(LEVELS))), "-"),
    ).toEqual(TOO_DEEP);
  });

  it("refuses 100000 levels under the overview's unknown key as a problem", () => {
    const draft: Draft = { overview: { title: "T", body: "B", deep: "DEEP" } };
    expect(readDraft(piped(withJsonAt(draft, "DEEP", nestedArrays(LEVELS))), "-")).toEqual(
      TOO_DEEP,
    );
  });

  it("refuses an outline of layer children 100000 levels deep as a problem", () => {
    const groups = LEVELS / 2;
    const outline = `[${'{"label":"Group","children":['.repeat(groups)}{"label":"Leaf"}${"]}".repeat(groups)}]`;
    expect(readDraft(piped(withJsonAt({ layers: "OUTLINE" }, "OUTLINE", outline)), "-")).toEqual(
      TOO_DEEP,
    );
  });

  it("reads a draft exactly at the bound and leaves it to the key check and the gate", () => {
    // The draft is 1 + comments 2 + comment 3; 97 arrays more makes 100 levels, and 98 is one past.
    const at = (count: number): string =>
      withJsonAt(commentWith("DEEP"), "DEEP", nestedArrays(count));
    expect(readDraft(piped(at(97)), "-")).toMatchObject({
      kind: "read",
      keyProblems: [{ kind: "schema", path: "comments[0].deep" }],
    });
    expect(readDraft(piped(at(98)), "-")).toEqual(TOO_DEEP);
  });

  it("keeps a draft that is not JSON a cannot-run, in the words it always had", () => {
    expect(readDraft(piped("{"), "-")).toEqual({
      kind: "unreadable",
      error: {
        code: "draftUnreadable",
        message: `draft stdin is not valid JSON: ${jsonParseMessage("{")}`,
      },
    });
  });

  it("refuses it through the command with exit 1 and the sentence, writing nothing", async () => {
    // Not through `explicit`, which writes its draft with `JSON.stringify`.
    const out = outPath("deep.reviewer.json");
    const dir = mkdtempSync(join(tmpdir(), "reviewer-emit-deep-"));
    const draft = join(dir, "draft.json");
    writeFileSync(draft, withJsonAt(commentWith("DEEP"), "DEEP", nestedArrays(LEVELS)));
    const deep = await runCli([
      "emit",
      "--repo",
      repo,
      "--base",
      baseSha,
      "--head",
      headSha,
      "--draft",
      draft,
      "--no-open",
      "--out",
      out,
    ]);
    expect(deep).toEqual({
      code: 1,
      stdout: "",
      stderr: `${JSON_DEPRECATIONS}draft ${draft} refused: 1 problem(s) — nothing written\n  - schema: (root) — The file nests more than 100 levels deep, and no review does.\n`,
    });
    expect(existsSync(out)).toBe(false);
  });

  it("refuses an artifact as deep through `check --body` as a problem, not a stack trace", async () => {
    // `--body` folds the body into the artifact and writes it back with `JSON.stringify`, which
    // recurses: before it read through the shared bound, this threw `RangeError` (exit 2).
    const dir = mkdtempSync(join(tmpdir(), "reviewer-check-deep-"));
    const artifact = join(dir, "deep.reviewer.json");
    const body = join(dir, "overview.md");
    writeFileSync(
      artifact,
      JSON.stringify({ repo, base: baseSha, head: headSha, deep: "DEEP" }).replace(
        JSON.stringify("DEEP"),
        nestedArrays(LEVELS),
      ),
    );
    writeFileSync(body, "The overview.\n");
    expect(await runCli(["check", artifact, "--body", body])).toEqual({
      code: 1,
      stdout: "",
      stderr: `${deprecationLines("bodyFlag")}${artifact}: 1 problem(s) — not ready\n  - schema: (root) — The file nests more than 100 levels deep, and no review does.\n`,
    });
  });
});

describe("rvw emit — layer coverage", () => {
  it("says which changed lines no layer covers, by file and side, without moving the exit", async () => {
    // VALID_DRAFT's layer covers alpha.ts addition 2 and beta.ts whole, and nothing on the
    // deletions side: the removed line 2 and the appended line 4 are the gap. That shape — an
    // additions-only range beside a rewrite — is the one authors miss.
    const result = await runCli(explicit(VALID_DRAFT, "--out", outPath("cov.reviewer.json")));
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("1 added and 1 removed line(s) are in no layer");
    expect(result.stdout).toContain("  alpha.ts: deletions 2; additions 4");

    const asJson = await runCli(
      explicit(VALID_DRAFT, "--out", outPath("covj.reviewer.json"), "--json"),
    );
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
    const result = await runCli(explicit(full, "--out", outPath("full.reviewer.json")));
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("layers cover every changed line (5)");
  });

  it("is silent about coverage for a comments-only review, which claims no walkthrough", async () => {
    const result = await runCli(
      explicit({ comments: VALID_DRAFT.comments }, "--out", outPath("c.reviewer.json")),
    );
    expect(result.stdout).not.toContain("layers cover");
    const asJson = await runCli(
      explicit({ comments: VALID_DRAFT.comments }, "--out", outPath("cj.reviewer.json"), "--json"),
    );
    expect(JSON.parse(asJson.stdout)).toMatchObject({ ok: true, coverage: null });
  });

  it("refuses a draft that is not a JSON object", async () => {
    const dir = mkdtempSync(join(tmpdir(), "reviewer-emit-bad-"));
    const bad = join(dir, "draft.json");
    writeFileSync(bad, '"just a string"');
    const result = await runCli([
      "emit",
      "--repo",
      repo,
      "--base",
      baseSha,
      "--head",
      headSha,
      "--draft",
      bad,
      "--no-open",
      "--json",
    ]);
    expect(result.code).toBe(2);
    expect(JSON.parse(result.stdout)).toMatchObject({
      ok: false,
      error: { code: "draftUnreadable" },
    });
  });
});

describe("rvw emit — presenting it", () => {
  it("does not launch under --no-open, and says so under --json", async () => {
    const out = outPath("quiet.reviewer.json");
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
    const out = outPath("presented.reviewer.json");
    const result = await runCli(explicitOpen(VALID_DRAFT, "--out", out), { platform: "linux" });
    expect(result.code).toBe(0);
    expect(existsSync(out)).toBe(true);
    expect(result.stdout).toContain("written");
    expect(result.stderr).toContain("linux");
    expect(result.stderr).toContain(`rvw open ${out}`);

    const asJson = await runCli(
      explicitOpen(VALID_DRAFT, "--out", outPath("j.reviewer.json"), "--json"),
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
    return [
      "emit",
      "--repo",
      target.path,
      "--base",
      target.base,
      "--head",
      target.head,
      "--draft",
      draftFile(draft),
      "--no-open",
      "--pr",
      pr,
      ...extra,
    ];
  }

  it("completes a bare number from an ssh origin, records it, and echoes it", async () => {
    const target = repoWithOrigin("git@github.com:acme/widgets.git");
    const out = outPath("pr.reviewer.json");
    const result = await runCli(emitPr(target, "42", POSTED, "--out", out));
    expect(result.code).toBe(0);
    expect(readArtifact(out).pr).toEqual({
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
      const out = outPath("named.reviewer.json");
      const result = await runCli(emitPr(target, pr, POSTED, "--out", out));
      expect(result.code, pr).toBe(0);
      expect(readArtifact(out).pr).toEqual({
        host: "github.com",
        owner: "other",
        repo: "thing",
        number: 7,
      });
    }
  });

  it("says how many comments have no postable text — on stdout, and without moving the exit code", async () => {
    const target = repoWithOrigin("https://github.com/acme/widgets");
    const args = emitPr(target, "42", POSTED, "--out", outPath("gap.reviewer.json"));
    const result = await runCli(args);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("2 of 3 comments have no postable text\n");
    expect(result.stderr).toBe(`${JSON_DEPRECATIONS}${draftLine(draftArg(args))}\n`);

    // Under --json it is a field of the success document, never a line beside it.
    const asJson = await runCli(
      emitPr(target, "42", POSTED, "--out", outPath("gap-json.reviewer.json"), "--json"),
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
    const posted = await runCli(
      emitPr(target, "42", allPosted, "--out", outPath("all.reviewer.json")),
    );
    expect(posted.code).toBe(0);
    expect(posted.stdout).not.toContain("postable");

    // A review of one's own branch posts nothing, so its missing postables are not news.
    const own = await runCli(
      explicit(VALID_DRAFT, "--out", outPath("own.reviewer.json"), "--json"),
    );
    expect(JSON.parse(own.stdout)).toMatchObject({
      ok: true,
      pr: null,
      withoutPostable: null,
      postableWithoutPr: 0,
    });
    expect(readArtifact(JSON.parse(own.stdout).out)).not.toHaveProperty("pr");
  });

  it("says when comments carry postable text but no --pr names the pull request", async () => {
    // The turn-round of the gap above: text written for an author on a review that records
    // no pull request, which the app can copy but not link or post — said, never refused.
    const target = repoWithOrigin("https://github.com/acme/widgets");
    const args = emitPr(target, "42", POSTED, "--out", outPath("unlinked.reviewer.json"));
    const withoutPr = args.slice(0, args.indexOf("--pr"));
    const result = await runCli([...withoutPr, "--out", outPath("unlinked.reviewer.json")]);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain(
      "1 of 3 comments has postable text, which is for copying or for posting to a pull request — if this review is of a pull request, pass --pr so the app can link and post it; otherwise it is fine to keep\n",
    );

    const asJson = await runCli([
      ...withoutPr,
      "--out",
      outPath("unlinked-json.reviewer.json"),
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
      emitPr(target, "42", POSTED, "--out", outPath("linked.reviewer.json"), "--json"),
    );
    expect(JSON.parse(linked.stdout)).toMatchObject({
      withoutPostable: 2,
      postableWithoutPr: null,
    });
  });

  it("exits 2 with badPullRequest when a bare number has no origin to complete it from", async () => {
    const target = repoWithOrigin(null);
    const out = outPath("none.reviewer.json");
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
    const out = outPath("gitlab.reviewer.json");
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
