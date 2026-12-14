import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { MAX_ABOUT_LENGTH } from "../src/shared/review";
import { readReviewFiles } from "../src/shared/review-files/read";
import {
  FIXTURE_ENV,
  installBundle,
  minimalRepo,
  runCli,
  rvw,
  SPAWN_SUITE_TIMEOUT_MS,
  type CliResult,
} from "./fixtures";

// `rvw add` end to end, in process, against a real temp repository: each verb writes one file of
// the draft only once it reads back as `check` reads it and places against the pinned diff, and
// what it writes is what `check` and `emit` then pass. `minimalRepo`'s change rewrites line 2 of
// a.txt and adds line 4, so the new side's one hunk is a.txt:1-4 and the old side's a.txt:1-3.

vi.setConfig({ testTimeout: SPAWN_SUITE_TIMEOUT_MS });

/** How long the built rvw may take over an add handed an idle stdin: the peek's fifth of a second
 * plus node's start and two git spawns, with room for a first run macOS scans. A hang is forever. */
const HANG_BUDGET_MS = 30_000;

type Bench = {
  readonly draft: string;
  run(args: readonly string[], stdin?: string): Promise<CliResult>;
};

async function draft(unchanged: Readonly<Record<string, string>> = {}): Promise<Bench> {
  const repo = minimalRepo(unchanged);
  const home = realpathSync(mkdtempSync(join(tmpdir(), "rvw-home-")));
  const run = (args: readonly string[], stdin?: string): Promise<CliResult> =>
    runCli(args, {
      cwd: repo.path,
      home,
      env: { ...FIXTURE_ENV, RVW_HOME: home },
      ...(stdin === undefined ? {} : { readStdinUnlessIdle: () => ({ ok: true, bytes: stdin }) }),
    });
  expect((await run(["init", "--base", repo.base])).code).toBe(0);
  return { draft: join(repo.path, ".rvw", "review"), run };
}

function read(root: string, path: string): string {
  return readFileSync(join(root, path), "utf8");
}

function put(root: string, path: string, text: string): void {
  const file = join(root, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
}

describe("rvw add finding", () => {
  it("writes the finding at the next id and echoes the lines it landed on, numbered", async () => {
    const b = await draft();
    const run = await b.run(
      ["add", "finding", "a.txt:2-4", "-s", "important", "-t", "bug"],
      "**Two is shouted**\n\nWhy it matters.\n",
    );
    expect(run.stderr).toBe("");
    expect(run.code).toBe(0);
    expect(run.stdout).toBe(
      "findings/010-two-is-shouted.md: a.txt:2-4\n  2 │ TWO\n  3 │ three\n  4 │ four\n",
    );
    expect(read(b.draft, "findings/010-two-is-shouted.md")).toBe(
      "---\nat: a.txt:2-4\nseverity: important\ntag: bug\n---\n**Two is shouted**\n\nWhy it matters.\n",
    );
    const next = await b.run(["add", "finding", "a.txt:2@deletions", "--json"], "Old two.");
    expect(JSON.parse(next.stdout)).toEqual({
      ok: true,
      file: "findings/020-old-two.md",
      id: "020",
      at: "a.txt:2@deletions",
      lines: [{ line: 2, text: "two" }],
      siblings: [],
      replaced: false,
      rewrote: [],
    });
  });

  it("writes a whole finding in one call: the body, and the evidence and postable files named", async () => {
    const b = await draft();
    put(b.draft, "../../out.txt", "$ grep TWO a.txt\nTWO\n");
    put(b.draft, "../../author.md", "Two is loud now.\n");
    const run = await b.run(
      [
        "add",
        "finding",
        "a.txt:2",
        "-s",
        "minor",
        "--evidence",
        "out.txt",
        "--postable",
        "author.md",
      ],
      "Two is shouted.",
    );
    expect(run.stderr).toBe("");
    expect(run.stdout).toBe(
      "findings/010-two-is-shouted.md: a.txt:2\n  2 │ TWO\nfindings/010-two-is-shouted.evidence.md\nfindings/010-two-is-shouted.postable.md\n",
    );
    expect(read(b.draft, "findings/010-two-is-shouted.evidence.md")).toBe(
      "$ grep TWO a.txt\nTWO\n",
    );
    expect(read(b.draft, "findings/010-two-is-shouted.postable.md")).toBe("Two is loud now.\n");
  });

  it("writes nothing when a sibling is refused, and says which file could not be read", async () => {
    const b = await draft();
    put(b.draft, "../../author.md", "See [it](nowhere.txt:3).\n");
    const refused = await b.run(
      ["add", "finding", "a.txt:2", "--postable", "author.md"],
      "Two is shouted.",
    );
    expect(refused.code).toBe(1);
    expect(existsSync(join(b.draft, "findings"))).toBe(false);
    const missing = await b.run(["add", "finding", "a.txt:2", "--evidence", "gone.txt"], "Two.");
    expect(missing.code).toBe(2);
    expect(missing.stderr).toContain("cannot read --evidence gone.txt");
  });

  it("--replace keeps the id, the body and what is not given, and moves the cards that named it", async () => {
    const b = await draft();
    await b.run(["add", "finding", "a.txt:2", "-s", "important", "-t", "bug"], "Two is shouted.");
    await b.run(["add", "evidence", "010"], "out\n");
    put(
      b.draft,
      "review.md",
      "---\ntitle: T\n---\nSee <Finding at='a.txt:2'>the shout</Finding>, and <Finding at='a.txt:4'>x</Finding>.\n",
    );
    put(
      b.draft,
      "layers/010-text.md",
      '---\nlabel: Text\nranges: |\n  a.txt\n---\n<Finding at="a.txt:2" />\n',
    );
    const moved = await b.run(["add", "finding", "a.txt:2-4", "--replace", "010", "-s", "minor"]);
    expect(moved.code).toBe(0);
    expect(moved.stderr).toBe(
      "rewrote <Finding at='a.txt:2'> to at='a.txt:2-4' in layers/010-text.md, review.md\n",
    );
    expect(readdirSync(join(b.draft, "findings"))).toEqual([
      "010-two-is-shouted.evidence.md",
      "010-two-is-shouted.md",
    ]);
    expect(read(b.draft, "findings/010-two-is-shouted.md")).toBe(
      "---\nat: a.txt:2-4\nseverity: minor\ntag: bug\n---\nTwo is shouted.\n",
    );
    expect(read(b.draft, "review.md")).toBe(
      "---\ntitle: T\n---\nSee <Finding at='a.txt:2-4'>the shout</Finding>, and <Finding at='a.txt:4'>x</Finding>.\n",
    );
    expect(read(b.draft, "layers/010-text.md")).toContain('<Finding at="a.txt:2-4" />');
    const body = await b.run(["add", "finding", "a.txt:2-4", "--replace", "010"], "Reworded.");
    expect(body.stderr).toBe("");
    expect(read(b.draft, "findings/010-two-is-shouted.md")).toBe(
      "---\nat: a.txt:2-4\nseverity: minor\ntag: bug\n---\nReworded.\n",
    );
    const none = await b.run(["add", "finding", "a.txt:2", "--replace", "090"], "x");
    expect(none.code).toBe(2);
  });

  it("refuses a place that does not place, with the nearest that would, and writes nothing", async () => {
    const b = await draft();
    const run = await b.run(["add", "finding", "a.txt:3-9"], "Past the end.\n");
    expect(run.code).toBe(1);
    expect(run.stderr).toContain("findings/010-past-the-end.md:");
    expect(run.stderr).toContain("commentAnchorOutdated");
    expect(run.stderr).toContain("did you mean `a.txt:3-4` (its lines inside the nearest hunk)");
    expect(readdirSync(b.draft)).not.toContain("findings");
  });

  it("refuses a place the folder cannot read, located in the file it would have written", async () => {
    const b = await draft();
    const run = await b.run(["add", "finding", "a.txt"], "No lines.\n");
    expect(run.code).toBe(1);
    expect(run.stderr).toMatch(/^findings\/010-no-lines\.md:2:\d+ /mu);
  });

  it("refuses an empty body, and a terminal on stdin with exit 2", async () => {
    const b = await draft();
    expect((await b.run(["add", "finding", "a.txt:4"], "\n")).code).toBe(1);
    const tty = await b.run(["add", "finding", "a.txt:4"]);
    expect(tty.code).toBe(2);
    expect(tty.stderr).toContain("rvw add finding a.txt:4 < body.md");
  });

  it("refuses a stdin with nothing on it, open or closed, with how to pipe the body, exit 2", async () => {
    const b = await draft();
    const nothing = await b.run(["add", "finding", "a.txt:4"], "");
    expect(nothing.code).toBe(2);
    expect(nothing.stderr).toContain(
      "nothing came on stdin, and the finding's body comes there — rvw add finding a.txt:4 < body.md",
    );
    const silentBody = await runCli(["add", "finding", "a.txt:4"], {
      cwd: dirname(dirname(b.draft)),
      env: FIXTURE_ENV,
      readStdinUnlessIdle: () => ({ ok: false, reason: "silent" }),
    });
    expect(silentBody.code).toBe(2);
    expect(silentBody.stderr).toContain(
      "the finding's body comes on stdin, which is open with nothing on it — rvw add finding a.txt:4 < body.md",
    );
    expect(readdirSync(b.draft)).not.toContain("findings");
  });

  it("refuses at once, never hanging, when the built rvw is handed an open pipe nobody writes to", async () => {
    const cli = installBundle();
    const repo = minimalRepo();
    expect(rvw(cli, repo, ["init", "--base", repo.base]).status).toBe(0);
    const child = spawn("node", [cli.bundle, "add", "finding", "a.txt:4"], { cwd: repo.path });
    const stderr: string[] = [];
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => stderr.push(chunk));
    // stdin is left open and never written: an agent's idle shell. Killed if it outlives the
    // budget, which a hang would, so a regression fails here instead of timing the suite out.
    const guard = setTimeout(() => child.kill("SIGKILL"), HANG_BUDGET_MS);
    const status = await new Promise<number | null>((settle) => {
      child.on("close", (code) => settle(code));
    });
    clearTimeout(guard);
    child.stdin.end();
    expect(status).toBe(2);
    expect(stderr.join("")).toContain(
      "open with nothing on it — rvw add finding a.txt:4 < body.md",
    );
    expect(existsSync(join(repo.path, ".rvw", "review", "findings"))).toBe(false);
  });
});

describe("rvw add evidence and postable", () => {
  it("writes each beside the finding an id names, and refuses a second unless --replace", async () => {
    const b = await draft();
    await b.run(["add", "finding", "a.txt:4"], "Four is new.\n");
    const evidence = await b.run(["add", "evidence", "010"], "$ cat a.txt\nfour\n");
    expect(evidence.code).toBe(0);
    expect(evidence.stdout).toBe("findings/010-four-is-new.evidence.md\n");
    expect(read(b.draft, "findings/010-four-is-new.evidence.md")).toBe("$ cat a.txt\nfour\n");

    const again = await b.run(["add", "evidence", "10"], "other\n");
    expect(again.code).toBe(2);
    expect(again.stderr).toContain("--replace");
    const replaced = await b.run(["add", "evidence", "010-four-is-new", "--replace"], "other\n");
    expect(replaced.code).toBe(0);
    expect(read(b.draft, "findings/010-four-is-new.evidence.md")).toBe("other\n");

    expect((await b.run(["add", "postable", "010"], "Line 4 is new: [see](a.txt:4).\n")).code).toBe(
      0,
    );
  });

  it("refuses a postable whose reference does not resolve, and an id no finding has", async () => {
    const b = await draft();
    await b.run(["add", "finding", "a.txt:4"], "Four is new.\n");
    const dead = await b.run(["add", "postable", "010"], "See [x](a.txt:40).\n");
    expect(dead.code).toBe(1);
    expect(dead.stderr).toContain("findings/010-four-is-new.postable.md:1:9 referenceOutdated");
    expect(readdirSync(join(b.draft, "findings"))).toEqual(["010-four-is-new.md"]);

    const none = await b.run(["add", "evidence", "030"], "x\n");
    expect(none.code).toBe(2);
    expect(none.stderr).toContain("no finding 030 in the draft — the findings are 010-four-is-new");
  });
});

describe("rvw add layer", () => {
  it("writes a ranges: | block, whole files allowed, after the last layer or between two", async () => {
    const b = await draft();
    const first = await b.run([
      "add",
      "layer",
      "The text",
      "a.txt:1-4 | the new side",
      "--summary",
      "One file",
    ]);
    expect(first.code).toBe(0);
    expect(first.stdout).toBe("layers/010-the-text.md: 1 range(s), each places\n");
    expect(read(b.draft, "layers/010-the-text.md")).toBe(
      "---\nlabel: The text\nsummary: One file\nranges: |\n  a.txt:1-4 | the new side\n---\n",
    );
    expect((await b.run(["add", "layer", "Last", "a.txt"])).code).toBe(0);
    const between = await b.run(["add", "layer", "Middle", "a.txt:2@deletions", "--after", "010"]);
    expect(between.code).toBe(0);
    expect(readdirSync(join(b.draft, "layers")).toSorted()).toEqual([
      "010-the-text.md",
      "015-middle.md",
      "020-last.md",
    ]);
  });

  it("--rest takes every changed line no other layer holds, and refuses when there is none", async () => {
    const b = await draft();
    expect((await b.run(["add", "layer", "Two", "a.txt:2-3"])).code).toBe(0);
    const rest = await b.run(["add", "layer", "The rest", "--rest", "--skim"]);
    expect(rest.stderr).toBe("");
    expect(rest.stdout).toBe("layers/020-the-rest.md: 2 range(s), each places\n");
    expect(read(b.draft, "layers/020-the-rest.md")).toBe(
      "---\nlabel: The rest\nskim: true\nranges: |\n  a.txt:2@deletions\n  a.txt:4\n---\n",
    );
    const none = await b.run(["add", "layer", "Again", "--rest"]);
    expect(none.code).toBe(2);
    expect(none.stderr).toContain("--rest found nothing: every changed line is in a layer already");
    const both = await b.run(["add", "layer", "Both", "a.txt", "--rest"]);
    expect(both.code).toBe(2);
  });

  it("--replace keeps the layer's name and what is not given", async () => {
    const b = await draft();
    await b.run(["add", "layer", "Text", "a.txt:1-4", "--summary", "One", "--describe"], "Why.\n");
    const relabelled = await b.run(["add", "layer", "The text", "--replace", "010"]);
    expect(relabelled.code).toBe(0);
    expect(relabelled.stdout).toBe("layers/010-text.md: 1 range(s), each places\n");
    expect(read(b.draft, "layers/010-text.md")).toBe(
      "---\nlabel: The text\nsummary: One\nranges: |\n  a.txt:1-4\n---\nWhy.\n",
    );
    expect(
      (await b.run(["add", "layer", "The text", "a.txt", "--replace", "010", "--skim"])).code,
    ).toBe(0);
    expect(read(b.draft, "layers/010-text.md")).toBe(
      "---\nlabel: The text\nsummary: One\nskim: true\nranges: |\n  a.txt\n---\nWhy.\n",
    );
    expect(readdirSync(join(b.draft, "layers"))).toEqual(["010-text.md"]);
  });

  it("numbers a new layer before init's Unsorted scaffold, and coverage does not count the scaffold", async () => {
    const repo = minimalRepo();
    const home = realpathSync(mkdtempSync(join(tmpdir(), "rvw-home-")));
    const run = (args: readonly string[]): Promise<CliResult> =>
      runCli(args, { cwd: repo.path, home, env: { ...FIXTURE_ENV, RVW_HOME: home } });
    expect((await run(["init", "--base", repo.base, "--layers", "files"])).code).toBe(0);
    const root = join(repo.path, ".rvw", "review");
    put(root, "review.md", "---\ntitle: T\n---\nBody.\n");
    const before = await run(["check", "--coverage", "--json"]);
    expect(JSON.parse(before.stdout)).toMatchObject({
      stage: "coverage",
      complete: false,
      uncoveredRanges: ["a.txt:2@deletions", "a.txt:2", "a.txt:4"],
    });
    expect((await run(["add", "layer", "First", "a.txt:2-3"])).code).toBe(0);
    expect((await run(["add", "layer", "Second", "--rest"])).code).toBe(0);
    expect(readdirSync(join(root, "layers"))).toEqual([
      "010-first.md",
      "020-second.md",
      "999-unsorted.md",
    ]);
    const after = await run(["check", "--coverage"]);
    expect(after.code).toBe(0);
    expect(after.stdout).toContain("ready to hand over — valid and every changed line covered\n");
  });

  it("reads a description only with --describe", async () => {
    const b = await draft();
    expect(
      (await b.run(["add", "layer", "Text", "a.txt", "--describe"], "Read this.\n")).code,
    ).toBe(0);
    expect(read(b.draft, "layers/010-text.md")).toBe(
      "---\nlabel: Text\nranges: |\n  a.txt\n---\nRead this.\n",
    );
  });

  it("writes skim: true with --skim, where the writer puts the key", async () => {
    const b = await draft();
    const run = await b.run(["add", "layer", "Lockfile", "a.txt", "--summary", "Bumps", "--skim"]);
    expect(run.code).toBe(0);
    expect(read(b.draft, "layers/010-lockfile.md")).toBe(
      "---\nlabel: Lockfile\nsummary: Bumps\nskim: true\nranges: |\n  a.txt\n---\n",
    );
    const back = readReviewFiles(
      new Map([
        ["review.json", new TextEncoder().encode(read(b.draft, "review.json"))],
        [
          "layers/010-lockfile.md",
          new TextEncoder().encode(read(b.draft, "layers/010-lockfile.md")),
        ],
      ]),
      "strict",
    );
    expect(back.ok && back.layers.map((layer) => layer.skim)).toEqual([true]);
  });

  it("refuses a range that does not place, and an insertion with no room, never renumbering", async () => {
    const b = await draft();
    const off = await b.run(["add", "layer", "Off", "a.txt:9-12"]);
    expect(off.code).toBe(1);
    expect(off.stderr).toContain("layers/010-off.md:");
    expect(off.stderr).toContain("did you mean `a.txt:1-4` (hunk extent)");

    put(b.draft, "layers/010-a.md", "---\nlabel: A\nranges: |\n  a.txt:1-4\n---\n");
    put(b.draft, "layers/011-b.md", "---\nlabel: B\nranges: |\n  a.txt:2@deletions\n---\n");
    const full = await b.run(["add", "layer", "C", "a.txt", "--after", "010"]);
    expect(full.code).toBe(2);
    expect(full.stderr).toContain("no id between 010-a and 011-b");
  });
});

describe("rvw add overview", () => {
  it("writes over init's empty review.md, quoting a title YAML would misread, and reads back as typed", async () => {
    const b = await draft();
    const title = "Parse: headers # end at 'a' blank line";
    const run = await b.run(
      ["add", "overview", "--title", title, "--verdict", "caution"],
      "The loop stops early.\n",
    );
    expect(run.stderr).toBe("");
    expect(run.code).toBe(0);
    expect(run.stdout).toBe("review.md: title and body written\n");
    const text = read(b.draft, "review.md");
    expect(text).toBe(
      `---\ntitle: "Parse: headers # end at 'a' blank line"\nverdict: caution\n---\nThe loop stops early.\n`,
    );
    const back = readReviewFiles(
      new Map([
        ["review.json", new TextEncoder().encode(read(b.draft, "review.json"))],
        ["review.md", new TextEncoder().encode(text)],
      ]),
      "strict",
    );
    expect(back.ok && back.overview).toEqual({
      title,
      verdict: "caution",
      body: "The loop stops early.",
    });
  });

  it("replaces a written overview only with --replace, keeping its body and verdict unless given", async () => {
    const b = await draft();
    expect((await b.run(["add", "overview", "--title", "First"], "Body one.")).code).toBe(0);
    const before = read(b.draft, "review.md");
    const again = await b.run(["add", "overview", "--title", "Second"], "Body two.");
    expect(again.code).toBe(2);
    expect(again.stderr).toContain("review.md already holds an overview — pass --replace");
    expect(read(b.draft, "review.md")).toBe(before);
    const verdict = await b.run([
      "add",
      "overview",
      "--title",
      "Second",
      "--verdict",
      "ready",
      "--replace",
    ]);
    expect(verdict.stdout).toBe("review.md: title written, body kept\n");
    expect(read(b.draft, "review.md")).toBe("---\ntitle: Second\nverdict: ready\n---\nBody one.\n");
    const kept = await b.run(["add", "overview", "--title", "Third", "--replace"], "Body three.\n");
    expect(kept.code).toBe(0);
    expect(read(b.draft, "review.md")).toBe(
      "---\ntitle: Third\nverdict: ready\n---\nBody three.\n",
    );
  });

  it("writes a title alone and leaves the missing body to rvw check; refuses an empty title", async () => {
    const b = await draft();
    const run = await b.run(["add", "overview", "--title", "Just a title"]);
    expect(run.code).toBe(0);
    expect(run.stdout).toContain("no body yet");
    expect(read(b.draft, "review.md")).toBe("---\ntitle: Just a title\n---\n");
    expect((await b.run(["check"])).stderr).toContain("review.md");
    const long = await b.run(["add", "overview", "--title", "", "--replace"]);
    expect(long.code).toBe(1);
    expect(long.stderr).toContain("nothing written");
    expect(long.stderr).toContain("review.md:2:1");
    expect(read(b.draft, "review.md")).toBe("---\ntitle: Just a title\n---\n");
  });

  it("refuses a title holding a line break before reading anything, and writes nothing", async () => {
    const b = await draft();
    const before = read(b.draft, "review.md");
    for (const title of ["two\nlines", "carriage\rreturn"]) {
      const run = await b.run(["add", "overview", "--title", title], "A body.\n");
      expect(run.code).toBe(2);
      expect(run.stderr).toContain("a title is one line — it holds a line break");
      expect(read(b.draft, "review.md")).toBe(before);
    }
  });

  it("removes the verdict with --verdict none, and keeps the title when --replace names none", async () => {
    const b = await draft();
    const first = ["add", "overview", "--title", "First", "--verdict", "blocked"];
    expect((await b.run(first, "Body one.")).code).toBe(0);
    const cleared = await b.run(["add", "overview", "--replace", "--verdict", "none"]);
    expect(cleared.stderr).toBe("");
    expect(cleared.code).toBe(0);
    expect(read(b.draft, "review.md")).toBe("---\ntitle: First\n---\nBody one.\n");
    const body = await b.run(["add", "overview", "--replace"], "Body two.\n");
    expect(body.code).toBe(0);
    expect(read(b.draft, "review.md")).toBe("---\ntitle: First\n---\nBody two.\n");
  });

  it("writes --because and --about after the verdict, and --replace keeps each unless given or none", async () => {
    const b = await draft();
    const because = "One header is lost: an empty value ends them.";
    const about = "Headers end at a blank line, so a value may be empty.";
    const first = await b.run(
      [
        "add",
        "overview",
        "--title",
        "First",
        "--verdict",
        "caution",
        "--because",
        because,
        "--about",
        about,
      ],
      "Body one.",
    );
    expect(first.stderr).toBe("");
    expect(first.code).toBe(0);
    const written = `---\ntitle: First\nverdict: caution\nbecause: "${because}"\nabout: ${about}\n---\nBody one.\n`;
    expect(read(b.draft, "review.md")).toBe(written);
    const kept = await b.run(["add", "overview", "--replace", "--title", "Second"]);
    expect(kept.code).toBe(0);
    expect(read(b.draft, "review.md")).toBe(written.replace("First", "Second"));
    const removed = await b.run([
      "add",
      "overview",
      "--replace",
      "--verdict",
      "none",
      "--because",
      "none",
      "--about",
      "none",
    ]);
    expect(removed.stderr).toBe("");
    expect(removed.code).toBe(0);
    expect(read(b.draft, "review.md")).toBe("---\ntitle: Second\n---\nBody one.\n");
  });

  it("refuses, located and with nothing written, what rvw check would refuse in them", async () => {
    const b = await draft();
    const start = ["add", "overview", "--title", "T", "--verdict", "ready"];
    expect((await b.run(start, "Body.")).code).toBe(0);
    const before = read(b.draft, "review.md");
    const cases: readonly (readonly [readonly string[], string])[] = [
      [
        ["--about", "a".repeat(MAX_ABOUT_LENGTH + 1)],
        `review.md:4:1 fieldInvalid "about": Too big: expected string to have <=${MAX_ABOUT_LENGTH} characters`,
      ],
      [
        ["--because", "two\nlines"],
        'review.md:4:1 fieldInvalid "because": one line: it holds a line break',
      ],
      [
        ["--about", ""],
        'review.md:4:1 fieldInvalid "about": Too small: expected string to have >=1 characters',
      ],
      [
        ["--verdict", "none", "--because", "A reason."],
        "review.md:3:1 becauseWithoutVerdict the overview's because is the reason for a verdict, and it has none — set verdict, or remove because",
      ],
    ];
    for (const [flags, line] of cases) {
      const run = await b.run(["add", "overview", "--replace", ...flags]);
      expect({ flags, code: run.code, stderr: run.stderr }).toEqual({
        flags,
        code: 1,
        stderr: `1 problem(s) — nothing written\n${line}\n`,
      });
      expect(read(b.draft, "review.md")).toBe(before);
    }
  });

  it("refuses a because with no verdict on an overview with no body yet, and writes one with a verdict", async () => {
    const b = await draft();
    const before = read(b.draft, "review.md");
    const refused = await b.run(["add", "overview", "--title", "T", "--because", "A reason."]);
    expect({ code: refused.code, stderr: refused.stderr }).toEqual({
      code: 1,
      stderr:
        "1 problem(s) — nothing written\nreview.md:3:1 becauseWithoutVerdict the overview's because is the reason for a verdict, and it has none — set verdict, or remove because\n",
    });
    expect(read(b.draft, "review.md")).toBe(before);
    const flags = [
      "add",
      "overview",
      "--title",
      "T",
      "--verdict",
      "caution",
      "--because",
      "A reason.",
    ];
    const written = await b.run(flags);
    expect(written.stderr).toBe("");
    expect(written.code).toBe(0);
    expect(read(b.draft, "review.md")).toBe(
      "---\ntitle: T\nverdict: caution\nbecause: A reason.\n---\n",
    );
  });

  it("asks for --title when there is no overview to keep one from", async () => {
    const b = await draft();
    const run = await b.run(["add", "overview", "--verdict", "ready"], "A body.\n");
    expect(run.code).toBe(2);
    expect(run.stderr).toContain("no title to write — pass --title");
    expect(read(b.draft, "review.md")).toBe("---\ntitle:\n---\n");
  });
});

describe("what rvw add writes, rvw check and rvw emit pass", () => {
  it("init → add overview → add layer → add finding → add evidence → add postable → check → emit --dry-run", async () => {
    const b = await draft();
    const overview = ["add", "overview", "--title", "Two and four", "--verdict", "ready"];
    expect((await b.run(overview, "Two is shouted now.\n")).code).toBe(0);
    expect((await b.run(["add", "layer", "The text", "a.txt"])).code).toBe(0);
    expect((await b.run(["add", "finding", "a.txt:4", "-s", "minor"], "Four is new.\n")).code).toBe(
      0,
    );
    expect((await b.run(["add", "evidence", "010"], "four\n")).code).toBe(0);
    expect((await b.run(["add", "postable", "010"], "Is [four](a.txt:4) meant?\n")).code).toBe(0);
    const check = await b.run(["check", "--coverage"]);
    expect(check.stderr).toBe("");
    expect(check.code).toBe(0);
    expect(check.stdout).toContain("coverage 100%");
    expect((await b.run(["emit", "--dry-run", "--no-open"])).code).toBe(0);
  });

  it("no add verb refuses a draft check accepts: cards, <Code> and references at the head, chapter links", async () => {
    // Every text that can name something beyond its own file names something here — a finding, a
    // layer, a file the change leaves alone — so a verb whose gate sees less than `check` does
    // refuses where `check` passes. `--rest` once did, on the description's card and reference.
    const b = await draft({ "README.md": "r1\nr2\nr3\n" });
    const prose = [
      "See [the readme](README.md:1-2) and <Chapter label='The rest'>the rest</Chapter>.",
      "",
      "<Finding at='a.txt:2' />",
      "",
      "<Code at='README.md:2-3' />",
    ].join("\n");
    put(b.draft, "../../author.md", "As [the readme](README.md:2) says.\n");
    put(b.draft, "../../out.txt", "TWO\n");
    const steps: [readonly string[], string?][] = [
      [["add", "finding", "a.txt:2", "-s", "minor", "--postable", "author.md"], "Two is shouted."],
      [["add", "layer", "The text", "a.txt:2-3", "--describe"], prose],
      [["add", "layer", "The rest", "--rest", "--skim"]],
      [["add", "overview", "--title", "Two and four"], prose],
      [["add", "evidence", "010"], "TWO\n"],
      [["add", "postable", "010", "--replace"], "Per [the readme](README.md:1-3)."],
      [
        [
          "add",
          "finding",
          "a.txt:2",
          "--replace",
          "010",
          "-s",
          "important",
          "--evidence",
          "out.txt",
        ],
      ],
      [["add", "layer", "The text", "--replace", "010", "--summary", "Line two"]],
      [["add", "layer", "The rest", "--rest", "--replace", "020"]],
      [["add", "overview", "--replace", "--verdict", "caution"], prose],
    ];
    for (const [args, stdin] of steps) {
      const run = await b.run(args, stdin);
      expect({ args, stderr: run.stderr, code: run.code }).toEqual({ args, stderr: "", code: 0 });
    }
    const check = await b.run(["check", "--coverage"]);
    expect(check.stderr).toBe("");
    expect(check.code).toBe(0);
    expect((await b.run(["emit", "--dry-run", "--no-open"])).code).toBe(0);
  });
});
