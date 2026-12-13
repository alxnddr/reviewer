import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { getRandomValues } from "node:crypto";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { zipSync } from "fflate/browser";
import { afterAll, describe, expect, it } from "vitest";
import { parseArtifactTolerantly, type ReviewArtifact } from "../../review";
import { EDGES_ARTIFACT, GENERATED_SEEDS, generatedArtifact } from "../../review-files/fixtures";
import { filesOfLegacyArtifact } from "../../review-files/legacy";
import type { ReviewFiles } from "../../review-files/names";
import { filesOfArtifact } from "../../review-files/write";
import { MAX_REVIEW_ENTRIES, REVIEW_MAX_BYTES } from "./limits";
import { loadReview, readReviewSource, type ReviewLoad } from "./read";
import { digestOf, sealedFiles, writeReviewFolder, writeReviewZip } from "./write";
import { zipReview } from "./zip";

// The three forms of one review read as one review. Every fixture the repository carries (the
// guided-build artifacts, the hand-made artifact holding every edge, and the seeded generator's
// three hundred) is written as a `.reviewer.json`, as a sealed folder and as its zip, on a real
// disk, and `loadReview` reads the three back to deep-equal artifacts: tolerantly always, and
// strictly where the JSON is one this build writes. Then the zip's determinism and digest, the
// zips other tools make (Finder's Compress, `ditto`), the review's own path as a link, and the
// writers' refusals. The refusals of hostile input are `hostile.test.ts`.

const HERE = dirname(fileURLToPath(import.meta.url));
const GUIDED = resolve(HERE, "../../../tools/guided-artifacts");

// One directory for the file's scratch, removed by one `rm` at the end: a root and an `rm` per
// scratch cost this suite 324 spawns and 2.5 s idle in its `afterAll`, past the 10 s hook timeout
// under a full run. One `rm` of everything takes 0.6 s idle; `CLEANUP_MS` leaves room for a loaded
// machine.
const CLEANUP_MS = 60_000;
const ROOT = realpathSync(mkdtempSync(join(tmpdir(), "rvw-store-")));
let scratches = 0;

function scratch(): string {
  scratches += 1;
  const dir = join(ROOT, String(scratches));
  mkdirSync(dir);
  return dir;
}

afterAll(() => {
  spawnSync("rm", ["-rf", ROOT]);
}, CLEANUP_MS);

function sealed(files: ReviewFiles): ReviewFiles {
  const result = sealedFiles(files);
  if (!result.ok) {
    throw new Error(`did not seal: ${JSON.stringify(result.problems)}`);
  }
  return result.files;
}

/** The three forms of a review in a fresh directory: `json` holds the given bytes, the folder and
 * the zip hold `files` sealed. */
async function threeForms(
  json: string,
  files: ReviewFiles,
): Promise<{ json: string; folder: string; zip: string }> {
  const root = scratch();
  const paths = {
    json: join(root, "a.reviewer.json"),
    folder: join(root, "a.reviewer"),
    zip: join(root, "a.reviewer.zip"),
  };
  writeFileSync(paths.json, json);
  const seal = sealed(files);
  expect(await writeReviewFolder(paths.folder, seal)).toEqual({ ok: true, path: paths.folder });
  expect(await writeReviewZip(paths.zip, seal)).toEqual({ ok: true, path: paths.zip });
  return paths;
}

function loaded(load: ReviewLoad): Extract<ReviewLoad, { ok: true }> {
  if (!load.ok) {
    throw new Error(`did not load: ${JSON.stringify(load, null, 2)}`);
  }
  return load;
}

async function holdsThreeWay(artifact: ReviewArtifact): Promise<void> {
  const paths = await threeForms(JSON.stringify(artifact, null, 2), filesOfArtifact(artifact));
  for (const mode of ["tolerant", "strict"] as const) {
    const [json, folder, zip] = await Promise.all(
      [paths.json, paths.folder, paths.zip].map(async (path) =>
        loaded(await loadReview(path, mode)),
      ),
    );
    expect(json?.artifact).toEqual(artifact);
    expect(folder?.artifact).toEqual(artifact);
    expect(zip?.artifact).toEqual(artifact);
    expect([json?.leftOut, folder?.leftOut, zip?.leftOut]).toEqual([null, null, null]);
  }
}

describe("a review as JSON, as a folder and as a zip", () => {
  it.each(readdirSync(GUIDED).filter((name) => name.endsWith(".reviewer.json")))(
    "reads the guided-build artifact %s as one review in every form, and keeps what the JSON read left out",
    async (name) => {
      const raw = readFileSync(join(GUIDED, name), "utf8");
      const parsed = parseArtifactTolerantly(raw);
      if (!parsed.ok) {
        throw new Error(`${name} must read`);
      }
      const paths = await threeForms(raw, filesOfLegacyArtifact(parsed.artifact));
      const json = loaded(await loadReview(paths.json, "tolerant"));
      const folder = loaded(await loadReview(paths.folder, "tolerant"));
      const zip = loaded(await loadReview(paths.zip, "tolerant"));
      expect(folder.artifact).toEqual(json.artifact);
      expect(zip.artifact).toEqual(json.artifact);
      expect(json.leftOut).toEqual(parsed.leftOut);
      expect(zip.leftOut).toEqual(folder.leftOut);
    },
  );

  it("reads the artifact holding every edge as one review in every form and mode", async () => {
    await holdsThreeWay(EDGES_ARTIFACT);
  });

  it.each(GENERATED_SEEDS)(
    "reads generated artifact %i as one review in every form and mode",
    async (seed) => {
      await holdsThreeWay(generatedArtifact(seed));
    },
  );

  it("names the same files left out of a folder and of its zip", async () => {
    const files = new Map([
      ...filesOfArtifact(EDGES_ARTIFACT),
      ["notes.txt", new Uint8Array([1])],
      ["layers/draft.txt", new Uint8Array([2])],
    ]);
    const paths = await threeForms("{}", files);
    const folder = loaded(await loadReview(paths.folder, "tolerant"));
    const zip = loaded(await loadReview(paths.zip, "tolerant"));
    expect(folder.leftOut).toEqual({
      fields: [],
      moreFields: 0,
      wholeFileRanges: 0,
      files: ["layers/draft.txt", "notes.txt"],
      moreFiles: 0,
    });
    expect(zip.leftOut).toEqual(folder.leftOut);
    expect(zip.artifact).toEqual(folder.artifact);
    const strict = await loadReview(paths.folder, "strict");
    expect(strict.ok ? null : strict.code).toBe("invalidFiles");
  });
});

describe("digests", () => {
  it("are the same for a folder and its zip, and match what sealing wrote", async () => {
    const files = filesOfArtifact(EDGES_ARTIFACT);
    const seal = sealedFiles(files);
    if (!seal.ok) {
      throw new Error("must seal");
    }
    expect(seal.digest).toBe(digestOf(files));
    const paths = await threeForms("{}", files);
    const [folder, zip] = await Promise.all([
      readReviewSource(paths.folder),
      readReviewSource(paths.zip),
    ]);
    if (!folder.ok || folder.kind === "json" || !zip.ok || zip.kind === "json") {
      throw new Error("must read");
    }
    expect(digestOf(folder.files)).toBe(seal.digest);
    expect(digestOf(zip.files)).toBe(seal.digest);
    const loads = await Promise.all([
      loadReview(paths.folder, "strict"),
      loadReview(paths.zip, "strict"),
    ]);
    expect(loads.map((load) => (load.ok && load.kind !== "json" ? load.digest : null))).toEqual([
      "matches",
      "matches",
    ]);
  });

  it("tell a folder edited since it was sealed, and say absent for one sealed without a digest", async () => {
    const paths = await threeForms("{}", filesOfArtifact(EDGES_ARTIFACT));
    writeFileSync(join(paths.folder, "review.md"), "---\ntitle: edited\n---\nbody\n");
    const edited = loaded(await loadReview(paths.folder, "strict"));
    expect(edited.kind !== "json" && edited.digest).toBe("differs");

    const root = scratch();
    const unsealed = join(root, "b.reviewer");
    await writeReviewFolder(unsealed, filesOfArtifact(EDGES_ARTIFACT));
    const absent = loaded(await loadReview(unsealed, "strict"));
    expect(absent.kind !== "json" && absent.digest).toBe("absent");
  });

  it("refuse to seal a draft or a folder without review.json", () => {
    const draft = new Map([
      [
        "review.json",
        new TextEncoder().encode(
          JSON.stringify({
            format: 2,
            repo: "/r",
            base: "main",
            head: "feature",
            pinned: {
              base: "0123456789abcdef0123456789abcdef01234567",
              head: "89abcdef0123456789abcdef0123456789abcdef",
            },
          }),
        ),
      ],
    ]);
    const refused = sealedFiles(draft);
    expect(refused.ok ? null : refused.problems.map((problem) => problem.kind)).toEqual([
      "draftNotSealed",
    ]);
    const missing = sealedFiles(new Map());
    expect(missing.ok ? null : missing.problems.map((problem) => problem.kind)).toEqual([
      "reviewJsonMissing",
    ]);
  });
});

describe("zipReview", () => {
  it("zips the same files to the same bytes, whatever order the map holds them in", () => {
    const files = sealed(filesOfArtifact(EDGES_ARTIFACT));
    const first = zipReview(files, "a.reviewer");
    const reversed = zipReview(new Map([...files].toReversed()), "a.reviewer");
    if (!first.ok || !reversed.ok) {
      throw new Error("must zip");
    }
    expect(Buffer.from(reversed.bytes).equals(Buffer.from(first.bytes))).toBe(true);
  });

  it("refuses a root name or a path that is not one plain relative name", () => {
    const files = filesOfArtifact(EDGES_ARTIFACT);
    expect(zipReview(files, "a/b.reviewer")).toMatchObject({ ok: false, code: "badEntryName" });
    expect(zipReview(files, "..")).toMatchObject({ ok: false, code: "badEntryName" });
    expect(zipReview(new Map([["../x", new Uint8Array()]]), "a.reviewer")).toMatchObject({
      ok: false,
      code: "badEntryName",
      reason: "parent",
    });
  });
});

describe("zips other tools make", () => {
  it("reads a Finder-style zip: one top folder, a __MACOSX tree and .DS_Store files beside the review", async () => {
    const files = sealed(filesOfArtifact(EDGES_ARTIFACT));
    const entries: Record<string, Uint8Array> = {
      "x.reviewer/": new Uint8Array(),
      "x.reviewer/.DS_Store": new Uint8Array([0, 0, 0, 1]),
      "__MACOSX/": new Uint8Array(),
      "__MACOSX/x.reviewer/._review.json": new Uint8Array([5, 22, 7, 0]),
    };
    for (const [path, bytes] of files) {
      entries[`x.reviewer/${path}`] = bytes;
    }
    const root = scratch();
    const zip = join(root, "x.reviewer.zip");
    writeFileSync(zip, zipSync(entries));
    const read = loaded(await loadReview(zip, "strict"));
    expect(read.artifact).toEqual(EDGES_ARTIFACT);
    expect(read.kind !== "json" && read.digest).toBe("matches");
  });

  it("reads a zip whose files sit at its root", async () => {
    const files = sealed(filesOfArtifact(EDGES_ARTIFACT));
    const root = scratch();
    const zip = join(root, "flat.reviewer.zip");
    writeFileSync(zip, zipSync(Object.fromEntries(files)));
    expect(loaded(await loadReview(zip, "strict")).artifact).toEqual(EDGES_ARTIFACT);
  });

  const ditto = "/usr/bin/ditto";
  it.skipIf(!existsSync(ditto))(
    "reads what `ditto -c -k --keepParent` makes of a written folder (macOS only: ditto ships with it)",
    async () => {
      const paths = await threeForms("{}", filesOfArtifact(EDGES_ARTIFACT));
      const made = join(dirname(paths.folder), "made.reviewer.zip");
      const run = spawnSync(ditto, ["-c", "-k", "--keepParent", paths.folder, made]);
      expect(run.status).toBe(0);
      const read = loaded(await loadReview(made, "strict"));
      expect(read.artifact).toEqual(EDGES_ARTIFACT);
      expect(read.kind !== "json" && read.digest).toBe("matches");
    },
  );

  it.skipIf(!existsSync(ditto))(
    "reads what Finder's Compress makes, `ditto -c -k --sequesterRsrc --keepParent` (macOS only)",
    async () => {
      const paths = await threeForms("{}", filesOfArtifact(EDGES_ARTIFACT));
      const made = join(dirname(paths.folder), "compressed.reviewer.zip");
      const run = spawnSync(ditto, [
        "-c",
        "-k",
        "--sequesterRsrc",
        "--keepParent",
        paths.folder,
        made,
      ]);
      expect(run.status).toBe(0);
      const read = loaded(await loadReview(made, "strict"));
      expect(read.artifact).toEqual(EDGES_ARTIFACT);
      expect(read.kind !== "json" && read.digest).toBe("matches");
    },
  );

  const infoZip = "/usr/bin/zip";
  it.skipIf(!existsSync(infoZip))(
    "reads what Info-ZIP's `zip -r` writes to a file (needs /usr/bin/zip, which macOS ships)",
    async () => {
      const paths = await threeForms("{}", filesOfArtifact(EDGES_ARTIFACT));
      const made = join(dirname(paths.folder), "zipped.reviewer.zip");
      const run = spawnSync(infoZip, ["-q", "-r", made, "a.reviewer"], {
        cwd: dirname(paths.folder),
      });
      expect(run.status).toBe(0);
      const read = loaded(await loadReview(made, "strict"));
      expect(read.artifact).toEqual(EDGES_ARTIFACT);
      expect(read.kind !== "json" && read.digest).toBe("matches");
    },
  );

  it.skipIf(!existsSync(infoZip))(
    "reads what Info-ZIP's `zip -r -` streams to a pipe, sizes after the data (needs /usr/bin/zip, which macOS ships)",
    async () => {
      const paths = await threeForms("{}", filesOfArtifact(EDGES_ARTIFACT));
      const run = spawnSync(infoZip, ["-q", "-r", "-", "a.reviewer"], {
        cwd: dirname(paths.folder),
        maxBuffer: REVIEW_MAX_BYTES,
      });
      expect(run.status).toBe(0);
      // The shape this test exists for: on a pipe, Info-ZIP sets the descriptor flag and writes
      // the size into the local header but zeros for the CRC and the compressed size.
      expect(localSums(run.stdout, "a.reviewer/review.json")).toMatchObject({
        descriptor: true,
        crc: 0,
        compressedSize: 0,
      });
      expect(localSums(run.stdout, "a.reviewer/review.json")?.size).toBeGreaterThan(0);
      const made = join(dirname(paths.folder), "streamed.reviewer.zip");
      writeFileSync(made, run.stdout);
      const read = loaded(await loadReview(made, "strict"));
      expect(read.artifact).toEqual(EDGES_ARTIFACT);
      expect(read.kind !== "json" && read.digest).toBe("matches");
    },
  );
});

/** The descriptor flag and the three values in the local header of the entry named `name`, found
 * by scanning for its signature; null when no header names it. */
function localSums(
  zip: Buffer,
  name: string,
): { descriptor: boolean; crc: number; compressedSize: number; size: number } | null {
  const signature = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
  for (let at = zip.indexOf(signature); at !== -1; at = zip.indexOf(signature, at + 1)) {
    const nameLength = zip.readUInt16LE(at + 26);
    if (zip.toString("utf8", at + 30, at + 30 + nameLength) === name) {
      return {
        descriptor: (zip.readUInt16LE(at + 6) & 0x8) !== 0,
        crc: zip.readUInt32LE(at + 14),
        compressedSize: zip.readUInt32LE(at + 18),
        size: zip.readUInt32LE(at + 22),
      };
    }
  }
  return null;
}

describe("the review's own path", () => {
  it("follows a link to a folder and answers the folder's real path", async () => {
    const paths = await threeForms("{}", filesOfArtifact(EDGES_ARTIFACT));
    const link = join(scratch(), "link.reviewer");
    symlinkSync(paths.folder, link);
    const read = loaded(await loadReview(`${link}/`, "strict"));
    expect(read.realPath).toBe(paths.folder);
    expect(read.artifact).toEqual(EDGES_ARTIFACT);
  });

  it("dates a folder by the newest thing in it, not by its own entry", async () => {
    const paths = await threeForms("{}", filesOfArtifact(EDGES_ARTIFACT));
    const before = loaded(await loadReview(paths.folder, "tolerant")).modifiedMs;
    const deep = readdirSync(join(paths.folder, "findings"))[0] ?? "";
    const later = new Date(Date.now() + 60_000);
    spawnSync("touch", ["-t", stamp(later), join(paths.folder, "findings", deep)]);
    const after = loaded(await loadReview(paths.folder, "tolerant")).modifiedMs;
    expect(after).toBeGreaterThan(before);
  });

  it("refuses a name that is no kind, a path that is not there, and a kind the disk disagrees with", async () => {
    const root = scratch();
    expect(await readReviewSource(join(root, "x.json"))).toEqual({
      ok: false,
      code: "wrongExtension",
    });
    expect(await readReviewSource(join(root, "gone.reviewer"))).toEqual({
      ok: false,
      code: "notFound",
    });
    writeFileSync(join(root, "file.reviewer"), "");
    mkdirSync(join(root, "dir.reviewer.zip"));
    expect(await readReviewSource(join(root, "file.reviewer"))).toEqual({
      ok: false,
      code: "wrongType",
    });
    expect(await readReviewSource(join(root, "dir.reviewer.zip"))).toEqual({
      ok: false,
      code: "wrongType",
    });
  });
});

/** `touch -t`'s `[[CC]YY]MMDDhhmm[.SS]` for a local time. */
function stamp(date: Date): string {
  const two = (value: number): string => String(value).padStart(2, "0");
  return `${date.getFullYear()}${two(date.getMonth() + 1)}${two(date.getDate())}${two(date.getHours())}${two(date.getMinutes())}.${two(date.getSeconds())}`;
}

describe("the writers", () => {
  it("refuse a destination that exists, for a folder and for a zip", async () => {
    const files = sealed(filesOfArtifact(EDGES_ARTIFACT));
    const root = scratch();
    expect(await writeReviewFolder(join(root, "a.reviewer"), files)).toMatchObject({ ok: true });
    expect(await writeReviewFolder(join(root, "a.reviewer"), files)).toEqual({
      ok: false,
      code: "exists",
    });
    expect(await writeReviewZip(join(root, "a.reviewer.zip"), files)).toMatchObject({ ok: true });
    expect(await writeReviewZip(join(root, "a.reviewer.zip"), files)).toEqual({
      ok: false,
      code: "exists",
    });
  });

  it("leave nothing at the destination or beside it when a write fails", async () => {
    const root = scratch();
    // The second file's name is longer than a file system allows, so the folder fails halfway,
    // with `review.json` and `findings/` already written.
    const halfway = new Map([
      ["review.json", new Uint8Array([1])],
      [`findings/${"a".repeat(300)}.md`, new Uint8Array([2])],
    ]);
    const folder = await writeReviewFolder(join(root, "a.reviewer"), halfway);
    expect(folder).toEqual({ ok: false, code: "writeFailed", errno: "ENAMETOOLONG" });
    const zip = await writeReviewZip(join(root, "missing", "a.reviewer.zip"), halfway);
    expect(zip).toEqual({ ok: false, code: "writeFailed", errno: "ENOENT" });
    expect(readdirSync(root)).toEqual([]);
  });

  it("refuse a destination of another kind and a file name that is not plain", async () => {
    const root = scratch();
    const files = sealed(filesOfArtifact(EDGES_ARTIFACT));
    expect(await writeReviewFolder(join(root, "a.reviewer.zip"), files)).toEqual({
      ok: false,
      code: "wrongExtension",
    });
    expect(await writeReviewZip(join(root, "a.reviewer"), files)).toEqual({
      ok: false,
      code: "wrongExtension",
    });
    expect(
      await writeReviewFolder(join(root, "b.reviewer"), new Map([["../escape", new Uint8Array()]])),
    ).toEqual({ ok: false, code: "badEntryName", name: "../escape", reason: "parent" });
    expect(readdirSync(root)).toEqual([]);
  });

  /** `count` empty files in `findings/`: one entry more than `count` as a folder, two as a zip,
   * which also holds its top folder. */
  function crowd(count: number): ReviewFiles {
    return new Map(
      Array.from({ length: count }, (_, index) => [`findings/${index}.md`, new Uint8Array()]),
    );
  }

  it(
    "refuse as many entries as the reader would",
    async () => {
      const root = scratch();
      expect(zipReview(crowd(MAX_REVIEW_ENTRIES - 2), "a.reviewer")).toMatchObject({ ok: true });
      expect(zipReview(crowd(MAX_REVIEW_ENTRIES - 1), "a.reviewer")).toEqual({
        ok: false,
        code: "tooManyEntries",
      });
      expect(await writeReviewFolder(join(root, "a.reviewer"), crowd(MAX_REVIEW_ENTRIES))).toEqual({
        ok: false,
        code: "tooManyEntries",
      });
      expect(readdirSync(root)).toEqual([]);
    },
    CROWD_MS,
  );

  it("refuse a folder deeper than the reader walks", async () => {
    const deep = new Map([["layers/1/2/3/4/5/6/010-a.md", new Uint8Array()]]);
    expect(await writeReviewFolder(join(scratch(), "a.reviewer"), deep)).toEqual({
      ok: false,
      code: "tooDeep",
      name: "layers/1/2/3/4/5/6",
    });
    expect(zipReview(deep, "a.reviewer")).toEqual({
      ok: false,
      code: "tooDeep",
      name: "layers/1/2/3/4/5/6",
    });
  });

  it("refuse two names one file on a Mac, and a file and a folder of one name", async () => {
    const twice = new Map([
      ["findings/001-a.md", new Uint8Array()],
      ["findingſ/001-a.md", new Uint8Array()],
    ]);
    expect(zipReview(twice, "a.reviewer")).toEqual({
      ok: false,
      code: "duplicateEntry",
      name: "findingſ",
    });
    const clash = new Map([
      ["layers", new Uint8Array()],
      ["layers/010-a.md", new Uint8Array()],
    ]);
    expect(await writeReviewFolder(join(scratch(), "a.reviewer"), clash)).toEqual({
      ok: false,
      code: "duplicateEntry",
      name: "layers",
    });
  });

  it(
    "refuse files past the byte cap, and a zip of files under it that do not compress",
    async () => {
      const over = new Map([["patch.diff", new Uint8Array(REVIEW_MAX_BYTES + 1)]]);
      expect(await writeReviewFolder(join(scratch(), "a.reviewer"), over)).toEqual({
        ok: false,
        code: "tooLarge",
        measure: "onDisk",
      });
      // Random bytes do not compress, so the zip is its files plus every header: past the cap.
      const noise = new Uint8Array(REVIEW_MAX_BYTES - 64);
      for (let start = 0; start < noise.length; start += RANDOM_FILL_LIMIT) {
        getRandomValues(noise.subarray(start, start + RANDOM_FILL_LIMIT));
      }
      expect(zipReview(new Map([["patch.diff", noise]]), "a.reviewer")).toEqual({
        ok: false,
        code: "tooLarge",
        measure: "onDisk",
      });
    },
    INCOMPRESSIBLE_ZIP_MS,
  );
});

/** `getRandomValues` fills at most this many bytes per call. */
const RANDOM_FILL_LIMIT = 65_536;

/** Deflating 32 MiB that will not compress: 1–2 s alone, 8 s inside a full run and 5 s beside a
 * second one, so the default 5 s is too close. */
const INCOMPRESSIBLE_ZIP_MS = 60_000;

/** Zipping ten thousand entries twice to see them refused: 1.4 s inside a full run. */
const CROWD_MS = 30_000;
