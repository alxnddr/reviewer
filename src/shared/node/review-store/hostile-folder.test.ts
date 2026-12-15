import { spawnSync } from "node:child_process";
import {
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  realpathSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { EDGES_ARTIFACT } from "../../review-files/fixtures";
import { filesOfArtifact } from "../../review-files/write";
import { MAX_REVIEW_ENTRIES, REVIEW_MAX_BYTES } from "./limits";
import { readReviewSource } from "./read";
import { sealedFiles, writeReviewFolder } from "./write";

const ROOT = realpathSync(mkdtempSync(join(tmpdir(), "rvw-hostile-")));
let scratches = 0;

function scratch(): string {
  scratches += 1;
  const dir = join(ROOT, String(scratches));
  mkdirSync(dir);
  return dir;
}

afterAll(() => {
  spawnSync("rm", ["-rf", ROOT]);
});

async function writtenFolder(): Promise<string> {
  const sealed = sealedFiles(filesOfArtifact(EDGES_ARTIFACT));
  if (!sealed.ok) {
    throw new Error("must seal");
  }
  const folder = join(scratch(), "a.reviewer");
  expect(await writeReviewFolder(folder, sealed.files)).toMatchObject({ ok: true });
  return folder;
}

function caseSensitiveScratch(): boolean {
  const folder = scratch();
  closeSync(openSync(join(folder, "a"), "wx"));
  return !existsSync(join(folder, "A"));
}

describe("a hostile folder", () => {
  it.skipIf(!caseSensitiveScratch())(
    "refuses two folders whose names fold to one file on a Mac (case-sensitive volumes only)",
    async () => {
      const folder = await writtenFolder();
      mkdirSync(join(folder, "FINDINGS"));
      writeFileSync(join(folder, "FINDINGS", "005-hidden.md"), "x");
      expect(await readReviewSource(folder)).toEqual({
        ok: false,
        code: "duplicateEntry",
        name: "findings",
      });
    },
  );

  it("refuses a symlink to a file inside it", async () => {
    const folder = await writtenFolder();
    symlinkSync("/etc/hosts", join(folder, "findings", "999-link.md"));
    expect(await readReviewSource(folder)).toEqual({
      ok: false,
      code: "symlinkInside",
      name: "findings/999-link.md",
    });
  });

  it("refuses a symlinked folder inside it", async () => {
    const folder = await writtenFolder();
    const elsewhere = scratch();
    symlinkSync(elsewhere, join(folder, "layers", "999-linked"));
    expect(await readReviewSource(folder)).toEqual({
      ok: false,
      code: "symlinkInside",
      name: "layers/999-linked",
    });
  });

  it("refuses a folder nested deeper than any layer can be, before walking into it", async () => {
    const folder = await writtenFolder();
    mkdirSync(join(folder, "layers", "a", "b", "c", "d", "e", "f"), { recursive: true });
    expect(await readReviewSource(folder)).toEqual({
      ok: false,
      code: "tooDeep",
      name: "layers/a/b/c/d/e/f",
    });
  });

  it("refuses files that sum past the cap, before reading any", async () => {
    const folder = await writtenFolder();
    const big = join(folder, "findings", "999-big.md");
    writeFileSync(big, "");
    truncateSync(big, REVIEW_MAX_BYTES);
    expect(await readReviewSource(folder)).toEqual({
      ok: false,
      code: "tooLarge",
      measure: "onDisk",
    });
  });

  it(
    "refuses more entries than the cap",
    async () => {
      const folder = await writtenFolder();
      const crowd = join(folder, "crowd");
      mkdirSync(crowd);
      for (let index = 0; index <= MAX_REVIEW_ENTRIES; index += 1) {
        writeFileSync(join(crowd, String(index)), "");
      }
      expect(await readReviewSource(folder)).toEqual({ ok: false, code: "tooManyEntries" });
    },
    CROWD_MS,
  );

  const mkfifo = "/usr/bin/mkfifo";
  it.skipIf(!existsSync(mkfifo))(
    "refuses a FIFO inside it rather than block reading one (needs mkfifo, on macOS and Linux)",
    async () => {
      const folder = await writtenFolder();
      expect(spawnSync(mkfifo, [join(folder, "findings", "999-pipe.md")]).status).toBe(0);
      expect(await readReviewSource(folder)).toEqual({
        ok: false,
        code: "specialFile",
        name: "findings/999-pipe.md",
      });
    },
  );

  it("refuses a zip past the cap by its size, before reading it", async () => {
    const zip = join(scratch(), "big.reviewer.zip");
    writeFileSync(zip, "");
    truncateSync(zip, REVIEW_MAX_BYTES + 1);
    expect(await readReviewSource(zip)).toEqual({
      ok: false,
      code: "tooLarge",
      measure: "onDisk",
    });
  });
});

const CROWD_MS = 30_000;
