import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "fflate/browser";
import { afterAll, describe, expect, it } from "vitest";
import { EDGES_ARTIFACT } from "../../review-files/fixtures";
import { filesOfArtifact } from "../../review-files/write";
import { MAX_REVIEW_ENTRIES, REVIEW_MAX_BYTES } from "./limits";
import { readReviewSource } from "./read";
import { sealedFiles, writeReviewFolder } from "./write";
import { crc32, readZip } from "./zip";

// Every refusal a hostile folder or zip meets, each by its code, before the core sees a byte. The
// zips are written byte by byte (`rawZip`), because what is being refused is exactly what a zip
// library will not write: a name with `..`, two entries of one name, a declared size that lies, an
// encrypted flag with no encryption behind it.

const roots: string[] = [];

function scratch(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "rvw-hostile-")));
  roots.push(root);
  return root;
}

afterAll(() => {
  for (const root of roots) {
    spawnSync("rm", ["-rf", root]);
  }
});

const UNIX_HOST = 3 << 8;

/** External attributes holding a Unix mode in their high half, unsigned as the zip stores them. */
function unixMode(mode: number): number {
  return mode * 2 ** 16;
}
const encoder = new TextEncoder();

/** One entry of a zip written by hand. `data` is what is stored; every other field defaults to
 * what an honest zip of `content` holds, and a test overrides the one it lies about. */
type RawEntry = {
  name: string | Uint8Array;
  content?: Uint8Array;
  data?: Uint8Array;
  method?: number;
  flags?: number;
  madeBy?: number;
  external?: number;
  crc?: number;
  size?: number;
  localName?: string;
};

type RawEnd = { disk?: number; total?: number };

function bytesOf(name: string | Uint8Array): Uint8Array {
  return typeof name === "string" ? encoder.encode(name) : name;
}

/** A zip of `entries`: local headers and data, the central directory, the end record. */
function rawZip(entries: readonly RawEntry[], end: RawEnd = {}): Uint8Array {
  const parts: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const entry of entries) {
    const content = entry.content ?? new Uint8Array();
    const data = entry.data ?? content;
    const name = bytesOf(entry.name);
    const localName = entry.localName === undefined ? name : encoder.encode(entry.localName);
    const crc = entry.crc ?? crc32(content);
    const size = entry.size ?? content.length;
    const method = entry.method ?? 0;
    const flags = entry.flags ?? 0;
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04_03_4b_50, true);
    local.setUint16(4, 20, true);
    local.setUint16(6, flags, true);
    local.setUint16(8, method, true);
    local.setUint16(12, 0x21, true);
    local.setUint32(14, crc, true);
    local.setUint32(18, data.length, true);
    local.setUint32(22, size, true);
    local.setUint16(26, localName.length, true);
    parts.push(new Uint8Array(local.buffer), localName, data);
    const record = new DataView(new ArrayBuffer(46));
    record.setUint32(0, 0x02_01_4b_50, true);
    record.setUint16(4, entry.madeBy ?? UNIX_HOST | 20, true);
    record.setUint16(6, 20, true);
    record.setUint16(8, flags, true);
    record.setUint16(10, method, true);
    record.setUint16(14, 0x21, true);
    record.setUint32(16, crc, true);
    record.setUint32(20, data.length, true);
    record.setUint32(24, size, true);
    record.setUint16(28, name.length, true);
    record.setUint32(38, entry.external ?? unixMode(0o100_644), true);
    record.setUint32(42, offset, true);
    central.push(new Uint8Array(record.buffer), name);
    offset += 30 + localName.length + data.length;
  }
  const directorySize = central.reduce((sum, part) => sum + part.length, 0);
  const tail = new DataView(new ArrayBuffer(22));
  tail.setUint32(0, 0x06_05_4b_50, true);
  tail.setUint16(4, end.disk ?? 0, true);
  tail.setUint16(8, end.total ?? entries.length, true);
  tail.setUint16(10, end.total ?? entries.length, true);
  tail.setUint32(12, directorySize, true);
  tail.setUint32(16, offset, true);
  const all = [...parts, ...central, new Uint8Array(tail.buffer)];
  const out = new Uint8Array(all.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of all) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

const REVIEW_JSON_ENTRY: RawEntry = { name: "review.json", content: encoder.encode("{}") };

function code(read: ReturnType<typeof readZip>): string | null {
  return read.ok ? null : read.code;
}

describe("a hostile zip", () => {
  it("reads an honest hand-written zip, so each refusal below is about its one lie", () => {
    const read = readZip(rawZip([REVIEW_JSON_ENTRY]));
    expect(read.ok && [...read.files.keys()]).toEqual(["review.json"]);
  });

  it("stops inflating a bomb whose declared size lies, at the cap", () => {
    const zeros = new Uint8Array(REVIEW_MAX_BYTES + 1024 * 1024);
    const bomb = deflateSync(zeros, { level: 9 });
    expect(bomb.length).toBeLessThan(200_000);
    const read = readZip(
      rawZip([REVIEW_JSON_ENTRY, { name: "review.md", data: bomb, method: 8, size: 100 }]),
    );
    expect(read).toEqual({ ok: false, code: "tooLarge", measure: "inflated" });
  });

  it("refuses declared sizes past the cap before inflating anything", () => {
    const read = readZip(
      rawZip([{ name: "review.md", data: new Uint8Array(4), size: REVIEW_MAX_BYTES + 1 }]),
    );
    expect(read).toEqual({ ok: false, code: "tooLarge", measure: "declared" });
  });

  it.each([
    ["../x", "parent"],
    ["a/../../x", "parent"],
    ["/abs", "absolute"],
    ["C:/x", "absolute"],
    ["a\\b", "backslash"],
    ["a\0b", "nul"],
    ["a//b", "malformed"],
    ["./a", "malformed"],
  ])("refuses the entry name %j (%s)", (name, reason) => {
    expect(readZip(rawZip([REVIEW_JSON_ENTRY, { name }]))).toMatchObject({
      ok: false,
      code: "badEntryName",
      reason,
    });
  });

  it("refuses a name that is not UTF-8, and shows it cleaned", () => {
    const read = readZip(rawZip([{ name: new Uint8Array([0x61, 0xff, 0x1b, 0x62]) }]));
    expect(read).toEqual({ ok: false, code: "badEntryName", name: "a\uFFFDb", reason: "notUtf8" });
  });

  it("refuses a symlink entry", () => {
    const read = readZip(
      rawZip([
        REVIEW_JSON_ENTRY,
        {
          name: "review.md",
          content: encoder.encode("/etc/passwd"),
          external: unixMode(0o120_777),
        },
      ]),
    );
    expect(read).toEqual({ ok: false, code: "symlinkInside", name: "review.md" });
  });

  it.each([
    ["one name twice", "review.md", "review.md"],
    ["names that differ only in case", "review.md", "Review.md"],
    ["a file and a folder of one name", "layers", "layers/"],
  ])("refuses %s", (_, first, second) => {
    expect(code(readZip(rawZip([REVIEW_JSON_ENTRY, { name: first }, { name: second }])))).toBe(
      "duplicateEntry",
    );
  });

  it("refuses an encrypted entry", () => {
    expect(readZip(rawZip([{ ...REVIEW_JSON_ENTRY, flags: 1 }]))).toEqual({
      ok: false,
      code: "encryptedEntry",
      name: "review.json",
    });
  });

  it("refuses a method other than stored and deflate", () => {
    expect(readZip(rawZip([{ ...REVIEW_JSON_ENTRY, method: 12 }]))).toEqual({
      ok: false,
      code: "unsupportedMethod",
      name: "review.json",
      method: 12,
    });
  });

  it("refuses more entries than the cap, before reading a record", () => {
    const entries = Array.from({ length: MAX_REVIEW_ENTRIES + 1 }, (_, index) => ({
      name: `findings/${index}.txt`,
    }));
    expect(code(readZip(rawZip(entries)))).toBe("tooManyEntries");
  });

  it("refuses entries under two top folders", () => {
    const read = readZip(
      rawZip([
        { name: "a.reviewer/review.json", content: encoder.encode("{}") },
        { name: "b.reviewer/review.json", content: encoder.encode("{}") },
      ]),
    );
    expect(read).toEqual({
      ok: false,
      code: "manyTopFolders",
      names: ["a.reviewer", "b.reviewer"],
    });
  });

  it("refuses an entry nested deeper than any layer can be", () => {
    expect(
      readZip(rawZip([{ name: "x.reviewer/layers/1/2/3/4/5/6/010-a.md" }, REVIEW_JSON_ENTRY])),
    ).toMatchObject({ ok: false, code: "tooDeep" });
  });

  it("refuses zip64 and multi-disk archives, and bytes that are no zip", () => {
    expect(readZip(rawZip([REVIEW_JSON_ENTRY], { total: 0xff_ff }))).toEqual({
      ok: false,
      code: "notAZip",
      reason: "zip64",
    });
    expect(readZip(rawZip([REVIEW_JSON_ENTRY], { disk: 1 }))).toEqual({
      ok: false,
      code: "notAZip",
      reason: "multiDisk",
    });
    expect(readZip(encoder.encode("not a zip at all"))).toEqual({
      ok: false,
      code: "notAZip",
      reason: "noEndRecord",
    });
  });

  it.each([
    ["a local header naming another file", { localName: "review.md" }, "headerMismatch"],
    ["a CRC that is not the content's", { crc: 1 }, "crc"],
    ["a stored size that is not the content's", { size: 3 }, "size"],
    ["deflate data that does not inflate", { method: 8, data: new Uint8Array([0xff]) }, "inflate"],
  ])("refuses %s", (_, lie, reason) => {
    expect(readZip(rawZip([{ ...REVIEW_JSON_ENTRY, ...lie }]))).toEqual({
      ok: false,
      code: "corruptEntry",
      name: "review.json",
      reason,
    });
  });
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

describe("a hostile folder", () => {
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

  it("refuses more entries than the cap", async () => {
    const folder = await writtenFolder();
    const crowd = join(folder, "crowd");
    mkdirSync(crowd);
    for (let index = 0; index <= MAX_REVIEW_ENTRIES; index += 1) {
      writeFileSync(join(crowd, String(index)), "");
    }
    expect(await readReviewSource(folder)).toEqual({ ok: false, code: "tooManyEntries" });
  });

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

  it("refuses a JSON artifact past the cap by its size, before reading it", async () => {
    const json = join(scratch(), "big.reviewer.json");
    writeFileSync(json, "");
    truncateSync(json, REVIEW_MAX_BYTES + 1);
    expect(await readReviewSource(json)).toEqual({
      ok: false,
      code: "tooLarge",
      measure: "onDisk",
    });
  });
});
