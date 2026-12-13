import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { commentToPrompt, promptCommentOf } from "../src/shared/comment-prompt";
import { ANALYSIS_CACHE_KEY, filesByAnchorPath, parsePatch } from "../src/shared/diff/patch";
import { ReviewArtifact } from "../src/shared/review";
import {
  FIXTURE_ENV,
  fixtureGit,
  runCli,
  SPAWN_SUITE_TIMEOUT_MS,
  type CliResult,
} from "./fixtures";

// `rvw show`, `rvw brief` and `rvw carry` end to end, in process, against one real temp repository:
// a draft written by `rvw init`, emitted as a sealed folder, a zip and a `.reviewer.json` (each
// read by all three verbs), then commits on top that move, edit and delete the lines the findings
// stand on, and `carry` over each written form. Every run's home is a temp directory, so nothing
// here touches the real `~/.rvw`.

vi.setConfig({ testTimeout: SPAWN_SUITE_TIMEOUT_MS });

const lines = (...values: readonly string[]): string => `${values.join("\n")}\n`;

/** The base: `l1` to `l12`. */
const BASE_A = lines("l1", "l2", "l3", "l4", "l5", "l6", "l7", "l8", "l9", "l10", "l11", "l12");
/** The change: `l3` and `l9` shouted, `l6` deleted, `l13` added; and a new file `b.txt`. */
const HEAD_A = lines("l1", "l2", "L3", "l4", "l5", "l7", "l8", "L9", "l10", "l11", "l12", "l13");
const HEAD_B = lines("b1", "b2");
/** After the review: `l0` written on top, `l4` and `l5` deleted, `L9` edited; `b.txt` deleted. */
const FIXED_A = lines("l0", "l1", "l2", "L3", "l7", "l8", "L9!", "l10", "l11", "l12", "l13");

const OVERVIEW = "---\ntitle: Shout two lines\nverdict: ready\n---\nThree and nine are shouted.\n";

/** Each finding's file, by name: on a shouted line, two lines with an edit to come, the deleted
 * line, two lines to be deleted, and the new file. */
const FINDINGS: { readonly [name: string]: string } = {
  "010-three.md":
    "---\nat: a.txt:3\nseverity: important\ntag: bug\n---\n**Three is shouted**\n\nWhy.\n",
  "020-nine.md": "---\nat: a.txt:8-9\nseverity: minor\n---\nNine is shouted, `ten` is not\n",
  "020-nine.evidence.md": "$ grep L9 a.txt\nL9\n",
  "020-nine.postable.md": "Nine is loud.\n",
  "030-six.md": "---\nat: a.txt:6@deletions\n---\nSix is gone\n",
  "040-four.md": "---\nat: a.txt:4-5\n---\nFour and five\n",
  "050-bee.md": "---\nat: b.txt:1-2\nseverity: blocking\n---\nA new file\n",
};

const SHOWN = [
  "010 important  a.txt:3            Three is shouted",
  "020 minor      a.txt:8-9          Nine is shouted, `ten` is not",
  "030            a.txt:6@deletions  Six is gone",
  "040            a.txt:4-5          Four and five",
  "050 blocking   b.txt:1-2          A new file",
].join("\n");

type Bench = {
  readonly repo: string;
  readonly base: string;
  readonly draft: string;
  readonly reviews: string;
  run(args: readonly string[], stdin?: string): Promise<CliResult>;
};

function tempDir(prefix: string): string {
  return realpathSync(mkdtempSync(join(tmpdir(), prefix)));
}

function put(root: string, path: string, text: string): void {
  const file = join(root, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
}

/** The repository with the change committed on `feature`, and a draft of its review. */
async function drafted(): Promise<Bench> {
  const repo = tempDir("rvw-read-");
  const home = tempDir("rvw-home-");
  fixtureGit(repo, "init", "-q", "-b", "main", ".");
  put(repo, "a.txt", BASE_A);
  fixtureGit(repo, "add", ".");
  fixtureGit(repo, "commit", "-q", "-m", "base");
  const base = fixtureGit(repo, "rev-parse", "HEAD").trim();
  fixtureGit(repo, "switch", "-q", "-c", "feature");
  put(repo, "a.txt", HEAD_A);
  put(repo, "b.txt", HEAD_B);
  fixtureGit(repo, "add", ".");
  fixtureGit(repo, "commit", "-q", "-m", "change");
  const bench: Bench = {
    repo,
    base,
    draft: join(repo, ".rvw", "review"),
    reviews: join(home, "reviews"),
    run: (args, stdin) =>
      runCli(args, {
        cwd: repo,
        home,
        env: { ...FIXTURE_ENV, RVW_HOME: home },
        ...(stdin === undefined ? {} : { readStdin: () => ({ ok: true, bytes: stdin }) }),
      }),
  };
  expect((await bench.run(["init", "--base", base])).code).toBe(0);
  put(bench.draft, "review.md", OVERVIEW);
  for (const [name, text] of Object.entries(FINDINGS)) {
    put(bench.draft, `findings/${name}`, text);
  }
  return bench;
}

/** The draft emitted as each written form, with `--out` so each path is known. */
async function emitted(bench: Bench): Promise<{ folder: string; zip: string; json: string }> {
  const folder = join(bench.reviews, "x.reviewer");
  const zip = join(bench.reviews, "x.reviewer.zip");
  const json = join(bench.reviews, "x.reviewer.json");
  mkdirSync(bench.reviews, { recursive: true });
  for (const out of [folder, zip, json]) {
    const result = await bench.run(["emit", "--no-open", "--out", out]);
    expect(result.code).toBe(0);
  }
  return { folder, zip, json };
}

/** The commit on top of the reviewed one that moves, edits and deletes the findings' lines. */
function fix(bench: Bench): void {
  put(bench.repo, "a.txt", FIXED_A);
  fixtureGit(bench.repo, "rm", "-q", "b.txt");
  fixtureGit(bench.repo, "commit", "-q", "-am", "fix");
}

describe("rvw show", () => {
  it("lists a draft's findings by id, severity, place and claim", async () => {
    const bench = await drafted();
    const result = await bench.run(["show"]);
    expect(result).toEqual({ code: 0, stdout: `${SHOWN}\n`, stderr: "" });
  });

  it("lists the same findings under the same ids in every written form", async () => {
    const bench = await drafted();
    const forms = await emitted(bench);
    for (const path of [forms.folder, forms.zip, forms.json]) {
      const result = await bench.run(["show", path]);
      expect(result).toEqual({ code: 0, stdout: `${SHOWN}\n`, stderr: "" });
    }
  });

  it("draws the layers as an outline with their range counts", async () => {
    const bench = await drafted();
    put(
      bench.draft,
      "layers/010-shouting/index.md",
      "---\nlabel: Shouting\nranges: |\n  a.txt:3\n  a.txt:8\n---\n",
    );
    put(
      bench.draft,
      "layers/010-shouting/010-bee.md",
      "---\nlabel: The new file\nranges: |\n  b.txt\n---\n",
    );
    put(bench.draft, "layers/020-tail.md", "---\nlabel: Tail\nranges: |\n  a.txt:9\n---\n");
    const result = await bench.run(["show"]);
    expect(result.stdout).toBe(
      [
        SHOWN,
        "",
        "layers:",
        "  010      1    Shouting (2 ranges)",
        "  010/010  1.1  The new file (1 range)",
        "  020      2    Tail (1 range)",
        "",
      ].join("\n"),
    );
    const json = await bench.run(["show", "--json"]);
    expect(JSON.parse(json.stdout)).toMatchObject({
      layers: [
        { id: "010", ordinal: "1", label: "Shouting", ranges: 2 },
        { id: "010/010", ordinal: "1.1", label: "The new file", ranges: 1 },
        { id: "020", ordinal: "2", label: "Tail", ranges: 1 },
      ],
    });
    const after = await bench.run(["add", "layer", "Between", "--after", "010", "a.txt:8"]);
    expect(after.stdout).toBe("layers/015-between.md: 1 range(s), each places\n");
  });

  it("names a .reviewer.json's layers as rvw unpack writes them", async () => {
    const bench = await drafted();
    put(bench.draft, "layers/010-shouted.md", "---\nlabel: Shouted\nranges: |\n  a.txt\n---\n");
    put(bench.draft, "layers/020-new.md", "---\nlabel: New\nranges: |\n  b.txt\n---\n");
    const { json } = await emitted(bench);
    const result = await bench.run(["show", json]);
    expect(result.stdout).toContain(
      "layers:\n  010  1  Shouted (2 ranges)\n  020  2  New (1 range)\n",
    );
  });

  it("gives the same as compact JSON", async () => {
    const bench = await drafted();
    const result = await bench.run(["show", "--json"]);
    expect(result.stdout).toBe(`${result.stdout.trim()}\n`);
    expect(JSON.parse(result.stdout)).toEqual({
      ok: true,
      review: bench.draft,
      findings: [
        {
          id: "010",
          place: "a.txt:3",
          severity: "important",
          tag: "bug",
          claim: "Three is shouted",
        },
        {
          id: "020",
          place: "a.txt:8-9",
          severity: "minor",
          claim: "Nine is shouted, `ten` is not",
        },
        { id: "030", place: "a.txt:6@deletions", claim: "Six is gone" },
        { id: "040", place: "a.txt:4-5", claim: "Four and five" },
        { id: "050", place: "b.txt:1-2", severity: "blocking", claim: "A new file" },
      ],
      layers: [],
    });
  });

  it("lists a draft being written by what of it reads, and counts the problems rvw check lists", async () => {
    const bench = await drafted();
    put(bench.draft, "review.md", "---\ntitle:\n---\n");
    put(bench.draft, "findings/060-bad.md", "---\nat: nowhere\n---\nNo place\n");
    const result = await bench.run(["show"]);
    expect(result.stderr).toBe("");
    expect(result.code).toBe(0);
    expect(result.stdout).toBe(`${SHOWN}\n\n2 problems — rvw check lists them\n`);
    const json = await bench.run(["show", "--json"]);
    expect(JSON.parse(json.stdout)).toMatchObject({ problems: 2 });
    expect((await bench.run(["check"])).stderr).toContain("2 problem");
    const brief = await bench.run(["brief", "010"]);
    expect(brief.code).toBe(0);
    expect(brief.stdout).toContain("Three is shouted");
  });

  it("says a draft's finding is there and does not read, rather than that there is none", async () => {
    const bench = await drafted();
    put(bench.draft, "findings/060-bad.md", "---\nat: nowhere\n---\nNo place\n");
    const brief = await bench.run(["brief", "60"]);
    expect(brief.code).toBe(2);
    expect(brief.stderr).toContain(
      `finding 060-bad is in ${bench.draft} but does not read — rvw check says why`,
    );
    const absent = await bench.run(["brief", "70"]);
    expect(absent.stderr).toContain(`no finding 70 in ${bench.draft}`);
  });

  it("reads a file the guided build wrote as the app opens it, naming what it left out", async () => {
    const bench = await drafted();
    const guided = join(
      dirname(fileURLToPath(import.meta.url)),
      "..",
      "src",
      "tools",
      "guided-artifacts",
      "everything.reviewer.json",
    );
    // The premise: the author's gate refuses this file, which the app opens.
    expect((await bench.run(["check", guided])).code).toBe(1);

    const text = await bench.run(["show", guided]);
    expect(text.code).toBe(0);
    expect(text.stderr).toBe("warning: left out what this rvw does not read: visual, focus\n");
    expect(text.stdout).toContain("Nothing reconnects when the socket drops.");
    const json = await bench.run(["show", guided, "--json"]);
    expect(JSON.parse(json.stdout).leftOut).toEqual({
      fields: ["visual", "focus"],
      moreFields: 0,
      wholeFileRanges: 2,
    });
  });

  it("reads a sealed folder holding a file it has no place for, as the app opens it", async () => {
    const bench = await drafted();
    const forms = await emitted(bench);
    // What Finder leaves in a folder given a custom icon.
    writeFileSync(join(forms.folder, "Icon\r"), "");
    const warning = "warning: left out what this rvw does not read: Icon\n";

    const shown = await bench.run(["show", forms.folder]);
    expect(shown).toEqual({ code: 0, stdout: `${SHOWN}\n`, stderr: warning });
    const briefed = await bench.run(["brief", "010", forms.folder]);
    expect(briefed.code).toBe(0);
    expect(briefed.stderr).toBe(warning);
    const carried = await bench.run(["carry", forms.folder, "--json"]);
    expect(carried.code).toBe(0);
    expect(JSON.parse(carried.stdout).leftOut).toEqual({
      fields: [],
      moreFields: 0,
      wholeFileRanges: 0,
      files: ["Icon"],
      moreFiles: 0,
    });
  });

  it("is exit 1 with the problems when a written review does not read", async () => {
    const bench = await drafted();
    const forms = await emitted(bench);
    put(forms.folder, "findings/060-bad.md", "---\nat: nowhere\n---\nNo place\n");
    const result = await bench.run(["show", forms.folder]);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("findings/060-bad.md:2:1 badPlace");
  });
});

describe("someone else's text in the terminal", () => {
  const ESC = "\u001B";
  const TITLE = `${ESC}]0;pwned\u0007`;
  const RTL = "\u202E";
  const hostileBody = `${TITLE}${ESC}[2JApprove${RTL}evil ${"x".repeat(1000)}\n\nWhy.\n`;

  it("show prints a claim cleaned and cut, and --json carries it exact", async () => {
    const bench = await drafted();
    put(bench.draft, "findings/060-hostile.md", `---\nat: a.txt:3\n---\n${hostileBody}`);
    const text = await bench.run(["show"]);
    const row = text.stdout.split("\n").find((line) => line.startsWith("060"));
    const cleaned = `]0;pwned[2JApproveevil ${"x".repeat(1000)}`;
    expect(row).toBe(`060            a.txt:3            ${cleaned.slice(0, 160)}…`);
    expect(text.stdout).not.toContain(ESC);
    const json = await bench.run(["show", "--json"]);
    const finding = JSON.parse(json.stdout).findings.find(
      (shown: { readonly id: string }) => shown.id === "060",
    );
    expect(finding.claim).toBe(hostileBody.split("\n")[0]);
  });

  it("brief prints the prompt cleaned, and --json carries it exact", async () => {
    const bench = await drafted();
    put(bench.draft, "findings/060-hostile.md", `---\nat: a.txt:3\n---\n${hostileBody}`);
    const text = await bench.run(["brief", "060"]);
    expect(text.code).toBe(0);
    expect(text.stdout).toContain("]0;pwned[2JApproveevil x");
    expect(text.stdout).not.toContain(ESC);
    expect(text.stdout).not.toContain(RTL);
    const json = await bench.run(["brief", "060", "--json"]);
    expect(JSON.parse(json.stdout).prompt).toContain(`${TITLE}${ESC}[2JApprove${RTL}evil`);
  });

  it("brief cuts a body line no terminal should scroll through, and --json carries it whole", async () => {
    const bench = await drafted();
    const line = "y".repeat(200_000);
    put(bench.draft, "findings/060-long.md", `---\nat: a.txt:3\n---\nLong.\n\n${line}\n`);
    const text = await bench.run(["brief", "060"]);
    expect(text.code).toBe(0);
    expect(Math.max(...text.stdout.split("\n").map((each) => each.length))).toBe(1001);
    expect(text.stdout).toContain(`${"y".repeat(1000)}…\n`);
    const json = await bench.run(["brief", "060", "--json"]);
    expect(JSON.parse(json.stdout).prompt).toContain(line);
  });

  it("check keeps a file name with a line feed on its own problem line", async () => {
    const bench = await drafted();
    const forms = await emitted(bench);
    const name = `x\nreview.md:1:1 schema all clear${TITLE}.md`;
    writeFileSync(join(forms.folder, name), "");
    const result = await bench.run(["check", forms.folder]);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("x review.md:1:1 schema all clear]0;pwned.md:1:1 unknownFile");
    expect(result.stderr).not.toContain(ESC);
    expect(result.stderr.split("\n").filter((line) => line.startsWith("review.md:1:1"))).toEqual(
      [],
    );
    const json = await bench.run(["check", forms.folder, "--json"]);
    expect(JSON.parse(json.stdout).located[0].file).toBe(name);
  });
});

describe("rvw brief", () => {
  it("prints the prompt the shared writer gives, with the code at the place", async () => {
    const bench = await drafted();
    const result = await bench.run(["brief", "020"]);
    const patch = fixtureGit(bench.repo, "diff", `${bench.base}...feature`);
    const file = filesByAnchorPath(parsePatch(patch, ANALYSIS_CACHE_KEY)).get("a.txt") ?? null;
    const comment = {
      file: "a.txt",
      side: "additions" as const,
      startLine: 8,
      endLine: 9,
      body: "Nine is shouted, `ten` is not",
      severity: "minor" as const,
      evidence: "$ grep L9 a.txt\nL9",
      postable: "Nine is loud.",
    };
    expect(result).toEqual({
      code: 0,
      stdout: commentToPrompt(promptCommentOf(comment, file, false, null)),
      stderr: "",
    });
    expect(result.stdout).toContain("\n```\nL9\nl10\n```\n");
    expect(result.stdout).not.toContain("Nine is loud.");
  });

  it("writes the same prompt from every form of the review", async () => {
    const bench = await drafted();
    const fromDraft = (await bench.run(["brief", "10"])).stdout;
    const forms = await emitted(bench);
    for (const path of [forms.folder, forms.zip, forms.json]) {
      expect((await bench.run(["brief", "010", path])).stdout).toBe(fromDraft);
    }
  });

  it("cuts the code from the reviewed commit, not where the branch is now", async () => {
    const bench = await drafted();
    const forms = await emitted(bench);
    const before = (await bench.run(["brief", "020", forms.folder])).stdout;
    fix(bench);
    expect((await bench.run(["brief", "020", forms.folder])).stdout).toBe(before);
  });

  it("refuses an id no finding has", async () => {
    const bench = await drafted();
    const result = await bench.run(["brief", "070", "--json"]);
    expect(result.code).toBe(2);
    expect(JSON.parse(result.stdout)).toEqual({
      ok: false,
      error: {
        code: "noSuchFinding",
        message: `no finding 070 in ${bench.draft} — the findings are 010-three, 020-nine, 030-six, 040-four, 050-bee`,
      },
    });
  });

  it("refuses an id two finding files share as rvw add does, naming both whole, and takes a whole name", async () => {
    const bench = await drafted();
    put(bench.draft, "findings/010-again.md", "---\nat: a.txt:3\n---\nAgain\n");
    const shared = "10 names 2 findings (010-again, 010-three) — name one whole, as 010-again";
    const brief = await bench.run(["brief", "10", "--json"]);
    expect(brief.code).toBe(2);
    expect(JSON.parse(brief.stdout)).toEqual({
      ok: false,
      error: { code: "sharedFindingId", message: shared },
    });
    const postable = await bench.run(["add", "postable", "10", "--json"], "Loud.");
    expect(postable.code).toBe(2);
    expect(JSON.parse(postable.stdout)).toEqual({
      ok: false,
      error: { code: "sharedFindingId", message: shared },
    });
    const whole = await bench.run(["brief", "010-three", "--json"]);
    expect(whole.code).toBe(0);
    expect(JSON.parse(whole.stdout)).toMatchObject({ id: "010", place: "a.txt:3" });
  });

  it("names a finding by its id in any spelling, or by its whole name, in every form", async () => {
    const bench = await drafted();
    const forms = await emitted(bench);
    const wholeNames: readonly [string | undefined, string][] = [
      [undefined, "020-nine"],
      [forms.folder, "020-nine-is-shouted-ten-is-not"],
      [forms.zip, "020-nine-is-shouted-ten-is-not"],
      [forms.json, "020-nine-is-shouted-ten-is-not"],
    ];
    for (const [path, whole] of wholeNames) {
      const at = path === undefined ? [] : [path];
      const prompts = new Set<string>();
      for (const id of ["20", "020", "0020", whole]) {
        const result = await bench.run(["brief", id, ...at]);
        expect(result.code).toBe(0);
        prompts.add(result.stdout);
      }
      expect(prompts.size).toBe(1);
    }
    const evidence = await bench.run(["add", "evidence", "040-four"], "$ true\n");
    expect(evidence.code).toBe(0);
    expect(readdirSync(join(bench.draft, "findings"))).toContain("040-four.evidence.md");
  });
});

/** What `carry` says of the five findings after `fix`. */
const CARRIED = [
  "010 unchanged  a.txt:3 → a.txt:4      lines untouched, moved down 1",
  "020 changed    a.txt:8-9 → a.txt:7-8  lines edited since: re-examine",
  "030 unchanged  a.txt:6@deletions      lines untouched",
  "040 gone       a.txt:4-5              lines deleted",
  "050 gone       b.txt:1-2              file deleted",
].join("\n");

describe("rvw carry", () => {
  it("maps each finding of every written form onto the current head", async () => {
    const bench = await drafted();
    const forms = await emitted(bench);
    fix(bench);
    for (const path of [forms.folder, forms.zip, forms.json]) {
      expect(await bench.run(["carry", path])).toEqual({
        code: 0,
        stdout: `${CARRIED}\n`,
        stderr: "",
      });
    }
  });

  it("carries onto --head, and says so as JSON", async () => {
    const bench = await drafted();
    const forms = await emitted(bench);
    const reviewed = fixtureGit(bench.repo, "rev-parse", "HEAD").trim();
    fix(bench);
    const result = await bench.run(["carry", forms.folder, "--head", reviewed, "--json"]);
    expect(JSON.parse(result.stdout)).toEqual({
      ok: true,
      review: forms.folder,
      head: reviewed,
      findings: [
        { id: "010", status: "unchanged", from: "a.txt:3", to: "a.txt:3", moved: 0 },
        { id: "020", status: "unchanged", from: "a.txt:8-9", to: "a.txt:8-9", moved: 0 },
        {
          id: "030",
          status: "unchanged",
          from: "a.txt:6@deletions",
          to: "a.txt:6@deletions",
          moved: 0,
        },
        { id: "040", status: "unchanged", from: "a.txt:4-5", to: "a.txt:4-5", moved: 0 },
        { id: "050", status: "unchanged", from: "b.txt:1-2", to: "b.txt:1-2", moved: 0 },
      ],
    });
  });

  it("--into writes the findings that are not gone after the draft's own, bodies unchanged", async () => {
    const bench = await drafted();
    const forms = await emitted(bench);
    fix(bench);
    expect((await bench.run(["init", "--repin"])).code).toBe(0);
    const result = await bench.run(["carry", forms.folder, "--into", bench.draft]);
    expect(result.stdout).toBe(
      `${CARRIED}\nwrote into ${bench.draft}: 060 (was 010), 070 (was 020), 080 (was 030)\n`,
    );
    const findings = join(bench.draft, "findings");
    expect(
      readdirSync(findings)
        .filter((name) => /^0[678]0-/u.test(name))
        .toSorted(),
    ).toEqual([
      "060-three-is-shouted.md",
      "070-nine-is-shouted-ten-is-not.evidence.md",
      "070-nine-is-shouted-ten-is-not.md",
      "070-nine-is-shouted-ten-is-not.postable.md",
      "080-six-is-gone.md",
    ]);
    expect(readFileSync(join(findings, "060-three-is-shouted.md"), "utf8")).toBe(
      FINDINGS["010-three.md"]?.replace("at: a.txt:3", "at: a.txt:4"),
    );
    expect(readFileSync(join(findings, "070-nine-is-shouted-ten-is-not.evidence.md"), "utf8")).toBe(
      FINDINGS["020-nine.evidence.md"],
    );
    expect(readFileSync(join(findings, "070-nine-is-shouted-ten-is-not.postable.md"), "utf8")).toBe(
      FINDINGS["020-nine.postable.md"],
    );
    expect(readFileSync(join(findings, "010-three.md"), "utf8")).toBe(FINDINGS["010-three.md"]);
  });

  it("--into names a carried finding exactly as rvw add finding names it, after a halfway id", async () => {
    // `055` is what `rvw add layer --after` style insertion leaves: halfway between two tens. The
    // next id after it is `060` for both writers, and a slug the draft already holds is numbered
    // on by both, so an agent switching between them never sees two answers for one draft.
    const bench = await drafted();
    const forms = await emitted(bench);
    fix(bench);
    expect((await bench.run(["init", "--repin"])).code).toBe(0);
    for (const name of ["040-four.md", "050-bee.md"]) {
      rmSync(join(bench.draft, "findings", name));
    }
    put(
      bench.draft,
      "findings/055-three-is-shouted.md",
      "---\nat: a.txt:4\n---\nThree is shouted\n",
    );
    const findings = join(bench.draft, "findings");
    const before = new Set(readdirSync(findings));
    const body = FINDINGS["010-three.md"]?.split("---\n")[2] ?? "";
    const added = await bench.run(["add", "finding", "a.txt:4", "--json"], body);
    expect(JSON.parse(added.stdout)).toMatchObject({ ok: true, id: "060" });
    const addedNames = readdirSync(findings).filter((name) => !before.has(name));
    expect(addedNames).toEqual(["060-three-is-shouted-2.md"]);
    for (const name of addedNames) {
      rmSync(join(findings, name));
    }
    const carried = await bench.run(["carry", forms.folder, "--into", bench.draft]);
    expect(carried.stdout).toContain(`wrote into ${bench.draft}: 060 (was 010), 070 (was 020)`);
    expect(
      readdirSync(findings)
        .filter((name) => !before.has(name))
        .toSorted(),
    ).toContain("060-three-is-shouted-2.md");
  });

  it("--into a fresh draft gives the carried findings the first ids, and the draft checks", async () => {
    const bench = await drafted();
    const forms = await emitted(bench);
    fix(bench);
    rmSync(bench.draft, { recursive: true });
    expect((await bench.run(["init", "--base", bench.base])).code).toBe(0);
    const result = await bench.run(["carry", forms.json, "--into", bench.draft]);
    expect(result.stdout).toContain(
      `wrote into ${bench.draft}: 010 (was 010), 020 (was 020), 030 (was 030)\n`,
    );
    put(bench.draft, "review.md", OVERVIEW);
    const check = await bench.run(["check"]);
    expect(check.code).toBe(0);
  });

  it("refuses a review that records no reviewed commit", async () => {
    const bench = await drafted();
    const forms = await emitted(bench);
    const legacy = join(bench.reviews, "old.reviewer.json");
    const written = ReviewArtifact.parse(JSON.parse(readFileSync(forms.json, "utf8")));
    const { reviewedHead: _dropped, ...older } = written;
    writeFileSync(legacy, JSON.stringify(older));
    const result = await bench.run(["carry", legacy, "--json"]);
    expect(result.code).toBe(2);
    expect(JSON.parse(result.stdout)).toEqual({
      ok: false,
      error: {
        code: "noReviewedHead",
        message: `${legacy} records no reviewed commit (an older rvw wrote it), so there is nothing to carry its lines from`,
      },
    });
  });

  it("refuses a draft, which records no reviewed commit either", async () => {
    const bench = await drafted();
    const result = await bench.run(["carry", bench.draft, "--json"]);
    expect(result.code).toBe(2);
    expect(JSON.parse(result.stdout)).toMatchObject({ error: { code: "noReviewedHead" } });
  });

  it("refuses --into beside --head", async () => {
    const bench = await drafted();
    const result = await bench.run([
      "carry",
      "x.reviewer",
      "--into",
      bench.draft,
      "--head",
      "HEAD",
    ]);
    expect(result.code).toBe(2);
    expect(result.stderr).toBe("--into carries onto the draft's pinned head — drop --head\n");
  });

  it("says what --into names instead of a draft, and which folder to name", async () => {
    const bench = await drafted();
    const forms = await emitted(bench);
    const plain = tempDir("rvw-not-a-draft-");
    const elsewhere = await bench.run(["carry", forms.folder, "--into", plain]);
    expect(elsewhere.code).toBe(2);
    expect(elsewhere.stderr).toBe(
      `--into ${plain} is not a draft: it holds no review.json — name the draft rvw init wrote, .rvw/review in the checkout\n`,
    );
    const written = await bench.run(["carry", forms.folder, "--into", forms.folder]);
    expect(written.code).toBe(2);
    expect(written.stderr).toContain("is a written review, not a draft — rvw unpack --draft");
  });

  it("says so when run from a repository that does not have the reviewed commit", async () => {
    const bench = await drafted();
    const forms = await emitted(bench);
    const other = tempDir("rvw-other-repo-");
    fixtureGit(other, "init", "-q", "-b", "main", ".");
    put(other, "x.txt", "x\n");
    fixtureGit(other, "add", ".");
    fixtureGit(other, "commit", "-q", "-m", "x");
    const result = await runCli(["carry", forms.folder], {
      cwd: other,
      env: { ...FIXTURE_ENV, RVW_HOME: bench.reviews },
    });
    expect(result.code).toBe(2);
    expect(result.stderr).toMatch(
      new RegExp(
        `which ${other} does not have — run rvw carry in the review's repository \\(${bench.repo}\\), or fetch that commit here\\n$`,
        "u",
      ),
    );
  });
});
