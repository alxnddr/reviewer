import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { draftLine } from "./commands/emit";
import { rangeDiff } from "../src/shared/node/git-diff";
import type { ReviewArtifact, ReviewLayerInput, ReviewSide } from "../src/shared/review";
import { coverageOfPatch, type FileUniverse } from "../src/tools/review-coverage";
import { artifactDiff, capturePatch, git } from "./git";
import { deprecationLines, FIXTURE_ENV, fixtureGit, runCli } from "./fixtures";

// The live-range surface — `rvw diff` and the range resolution behind it — driven against a
// real git fixture in a temp dir, the only way to prove the byte-stable capture and the exit-2
// refusals honestly. The CLI runs the same way the shipped entrypoint does (Stricli `run`),
// bound to capturing streams. Fixture construction is isolated from the developer's git config;
// the capture must itself be config-proof (it pins the wire format).
//
// The claim that matters here is `rvw diff`'s reason for existing: its stdout is *the* patch
// the gate judges anchors against, byte for byte. The authoring instructions used to spell out
// the git incantation for the agent to run by hand, which meant the CLI's private capture
// config lived in prose that could drift from the code; the parity assertion below is what
// makes that impossible now.

let root: string;
let repo: string;
let baseSha: string;
let headSha: string;

beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "reviewer-live-range-")));
  repo = join(root, "work");
  mkdirSync(repo);
  fixtureGit(repo, "init", "-b", "main");

  writeFileSync(join(repo, "alpha.ts"), "a1\na2\na3\n");
  fixtureGit(repo, "add", ".");
  fixtureGit(repo, "commit", "-m", "base");
  baseSha = fixtureGit(repo, "rev-parse", "HEAD").trim();

  // alpha.ts: line 2 rewritten (deletion 2 / addition 2), line 4 appended (addition 4);
  // beta.ts added whole. Two changed files, both coverable.
  writeFileSync(join(repo, "alpha.ts"), "a1\na2 changed\na3\na4\n");
  writeFileSync(join(repo, "beta.ts"), "b1\nb2\n");
  fixtureGit(repo, "add", ".");
  fixtureGit(repo, "commit", "-m", "head");
  headSha = fixtureGit(repo, "rev-parse", "HEAD").trim();
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

function range(): string[] {
  return ["--repo", repo, "--base", baseSha, "--head", headSha];
}

/** `rvw diff --numbered` over the fixture range: alpha.ts's one hunk, beta.ts added whole. */
const NUMBERED_FIXTURE = [
  "file alpha.ts (modified)",
  "@@ old 1-3 new 1-4 @@",
  "1 1  a1",
  "2   -a2",
  "  2 +a2 changed",
  "3 3  a3",
  "  4 +a4",
  "",
  "file beta.ts (added)",
  "@@ new 1-2 @@",
  "  1 +b1",
  "  2 +b2",
  "",
].join("\n");

/** The fields every fixture file's `--stat --json` entry shares: one hunk, no rename, coverable. */
const STAT_COMMON = { previousPath: null, hunks: 1, coverable: true };

/** One numbered line's number on one side, as the place it names. */
type NumberedPlace = { file: string; side: ReviewSide; line: number };

/** Every number in `--numbered` output read as a place: the first gutter column on the old side,
 * the second on the new. Every fixture file's numbers are one digit, so each column is one
 * character wide. */
function numberedPlaces(output: string): NumberedPlace[] {
  const places: NumberedPlace[] = [];
  let file = "";
  for (const line of output.split("\n")) {
    const header = /^file (\S+) /u.exec(line);
    if (header?.[1] !== undefined) {
      file = header[1];
    } else if (/^[ \d] [ \d] /u.test(line)) {
      if (line[0] !== " ") places.push({ file, side: "deletions", line: Number(line[0]) });
      if (line[2] !== " ") places.push({ file, side: "additions", line: Number(line[2]) });
    }
  }
  return places;
}

/** The changed-line universe an agent reads from `rvw diff --json`, parsed back. */
async function universe(): Promise<FileUniverse[]> {
  const result = await runCli(["diff", ...range(), "--json"]);
  expect(result.code).toBe(0);
  return JSON.parse(result.stdout) as FileUniverse[];
}

describe("rvw diff", () => {
  it("prints the range's patch verbatim — the exact bytes the gate places anchors against", async () => {
    // The whole point of the verb. `capturePatch` is what `emit` and `check` gate with, so
    // equality here is the guarantee that an anchor authored from this output places: there is
    // one capture, not a documented incantation an agent runs alongside it.
    const gated = capturePatch(FIXTURE_ENV, repo, baseSha, headSha);
    if (!gated.ok) throw new Error(gated.message);

    const result = await runCli(["diff", ...range()]);
    expect(result.code).toBe(0);
    expect(result.stdout).toBe(gated.patch);
    // stdout is a patch and nothing else: no header naming the range, so it pipes.
    expect(result.stdout.startsWith("diff --git ")).toBe(true);
  });

  it("captures through the pinned wire format, whatever the ambient git config says", async () => {
    // `rangeDiff` is the shared config the app's runner uses too. A drift between the two
    // would produce a patch whose paths or line numbers no longer match the authored anchors.
    const direct = git(FIXTURE_ENV, repo, rangeDiff(baseSha, headSha));
    if (!direct.ok) throw new Error(direct.message);
    const result = await runCli(["diff", ...range()]);
    expect(result.stdout).toBe(direct.stdout);
  });

  it("lists every changed file with its per-side changed spans under --json", async () => {
    const files = await universe();
    expect(files.map((file) => file.file)).toEqual(["alpha.ts", "beta.ts"]);

    const alpha = files.find((file) => file.file === "alpha.ts");
    expect(alpha?.coverable).toBe(true);
    // beta.ts is a brand-new file: additions only, a single contiguous span.
    const beta = files.find((file) => file.file === "beta.ts");
    if (beta?.coverable !== true) throw new Error("expected beta.ts coverable");
    expect(beta.spans).toEqual([{ side: "additions", startLine: 1, endLine: 2 }]);
  });

  it("--json round-trips into an anchor an agent could author, matching coverage's universe", async () => {
    const files = await universe();

    // The spans are exactly what coverage treats as the universe: a draft that covers every
    // listed span reports 100%, none uncovered — the anchor authored from the listing lands.
    const captured = capturePatch(FIXTURE_ENV, repo, baseSha, headSha);
    if (!captured.ok) throw new Error(captured.message);
    const scored = coverageOfPatch(captured.patch, [{ ranges: everySpan(files) }]);
    if (!scored.ok) throw new Error("expected a report over the captured patch");
    expect(scored.report.headline.coveredChangedLines).toBe(
      scored.report.headline.coverableChangedLines,
    );
    expect(scored.report.uncoveredSpans).toEqual([]);
  });

  it("--json lists each hunk's extent, and the gate accepts an anchor on every one", async () => {
    // `spans` are where the change is; `hunks` are where an anchor is legal, context included.
    // Proven against the gate itself rather than restated: a draft with one comment spanning
    // each listed extent emits clean, so an author never has to fail once to find a boundary.
    const files = await universe();
    const extents = files.flatMap((file) =>
      file.hunks.map((hunk) => ({ file: file.file, ...hunk })),
    );
    expect(extents.length).toBeGreaterThan(0);
    const draft = join(root, "every-hunk.json");
    writeFileSync(
      draft,
      JSON.stringify({ comments: extents.map((extent) => ({ ...extent, body: "here" })) }),
    );
    const out = join(root, "every-hunk.reviewer.json");
    const result = await runCli(["emit", ...range(), "--draft", draft, "--no-open", "--out", out]);
    expect(result.stderr).toBe(
      `${deprecationLines("jsonOutput", "jsonDraft")}${draftLine(draft)}\n`,
    );
    expect(result.code).toBe(0);
  });

  it("--lines adds each hunk's lines with their numbers, leaving the default --json alone", async () => {
    // The numbers an author writes an anchor in, read off the patch the gate places against
    // rather than off `git show | nl` of the file.
    const withLines = await runCli(["diff", ...range(), "--lines"]);
    expect(withLines.code).toBe(0);
    const files = JSON.parse(withLines.stdout) as (FileUniverse & {
      hunkLines: {
        lines: { kind: string; old: number | null; new: number | null; text: string }[];
      }[];
    })[];
    const alpha = files.find((file) => file.file === "alpha.ts");
    expect(alpha?.hunkLines[0]?.lines).toContainEqual({
      kind: "addition",
      old: null,
      new: 2,
      text: "a2 changed",
    });
    expect(alpha?.hunkLines[0]?.lines).toContainEqual({
      kind: "deletion",
      old: 2,
      new: null,
      text: "a2",
    });
    // Additive: stripped of `hunkLines`, it is exactly the default listing.
    expect(files.map(({ hunkLines: _lines, ...rest }) => rest)).toEqual(await universe());
    expect(await universe()).not.toContainEqual(
      expect.objectContaining({ hunkLines: expect.anything() }),
    );
  });

  it("--numbered prints the patch with each line's old and new numbers in a gutter", async () => {
    const result = await runCli(["diff", ...range(), "--numbered"]);
    expect(result.code).toBe(0);
    expect(result.stdout).toBe(NUMBERED_FIXTURE);
  });

  it("--numbered's numbers are places the gate accepts, on the side each column names", async () => {
    // The claim the gutter makes is that an author reads a place straight off it: the first
    // column is `path:N@deletions`, the second `path:N`. One comment per number, on its side,
    // emits clean.
    const result = await runCli(["diff", ...range(), "--numbered"]);
    const comments = numberedPlaces(result.stdout).map((place) => ({
      file: place.file,
      side: place.side,
      startLine: place.line,
      endLine: place.line,
      body: "here",
    }));
    expect(comments).toHaveLength(9);
    const draft = join(root, "every-numbered-line.json");
    writeFileSync(draft, JSON.stringify({ comments }));
    const emitted = await runCli(["emit", ...range(), "--draft", draft, "--dry-run"]);
    expect(emitted.stderr).toBe(`${deprecationLines("jsonDraft")}${draftLine(draft)}\n`);
    expect(emitted.code).toBe(0);
  });

  it("--stat prints one line per file and the totals, or the same as JSON", async () => {
    const text = await runCli(["diff", ...range(), "--stat"]);
    expect(text.code).toBe(0);
    expect(text.stdout).toBe(
      [
        "M  +2  -1  1 hunk  alpha.ts",
        "A  +2  -0  1 hunk  beta.ts",
        "2 files  +4 -1  2 hunks",
        "",
      ].join("\n"),
    );
    const json = await runCli(["diff", ...range(), "--stat", "--json"]);
    expect(JSON.parse(json.stdout)).toEqual([
      { ...STAT_COMMON, file: "alpha.ts", status: "modified", added: 2, removed: 1 },
      { ...STAT_COMMON, file: "beta.ts", status: "added", added: 2, removed: 0 },
    ]);
  });

  it("--file limits the patch, --numbered, --stat and --json to the files it names", async () => {
    const gated = capturePatch(FIXTURE_ENV, repo, baseSha, headSha);
    if (!gated.ok) throw new Error(gated.message);
    const betaPatch = gated.patch.slice(gated.patch.indexOf("diff --git a/beta.ts"));

    const plain = await runCli(["diff", ...range(), "--file", "beta.ts"]);
    expect(plain.stdout).toBe(betaPatch);
    const numbered = await runCli(["diff", ...range(), "--numbered", "--file", "beta.ts"]);
    expect(numbered.stdout).toBe(NUMBERED_FIXTURE.slice(NUMBERED_FIXTURE.indexOf("file beta.ts")));
    const stat = await runCli(["diff", ...range(), "--stat", "--file", "beta.ts"]);
    expect(stat.stdout).toBe("A  +2  -0  1 hunk  beta.ts\n1 file  +2 -0  1 hunk\n");
    const lines = await runCli(["diff", ...range(), "--lines", "--file", "beta.ts"]);
    expect((JSON.parse(lines.stdout) as FileUniverse[]).map((file) => file.file)).toEqual([
      "beta.ts",
    ]);
    // Repeatable: both files is the whole patch again.
    const both = await runCli(["diff", ...range(), "--file", "alpha.ts", "--file", "beta.ts"]);
    expect(both.stdout).toBe(gated.patch);
  });

  it("refuses a --file that names no file in the range, in prose or as the JSON envelope", async () => {
    const prose = await runCli(["diff", ...range(), "--file", "gamma.ts"]);
    expect(prose.code).toBe(2);
    expect(prose.stdout).toBe("");
    expect(prose.stderr).toBe(
      `--file gamma.ts: not a file in ${baseSha}...${headSha} — \`rvw diff --stat\` lists them\n`,
    );
    const numbered = await runCli(["diff", ...range(), "--numbered", "--file", "gamma.ts"]);
    expect(numbered.code).toBe(2);
    expect(numbered.stderr).toBe(prose.stderr);
    const envelope = await runCli(["diff", ...range(), "--json", "--file", "gamma.ts"]);
    expect(JSON.parse(envelope.stdout)).toEqual({
      ok: false,
      error: { code: "fileNotInDiff", message: prose.stderr.trimEnd() },
    });
  });

  it("refuses an --at place no line of the diff is near, saying where the hunks are, exit 2", async () => {
    const past = await runCli(["diff", ...range(), "--numbered", "--at", "alpha.ts:200"]);
    expect(past.code).toBe(2);
    expect(past.stdout).toBe("");
    expect(past.stderr).toBe(
      "--at alpha.ts:200: no line of the diff is within 8 lines of it — its hunks hold new lines 1-4\n",
    );
    const near = await runCli(["diff", ...range(), "--numbered", "--at", "alpha.ts:12"]);
    expect(near.code).toBe(0);
    expect(near.stdout).toContain("@@ old 1-3 new 1-4 @@");
  });

  it("refuses two flags that ask for different outputs, before capturing anything", async () => {
    const numbered = await runCli(["diff", ...range(), "--numbered", "--lines"]);
    expect(numbered.code).toBe(2);
    expect(JSON.parse(numbered.stdout)).toEqual({
      ok: false,
      error: {
        code: "flagConflict",
        message: "--numbered is the patch as text; it does not take --lines",
      },
    });
    const stat = await runCli(["diff", ...range(), "--stat", "--lines"]);
    expect(stat.code).toBe(2);
    expect(JSON.parse(stat.stdout)).toEqual({
      ok: false,
      error: {
        code: "flagConflict",
        message: "--stat prints one line per file; it does not take --lines",
      },
    });
  });

  it("prints --json on one line, and --pretty as the same document indented", async () => {
    const compact = await runCli(["diff", ...range(), "--lines"]);
    expect(compact.stdout.trimEnd().includes("\n")).toBe(false);
    const pretty = await runCli(["diff", ...range(), "--lines", "--pretty"]);
    expect(pretty.stdout).toBe(`${JSON.stringify(JSON.parse(compact.stdout), null, 2)}\n`);
  });

  it("defaults the whole range to the repo the caller is standing in", async () => {
    // Where the caller is standing is a context field, so this is the repo the run is *given*
    // rather than a `process.chdir` the whole worker would have shared.
    const defaulted = await runCli(["diff"], { cwd: repo });
    expect(defaulted.code).toBe(0);
    // `main` is checked out and has no upstream, so the base falls back to the repo's default
    // branch — which is `main` itself, whose merge-base with HEAD is HEAD. An empty diff, and
    // an honest one: the range says there is nothing between here and where this started.
    expect(defaulted.stdout).toBe("");

    // Naming only what differs is the ergonomic the defaults exist for.
    const fromBase = await runCli(["diff", "--base", baseSha], { cwd: repo });
    expect(fromBase.code).toBe(0);
    expect(fromBase.stdout).toContain("alpha.ts");
    expect(fromBase.stdout).toContain("beta.ts");
  });
});

describe("the default base on a branch that has been pushed", () => {
  // `git push -u origin feat` makes `origin/feat` the branch's upstream, and the fork point with
  // its own pushed copy is the last push, not where the work started. The base used to be taken
  // against it: a partly pushed branch reviewed only its unpushed commits, and a fully pushed one
  // reviewed nothing — while the range echoed back looked like any other.
  let clone: string;
  let forkSha: string;

  beforeAll(() => {
    const remote = join(root, "remote.git");
    fixtureGit(root, "init", "-q", "--bare", "-b", "main", remote);
    const seed = join(root, "seed");
    fixtureGit(root, "clone", "-q", remote, seed);
    writeFileSync(join(seed, "gamma.ts"), "g1\ng2\n");
    fixtureGit(seed, "add", ".");
    fixtureGit(seed, "commit", "-qm", "main");
    fixtureGit(seed, "push", "-q", "origin", "main");

    // A fresh clone, so `origin/HEAD` exists the way it does on any reader's machine.
    clone = join(root, "clone");
    fixtureGit(root, "clone", "-q", remote, clone);
    forkSha = fixtureGit(clone, "rev-parse", "HEAD").trim();
    fixtureGit(clone, "checkout", "-q", "-b", "feat");
    writeFileSync(join(clone, "first.ts"), "pushed\n");
    fixtureGit(clone, "add", ".");
    fixtureGit(clone, "commit", "-qm", "first");
    fixtureGit(clone, "push", "-q", "-u", "origin", "feat");
    writeFileSync(join(clone, "second.ts"), "not pushed yet\n");
    fixtureGit(clone, "add", ".");
    fixtureGit(clone, "commit", "-qm", "second");
  });

  async function changedFiles(): Promise<string[]> {
    const result = await runCli(["diff", "--json"], { cwd: clone });
    expect(result.code).toBe(0);
    return (JSON.parse(result.stdout) as FileUniverse[]).map((file) => file.file);
  }

  it("covers the pushed commits as well as the unpushed ones, measured from origin/main", async () => {
    expect(await changedFiles()).toEqual(["first.ts", "second.ts"]);
    // Named on stderr, so stdout stays a patch: the one decision made on the caller's behalf.
    const result = await runCli(["diff"], { cwd: clone });
    expect(result.stderr).toContain(`${forkSha}...feat — base is the fork point with origin/main`);
    expect(result.stdout.startsWith("diff --git ")).toBe(true);
  });

  it("still covers the whole branch once every commit is pushed", async () => {
    fixtureGit(clone, "push", "-q", "origin", "feat");
    expect(await changedFiles()).toEqual(["first.ts", "second.ts"]);
  });

  it("keeps an upstream that is a different branch — the integration branch the author named", async () => {
    // `checkout -b topic --track origin/main`: the upstream *is* where the work started.
    fixtureGit(clone, "checkout", "-q", "-b", "topic", "--track", "origin/main");
    writeFileSync(join(clone, "topic.ts"), "t\n");
    fixtureGit(clone, "add", ".");
    fixtureGit(clone, "commit", "-qm", "topic");
    const result = await runCli(["diff", "--json"], { cwd: clone });
    expect(result.stderr).toContain("base is the fork point with origin/main");
    expect((JSON.parse(result.stdout) as FileUniverse[]).map((file) => file.file)).toEqual([
      "topic.ts",
    ]);
    fixtureGit(clone, "checkout", "-q", "feat");
  });

  it("measures --head's own upstream, not the checked-out branch's", async () => {
    // Standing on `topic` and asking about `feat`: the fork point is a question about `feat`.
    fixtureGit(clone, "checkout", "-q", "topic");
    const result = await runCli(["diff", "--head", "feat", "--json"], { cwd: clone });
    expect((JSON.parse(result.stdout) as FileUniverse[]).map((file) => file.file)).toEqual([
      "first.ts",
      "second.ts",
    ]);
    fixtureGit(clone, "checkout", "-q", "feat");
  });

  it("says nothing on stderr when --base was given", async () => {
    const result = await runCli(["diff", "--base", forkSha], { cwd: clone });
    expect(result.code).toBe(0);
    expect(result.stderr).toBe("");
  });
});

describe("rvw diff in a checkout holding a draft", () => {
  // The draft pins the branch `start`, two commits back on main; the fork point a defaulted base would find is
  // main's tip, one commit later. So the draft's range holds main.ts and feat.ts, and a fresh
  // default holds feat.ts alone: the two answers differ, which is what the default used to split
  // between what `rvw diff` showed and what `rvw add` and `rvw check` placed against.
  let draftRepo: string;
  let v0: string;
  let featTip: string;

  beforeAll(async () => {
    draftRepo = join(root, "drafted");
    mkdirSync(draftRepo);
    fixtureGit(draftRepo, "init", "-q", "-b", "main");
    writeFileSync(join(draftRepo, "main.ts"), "m1\n");
    fixtureGit(draftRepo, "add", ".");
    fixtureGit(draftRepo, "commit", "-qm", "v0");
    fixtureGit(draftRepo, "branch", "start");
    v0 = fixtureGit(draftRepo, "rev-parse", "HEAD").trim();
    writeFileSync(join(draftRepo, "main.ts"), "m1\nm2\n");
    fixtureGit(draftRepo, "commit", "-qam", "main moves on");
    fixtureGit(draftRepo, "checkout", "-q", "-b", "feat");
    writeFileSync(join(draftRepo, "feat.ts"), "f1\n");
    fixtureGit(draftRepo, "add", ".");
    fixtureGit(draftRepo, "commit", "-qm", "feat");
    featTip = fixtureGit(draftRepo, "rev-parse", "HEAD").trim();
    const init = await runCli(["init", "--base", "start"], { cwd: draftRepo });
    expect(init.code).toBe(0);
  });

  async function files(args: readonly string[], cwd = draftRepo): Promise<string[]> {
    const result = await runCli(["diff", ...args, "--json"], { cwd });
    expect(result.code, result.stderr).toBe(0);
    return (JSON.parse(result.stdout) as FileUniverse[]).map((file) => file.file);
  }

  it("prints the draft's pinned range with no range flag, and names it on stderr", async () => {
    const result = await runCli(["diff"], { cwd: draftRepo });
    expect(result.code).toBe(0);
    expect(result.stdout).toBe(
      (await runCli(["diff", "--repo", draftRepo, "--base", v0, "--head", featTip])).stdout,
    );
    expect(result.stderr).toBe(
      `rvw diff: the draft's pinned range start@${v0.slice(0, 12)}...feat@${featTip.slice(0, 12)}; pass --base to diff another range\n`,
    );
    expect(await files([])).toEqual(["feat.ts", "main.ts"]);
  });

  it("finds the draft from inside it, and from elsewhere through --repo", async () => {
    expect(await files([], join(draftRepo, ".rvw", "review"))).toEqual(["feat.ts", "main.ts"]);
    expect(await files(["--repo", draftRepo], root)).toEqual(["feat.ts", "main.ts"]);
  });

  it("takes --base or --head as the caller's own range, defaulted as before", async () => {
    const based = await runCli(["diff", "--base", "main"], { cwd: draftRepo });
    expect(based.code).toBe(0);
    expect(based.stderr).toBe("");
    expect(await files(["--base", "main"])).toEqual(["feat.ts"]);
    const headed = await runCli(["diff", "--head", "feat"], { cwd: draftRepo });
    expect(headed.stderr).toContain("base is the fork point with main");
    expect(await files(["--head", "feat"])).toEqual(["feat.ts"]);
  });

  it("refuses a review.json that is not a draft's, exit 2, rather than guessing a range", async () => {
    const path = join(draftRepo, ".rvw", "review", "review.json");
    const kept = readFileSync(path, "utf8");
    writeFileSync(path, "{ not json");
    try {
      const result = await runCli(["diff"], { cwd: draftRepo });
      expect(result.code).toBe(2);
      expect(result.stderr).toContain("does not read as a draft's, so it pins no range");
      expect(result.stdout).toBe("");
    } finally {
      writeFileSync(path, kept);
    }
  });

  it("refuses a draft whose head moved, as rvw add does, until rvw init --repin", async () => {
    writeFileSync(join(draftRepo, "later.ts"), "l1\n");
    fixtureGit(draftRepo, "add", ".");
    fixtureGit(draftRepo, "commit", "-qm", "later");
    const moved = await runCli(["diff"], { cwd: draftRepo });
    expect(moved.code).toBe(2);
    expect(moved.stdout).toBe("");
    expect(moved.stderr).toContain(`the draft pins head feat at ${featTip.slice(0, 12)}`);
    expect(moved.stderr).toContain("rvw init --repin");
    const asJson = await runCli(["diff", "--json"], { cwd: draftRepo });
    expect(JSON.parse(asJson.stdout)).toMatchObject({ ok: false, error: { code: "pinMoved" } });
    // The same refusal, word for word, as the verbs that place against the draft.
    const add = await runCli(["add", "layer", "Feat", "feat.ts"], { cwd: draftRepo });
    expect(add.code).toBe(2);
    expect(add.stderr).toBe(moved.stderr);

    expect((await runCli(["init", "--repin"], { cwd: draftRepo })).code).toBe(0);
    expect(await files([])).toEqual(["feat.ts", "later.ts", "main.ts"]);
  });
});

describe("live-range refusals (exit 2, clean message)", () => {
  it("accepts a rev-expression rather than refusing it, and refuses only what git cannot resolve", async () => {
    // `HEAD~1` used to be rejected outright as "not a valid ref", which sent the agent to
    // pre-resolve every endpoint by hand. It resolves now; a revision that names nothing does not.
    const expression = await runCli(["diff", "--repo", repo, "--base", "HEAD~1"]);
    expect(expression.code).toBe(0);
    expect(expression.stdout).toContain("alpha.ts");

    const unknown = await runCli(["diff", "--repo", repo, "--base", "no-such-branch"]);
    expect(unknown.code).toBe(2);
    expect(unknown.stderr).toContain("--base no-such-branch");
    expect(unknown.stderr).not.toContain("Error:");
  });

  it("refuses a directory that is not a repo with an actionable message, not a stack trace", async () => {
    const result = await runCli(["diff", "--repo", root, "--base", baseSha, "--head", headSha]);
    expect(result.code).toBe(2);
    expect(result.stderr).toContain("git");
    expect(result.stderr).not.toContain("at Object.");
  });

  it("reports a cannot-run as a structured envelope when the caller asked for JSON", async () => {
    const result = await runCli(["diff", "--repo", repo, "--base", "no-such-branch", "--json"]);
    expect(result.code).toBe(2);
    expect(JSON.parse(result.stdout)).toMatchObject({ ok: false, error: { code: "badRef" } });
    expect(result.stderr).toBe("");
  });
});

describe("capture ↔ frozen-artifact parity", () => {
  it("captured patch coverage equals resolving a frozen artifact's diff and running the coverage core", () => {
    const captured = capturePatch(FIXTURE_ENV, repo, baseSha, headSha);
    if (!captured.ok) throw new Error(captured.message);

    const layers: ReviewLayerInput[] = [
      {
        label: "Walk",
        summary: "the change",
        ranges: [{ file: "alpha.ts", side: "additions", startLine: 2, endLine: 2 }],
        children: [],
      },
    ];

    // The live path: coverage over the freshly-captured patch.
    const live = coverageOfPatch(captured.patch, layers);
    if (!live.ok) throw new Error("expected a report over the captured patch");

    // The frozen-artifact path: the same bytes embedded into a rare frozen artifact, whose diff
    // the CLI resolves via `artifactDiff` (returned verbatim, no git) and scores by the same core.
    // Identical bytes + identical core ⇒ identical report.
    const artifact: ReviewArtifact = {
      repo,
      base: baseSha,
      head: headSha,
      patch: captured.patch,
      comments: [],
      layers,
    };
    const diff = artifactDiff(FIXTURE_ENV, artifact);
    if (!diff.ok) throw new Error(diff.message);
    const frozen = coverageOfPatch(diff.patch, artifact.layers);
    if (!frozen.ok) throw new Error("expected a frozen-artifact report");

    expect(live.report).toEqual(frozen.report);
  });
});

/** Every coverable span in the universe, as anchors — the "author against real numbers"
 * round-trip the `--json` listing exists for. */
function everySpan(files: readonly FileUniverse[]) {
  return files.flatMap((file) =>
    file.coverable
      ? file.spans.map((span) => ({
          file: file.file,
          side: span.side,
          startLine: span.startLine,
          endLine: span.endLine,
        }))
      : [],
  );
}
