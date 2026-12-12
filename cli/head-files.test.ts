import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { FIXTURE_ENV, SPAWN_SUITE_TIMEOUT_MS, fixtureGit } from "./fixtures";
import { blobOf, headFailureMessage, headFiles } from "./head-files";

// The gate's read of files at the review's head (`cli/head-files.ts`), against a real repository:
// what a file, a missing path, a directory, a binary blob and a name with a glob character in it
// read as, that a later commit's edits are not what is read, and that a head git cannot resolve
// is a failure the command hears about — but only once something is asked.

vi.setConfig({ testTimeout: SPAWN_SUITE_TIMEOUT_MS });

let root: string;
let reviewed: string;

beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "rvw-head-files-")));
  fixtureGit(root, "init", "-q", "-b", "main", ".");
  writeFileSync(join(root, "three.ts"), "one\ntwo\nthree\n");
  writeFileSync(join(root, "unterminated.ts"), "one\ntwo");
  writeFileSync(join(root, "empty.ts"), "");
  writeFileSync(join(root, "image.bin"), Buffer.from([0x89, 0x50, 0x00, 0x01]));
  writeFileSync(join(root, "star*.ts"), "glob\n");
  writeFileSync(join(root, "start.ts"), "not the glob\nat all\n");
  mkdirSync(join(root, "dir"));
  writeFileSync(join(root, "dir", "inner.ts"), "inner\n");
  fixtureGit(root, "add", ".");
  fixtureGit(root, "commit", "-q", "-m", "reviewed");
  reviewed = fixtureGit(root, "rev-parse", "HEAD").trim();
  // A later commit the review was not written against: the read must not see it.
  writeFileSync(join(root, "three.ts"), "one\ntwo\nthree\nfour\nfive\n");
  fixtureGit(root, "commit", "-q", "-am", "later");
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("headFiles", () => {
  it("reads each kind of path at the reviewed commit, not at the branch's tip", () => {
    const { deps, failures } = headFiles(FIXTURE_ENV, root, reviewed);
    expect(deps.head.rev).toBe(reviewed);
    expect(deps.head.read("three.ts")).toEqual({ kind: "text", lines: 3 });
    expect(deps.head.read("unterminated.ts")).toEqual({ kind: "text", lines: 2 });
    expect(deps.head.read("empty.ts")).toEqual({ kind: "text", lines: 0 });
    expect(deps.head.read("dir/inner.ts")).toEqual({ kind: "text", lines: 1 });
    expect(deps.head.read("image.bin")).toEqual({ kind: "binary" });
    expect(deps.head.read("dir")).toEqual({ kind: "absent" });
    expect(deps.head.read("missing.ts")).toEqual({ kind: "absent" });
    // A `*` is a character in a name, not a glob over `start.ts`.
    expect(deps.head.read("star*.ts")).toEqual({ kind: "text", lines: 1 });
    expect(deps.head.read("sta*.ts")).toEqual({ kind: "absent" });
    expect(failures()).toEqual([]);
  });

  it("answers a file past the read cap from its listed size, without reading it", () => {
    const { deps, failures } = headFiles(FIXTURE_ENV, root, reviewed, 10);
    // "one\ntwo\nthree\n" is 14 bytes; "glob\n" is 5.
    expect(deps.head.read("three.ts")).toEqual({ kind: "tooLarge", bytes: 14, limit: 10 });
    expect(deps.head.read("star*.ts")).toEqual({ kind: "text", lines: 1 });
    expect(failures()).toEqual([]);
  });

  it("reads a branch head as well as a sha", () => {
    const { deps } = headFiles(FIXTURE_ENV, root, "main");
    expect(deps.head.read("three.ts")).toEqual({ kind: "text", lines: 5 });
  });

  it("asks git nothing until a path is asked about, so an unreadable head costs nothing unused", () => {
    const { failures } = headFiles(FIXTURE_ENV, join(root, "no-such-repo"), reviewed);
    expect(failures()).toEqual([]);
  });

  it("answers unread and keeps the failure when the head cannot be read, once", () => {
    const missing = "0".repeat(40);
    const { deps, failures } = headFiles(FIXTURE_ENV, root, missing);
    expect(deps.head.read("three.ts")).toEqual({ kind: "unread" });
    expect(deps.head.read("dir/inner.ts")).toEqual({ kind: "unread" });
    expect(failures()).toHaveLength(1);
    expect(headFailureMessage(failures())).toContain(
      `cannot read ${missing} in ${root} to check the references outside the diff`,
    );
  });
});

describe("blobOf", () => {
  const OID = "3b18e512dba79e4c8300dd08aeb37f8e728b8dad";
  const BLOB = `100644 blob ${OID}     142\tsrc/a.ts\0`;

  it("takes the blob listed for exactly the path asked about, with its size", () => {
    expect(blobOf(BLOB, "src/a.ts")).toEqual({ object: OID, bytes: 142 });
    expect(blobOf(`100644 blob ${OID} 40000000\tbig.bin\0`, "big.bin")).toEqual({
      object: OID,
      bytes: 40_000_000,
    });
    expect(blobOf(BLOB, "src/a")).toBeNull();
    expect(blobOf("", "src/a.ts")).toBeNull();
  });

  it("is not a file when it is a directory or a submodule", () => {
    expect(blobOf(`040000 tree ${OID}       -\tsrc\0`, "src")).toBeNull();
    expect(blobOf(`160000 commit ${OID}       -\tvendor\0`, "vendor")).toBeNull();
  });
});
