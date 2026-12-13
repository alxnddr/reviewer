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
import { basename, join } from "node:path";
import { deflateSync } from "fflate/browser";
import { afterAll, describe, expect, it } from "vitest";
import { EDGES_ARTIFACT } from "../../review-files/fixtures";
import { filesOfArtifact } from "../../review-files/write";
import { errnoCode } from "../../errors";
import { foldedTwin, MAX_REVIEW_ENTRIES, REVIEW_MAX_BYTES, sameFileKey } from "./limits";
import { readReviewSource } from "./read";
import { sealedFiles, writeReviewFolder } from "./write";
import { crc32, readZip } from "./zip";

// Every refusal a hostile folder or zip meets, each by its code, before the core sees a byte. The
// zips are written byte by byte (`rawZip`), because what is being refused is exactly what a zip
// library will not write: a name with `..`, two entries of one name, a declared size that lies, an
// encrypted flag with no encryption behind it.

// One directory for the file's scratch and one `rm` at the end, as `review-store.test.ts` does
// and says why.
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
  /** Local header fields that differ from the directory record's. */
  local?: LocalLie;
  /** A data descriptor after the data (flag bit 3 is set for it): with or without its signature,
   * holding `descriptorSize` as the size when given. The local header then holds zeros. */
  descriptor?: "signed" | "bare";
  descriptorSize?: number;
  /** Where the directory record says the local header is, when it lies about that. */
  at?: number;
  /** Write the directory record only, for a record pointing into another entry's region. */
  noLocal?: boolean;
  /** Bytes no record accounts for, written after this entry's region. */
  padAfter?: number;
};

type LocalLie = { flags?: number; crc?: number; compressedSize?: number; size?: number };

/** `prefix`: bytes before the first local header, every offset moved past them as a
 * self-extractor's are. `beforeEnd`: bytes between the central directory and the end record. */
type RawEnd = { disk?: number; total?: number; prefix?: number; beforeEnd?: number };

function bytesOf(name: string | Uint8Array): Uint8Array {
  return typeof name === "string" ? encoder.encode(name) : name;
}

/** A zip of `entries`: local headers and data, the central directory, the end record. */
function rawZip(entries: readonly RawEntry[], end: RawEnd = {}): Uint8Array {
  const parts: Uint8Array[] = [new Uint8Array(end.prefix ?? 0)];
  const central: Uint8Array[] = [];
  let offset = end.prefix ?? 0;
  for (const entry of entries) {
    const content = entry.content ?? new Uint8Array();
    const data = entry.data ?? content;
    const name = bytesOf(entry.name);
    const localName = entry.localName === undefined ? name : encoder.encode(entry.localName);
    const crc = entry.crc ?? crc32(content);
    const size = entry.size ?? content.length;
    const method = entry.method ?? 0;
    const flags = (entry.flags ?? 0) | (entry.descriptor === undefined ? 0 : 0x8);
    const lie = entry.local ?? {};
    const sums = entry.descriptor === undefined ? [crc, data.length, size] : [0, 0, 0];
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04_03_4b_50, true);
    local.setUint16(4, 20, true);
    local.setUint16(6, lie.flags ?? flags, true);
    local.setUint16(8, method, true);
    local.setUint16(12, 0x21, true);
    local.setUint32(14, lie.crc ?? sums[0] ?? 0, true);
    local.setUint32(18, lie.compressedSize ?? sums[1] ?? 0, true);
    local.setUint32(22, lie.size ?? sums[2] ?? 0, true);
    local.setUint16(26, localName.length, true);
    const descriptor = descriptorOf(entry.descriptor, [
      crc,
      data.length,
      entry.descriptorSize ?? size,
    ]);
    const here = offset;
    if (entry.noLocal !== true) {
      const pad = new Uint8Array(entry.padAfter ?? 0);
      parts.push(new Uint8Array(local.buffer), localName, data, descriptor, pad);
      offset += 30 + localName.length + data.length + descriptor.length + pad.length;
    }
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
    record.setUint32(42, entry.at ?? here, true);
    central.push(new Uint8Array(record.buffer), name);
  }
  const directorySize = central.reduce((sum, part) => sum + part.length, 0);
  const tail = new DataView(new ArrayBuffer(22));
  tail.setUint32(0, 0x06_05_4b_50, true);
  tail.setUint16(4, end.disk ?? 0, true);
  tail.setUint16(8, end.total ?? entries.length, true);
  tail.setUint16(10, end.total ?? entries.length, true);
  tail.setUint32(12, directorySize, true);
  tail.setUint32(16, offset, true);
  const all = [
    ...parts,
    ...central,
    new Uint8Array(end.beforeEnd ?? 0),
    new Uint8Array(tail.buffer),
  ];
  const out = new Uint8Array(all.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of all) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

/** A data descriptor holding `sums` (CRC, compressed size, size), empty when there is none. */
function descriptorOf(form: RawEntry["descriptor"], sums: readonly number[]): Uint8Array {
  if (form === undefined) {
    return new Uint8Array();
  }
  const signature = form === "signed" ? [0x08_07_4b_50] : [];
  const fields = [...signature, ...sums];
  const view = new DataView(new ArrayBuffer(fields.length * 4));
  fields.forEach((value, index) => view.setUint32(index * 4, value, true));
  return new Uint8Array(view.buffer);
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

  it(
    "stops inflating a bomb at its own declared size, and refuses it as corrupt",
    () => {
      const zeros = new Uint8Array(REVIEW_MAX_BYTES + 1024 * 1024);
      const bomb = deflateSync(zeros, { level: 9 });
      expect(bomb.length).toBeLessThan(200_000);
      const read = readZip(
        rawZip([REVIEW_JSON_ENTRY, { name: "review.md", data: bomb, method: 8, size: 100 }]),
      );
      expect(read).toEqual({ ok: false, code: "corruptEntry", name: "review.md", reason: "size" });
    },
    BOMB_MS,
  );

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

/** A little-endian field of `bytes` bytes. */
function field(value: number, bytes: 2 | 4): Uint8Array {
  const view = new DataView(new ArrayBuffer(bytes));
  if (bytes === 2) {
    view.setUint16(0, value, true);
  } else {
    view.setUint32(0, value, true);
  }
  return new Uint8Array(view.buffer);
}

function joined(parts: readonly Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

/** David Fifield's overlapping zip bomb, cut down: `count` entries with their own names and local
 * headers, where each entry's deflate data quotes the next entry's local header in a stored block
 * and then runs on into the next entry's data, so every entry ends in one shared kernel of
 * `kernelBytes`. The kernel is empty stored blocks, so every declared size is honest and small and
 * no size cap fires; read naively, the kernel is inflated once per entry. */
function overlappingBomb(count: number, kernelBytes: number): Uint8Array {
  const emptyBlock = [0x00, 0x00, 0x00, 0xff, 0xff];
  const finalBlock = [0x01, 0x00, 0x00, 0xff, 0xff];
  const blocks = Math.floor(kernelBytes / emptyBlock.length);
  const kernel = new Uint8Array([
    ...Array.from({ length: blocks }, () => emptyBlock).flat(),
    ...finalBlock,
  ]);
  const names = Array.from({ length: count }, (_, index) => encoder.encode(`f${index}.md`));
  const headers: Uint8Array[] = [];
  const records: Uint8Array[] = [];
  // Built from the last entry back: entry i inflates to every header after it.
  let compressed = kernel.length;
  let content: Uint8Array<ArrayBuffer> = new Uint8Array();
  for (let index = count - 1; index >= 0; index -= 1) {
    const name = names[index] ?? new Uint8Array();
    const sums = [field(crc32(content), 4), field(compressed, 4), field(content.length, 4)];
    const header = joined([
      field(0x04_03_4b_50, 4),
      field(20, 2),
      field(0, 2),
      field(8, 2),
      field(0, 2),
      field(0x21, 2),
      ...sums,
      field(name.length, 2),
      field(0, 2),
      name,
    ]);
    headers.unshift(header);
    records.unshift(
      joined([
        field(0x02_01_4b_50, 4),
        field(UNIX_HOST | 20, 2),
        field(20, 2),
        field(0, 2),
        field(8, 2),
        field(0, 2),
        field(0x21, 2),
        ...sums,
        field(name.length, 2),
        new Uint8Array(8),
        field(unixMode(0o100_644), 4),
        new Uint8Array(4),
        name,
      ]),
    );
    compressed += 5 + header.length;
    content = joined([header, content]);
  }
  // Each record's local offset (its last four bytes before the name) is written once the headers
  // are laid out: header, then the stored block quoting the next header, then that header.
  const local: Uint8Array[] = [];
  let offset = 0;
  headers.forEach((header, index) => {
    const record = records[index] ?? new Uint8Array();
    new DataView(record.buffer).setUint32(42, offset, true);
    local.push(header);
    offset += header.length;
    const next = headers[index + 1];
    if (next !== undefined) {
      local.push(
        joined([new Uint8Array([0]), field(next.length, 2), field(~next.length & 0xff_ff, 2)]),
      );
      offset += 5;
    }
  });
  local.push(kernel);
  offset += kernel.length;
  const directory = joined(records);
  return joined([
    ...local,
    directory,
    field(0x06_05_4b_50, 4),
    new Uint8Array(4),
    field(count, 2),
    field(count, 2),
    field(directory.length, 4),
    field(offset, 4),
    field(0, 2),
  ]);
}

describe("a zip holding bytes no record accounts for", () => {
  const stray = { ok: false, code: "notAZip", reason: "strayBytes" };
  const honest = rawZip([REVIEW_JSON_ENTRY, { name: "review.md", content: encoder.encode("x") }]);

  it("refuses two zips concatenated, which unzip reads from the front and this reader from the back", () => {
    const evil = rawZip([REVIEW_JSON_ENTRY, { name: "review.md", content: encoder.encode("y") }]);
    const both = new Uint8Array(honest.length + evil.length);
    both.set(evil);
    both.set(honest, evil.length);
    expect(readZip(both)).toEqual(stray);
  });

  it("refuses bytes before the first local header, even with every offset moved past them", () => {
    expect(readZip(rawZip([REVIEW_JSON_ENTRY], { prefix: 16 }))).toEqual(stray);
  });

  it("refuses bytes between two entries", () => {
    expect(readZip(rawZip([{ ...REVIEW_JSON_ENTRY, padAfter: 8 }, { name: "review.md" }]))).toEqual(
      stray,
    );
  });

  it("refuses bytes after the last entry, before the central directory", () => {
    expect(readZip(rawZip([{ ...REVIEW_JSON_ENTRY, padAfter: 8 }]))).toEqual(stray);
  });

  it("refuses bytes between the central directory and the end record", () => {
    expect(readZip(rawZip([REVIEW_JSON_ENTRY], { beforeEnd: 8 }))).toEqual(stray);
  });
});

describe("a zip whose entries overlap", () => {
  it("refuses an overlapping zip bomb, whose entries run on through one shared kernel", () => {
    expect(readZip(overlappingBomb(40, 1024 * 1024))).toEqual({
      ok: false,
      code: "corruptEntry",
      name: "f1.md",
      reason: "overlap",
    });
  });

  it("refuses an entry whose record points at a local header quoted inside another's data", () => {
    const inner: RawEntry = { name: "patch.diff", content: encoder.encode("quoted") };
    const quoted = rawZip([inner]).subarray(0, 30 + "patch.diff".length + "quoted".length);
    const outerStart = 30 + "review.json".length + 2;
    const read = readZip(
      rawZip([
        REVIEW_JSON_ENTRY,
        { name: "review.md", content: quoted },
        { ...inner, noLocal: true, at: outerStart + 30 + "review.md".length },
      ]),
    );
    expect(read).toEqual({
      ok: false,
      code: "corruptEntry",
      name: "patch.diff",
      reason: "overlap",
    });
  });

  it("refuses two records that share one local header", () => {
    const read = readZip(
      rawZip([REVIEW_JSON_ENTRY, { ...REVIEW_JSON_ENTRY, noLocal: true, at: 0 }]),
    );
    expect(read).toEqual({
      ok: false,
      code: "corruptEntry",
      name: "review.json",
      reason: "overlap",
    });
  });
});

describe("a local header that disagrees with its directory record", () => {
  const content = encoder.encode("hello world");
  const entry: RawEntry = { name: "patch.diff", content };

  it.each([
    ["CRC", { crc: 1 }],
    ["compressed size", { compressedSize: 5 }],
    ["size", { size: 5 }],
    ["flags", { flags: 0x8_00 }],
  ])("refuses a local %s that is not the record's", (_, lie) => {
    expect(readZip(rawZip([REVIEW_JSON_ENTRY, { ...entry, local: lie }]))).toEqual({
      ok: false,
      code: "corruptEntry",
      name: "patch.diff",
      reason: "headerMismatch",
    });
  });

  it.each(["signed", "bare"] as const)(
    "reads an entry whose sums follow its data in a %s data descriptor",
    (descriptor) => {
      const read = readZip(rawZip([REVIEW_JSON_ENTRY, { ...entry, descriptor }]));
      expect(read.ok && read.files.get("patch.diff")).toEqual(content);
    },
  );

  it("reads a data-descriptor entry whose local header holds the sums too", () => {
    const sums = { crc: crc32(content), compressedSize: content.length, size: content.length };
    const read = readZip(
      rawZip([REVIEW_JSON_ENTRY, { ...entry, descriptor: "signed", local: sums }]),
    );
    expect(read.ok && read.files.get("patch.diff")).toEqual(content);
  });

  it("reads a data-descriptor entry whose local header holds the size and zeros, as Info-ZIP streams one", () => {
    const deflated: RawEntry = { ...entry, method: 8, data: deflateSync(content) };
    const read = readZip(
      rawZip([
        REVIEW_JSON_ENTRY,
        { ...deflated, descriptor: "signed", local: { size: content.length } },
      ]),
    );
    expect(read.ok && read.files.get("patch.diff")).toEqual(content);
  });

  it.each([
    ["CRC", { crc: 1 }],
    ["compressed size", { compressedSize: 5 }],
    ["size", { size: 5 }],
  ])(
    "refuses a data-descriptor entry whose local %s is neither zero nor the record's",
    (_, lie) => {
      expect(
        readZip(rawZip([REVIEW_JSON_ENTRY, { ...entry, descriptor: "signed", local: lie }])),
      ).toEqual({ ok: false, code: "corruptEntry", name: "patch.diff", reason: "headerMismatch" });
    },
  );

  it("refuses a data descriptor that disagrees with the record", () => {
    expect(
      readZip(rawZip([REVIEW_JSON_ENTRY, { ...entry, descriptor: "signed", descriptorSize: 5 }])),
    ).toEqual({ ok: false, code: "corruptEntry", name: "patch.diff", reason: "headerMismatch" });
  });

  it("refuses the data-descriptor flag with no descriptor after the data", () => {
    expect(readZip(rawZip([REVIEW_JSON_ENTRY, { ...entry, flags: 0x8 }]))).toEqual({
      ok: false,
      code: "corruptEntry",
      name: "patch.diff",
      reason: "headerMismatch",
    });
  });
});

describe("an entry's mode", () => {
  const link: RawEntry = {
    name: "patch.diff",
    content: encoder.encode("/etc/hosts"),
    external: unixMode(0o120_777),
  };

  it.each([0, 3, 5, 10, 16, 19, 30])(
    "refuses a symlink whatever host made it (host %i)",
    (host) => {
      expect(readZip(rawZip([REVIEW_JSON_ENTRY, { ...link, madeBy: (host << 8) | 20 }]))).toEqual({
        ok: false,
        code: "symlinkInside",
        name: "patch.diff",
      });
    },
  );

  it.each([
    ["a FIFO", 0o010_644],
    ["a character device", 0o020_644],
    ["a block device", 0o060_644],
    ["a socket", 0o140_644],
  ])("refuses %s", (_, mode) => {
    expect(readZip(rawZip([REVIEW_JSON_ENTRY, { ...link, external: unixMode(mode) }]))).toEqual({
      ok: false,
      code: "specialFile",
      name: "patch.diff",
    });
  });

  it("reads an entry from a host that keeps no Unix mode", () => {
    const read = readZip(rawZip([{ ...REVIEW_JSON_ENTRY, madeBy: 20, external: 0x20 }]));
    expect(read.ok && [...read.files.keys()]).toEqual(["review.json"]);
  });
});

/** Code point ranges where case and compatibility mappings crowd: Latin, Greek, Cyrillic,
 * Armenian, Latin Extended Additional, Greek Extended, letterlike symbols and number forms,
 * alphabetic presentation forms, and the halfwidth and fullwidth forms. */
const FOLDING_RANGES: readonly [number, number][] = [
  [0x00_20, 0x05_ff],
  [0x1e_00, 0x1f_ff],
  [0x21_00, 0x21_8f],
  [0xfb_00, 0xfb_4f],
  [0xff_00, 0xff_ef],
];

describe("two names one file on a Mac", () => {
  it(
    "calls two names one whenever the volume the test runs on stores them as one",
    () => {
      const folder = scratch();
      const misses: string[] = [];
      for (const [first, last] of FOLDING_RANGES) {
        for (let point = first; point <= last; point += 1) {
          const name = `x${String.fromCodePoint(point)}`;
          if (name.includes("/")) {
            continue;
          }
          try {
            closeSync(openSync(join(folder, name), "wx"));
          } catch (error) {
            if (errnoCode(error) !== "EEXIST") {
              continue;
            }
            const stored = basename(realpathSync.native(join(folder, name)));
            if (sameFileKey(stored) !== sameFileKey(name)) {
              misses.push(`${name} is ${stored}`);
            }
          }
        }
      }
      expect(misses).toEqual([]);
    },
    FOLDING_MS,
  );

  it.each([
    ["a long s (U+017F)", "x.reviewer/findings/001-a.md", "x.reviewer/findingſ/001-a.md"],
    ["composed and decomposed", "x.reviewer/caf\u00E9.md", "x.reviewer/cafe\u0301.md"],
    ["the Kelvin sign", "x.reviewer/k.md", "x.reviewer/\u212A.md"],
    ["sharp s and capital sharp s", "x.reviewer/\u00DF.md", "x.reviewer/\u1E9E.md"],
    ["ss and capital sharp s", "x.reviewer/ss.md", "x.reviewer/\u1E9E.md"],
    [
      "an iota subscript before a mark below, and its capital iota after it",
      "x.reviewer/\u1FFC\u0323.md",
      "x.reviewer/\u03A9\u0323\u0399.md",
    ],
  ])("refuses %s", (_, first, second) => {
    const read = readZip(
      rawZip([
        { ...REVIEW_JSON_ENTRY, name: "x.reviewer/review.json" },
        { name: first },
        { name: second },
      ]),
    );
    expect(read).toEqual({ ok: false, code: "duplicateEntry", name: second });
  });

  it.each([
    [
      "a folder only deeper names spell, beside its lower-case twin, which ditto merges",
      ["x.reviewer/findings/010-a.md", "x.reviewer/FINDINGS/005-b.md"],
      "x.reviewer/FINDINGS",
    ],
    [
      "a file beside a folder of its name",
      ["x.reviewer/findings", "x.reviewer/findings/010-a.md"],
      "x.reviewer/findings",
    ],
    [
      "a directory entry spelt unlike the folder its files imply",
      ["x.reviewer/layers/010-a.md", "x.reviewer/Layers/"],
      "x.reviewer/Layers",
    ],
  ])("refuses %s, naming the second spelling", (_, names, shown) => {
    const read = readZip(
      rawZip([
        { ...REVIEW_JSON_ENTRY, name: "x.reviewer/review.json" },
        ...names.map((name) => ({ name })),
      ]),
    );
    expect(read).toEqual({ ok: false, code: "duplicateEntry", name: shown });
  });

  it("reads a directory entry spelt as the folder its files imply", () => {
    const read = readZip(
      rawZip([
        { name: "x.reviewer/" },
        { ...REVIEW_JSON_ENTRY, name: "x.reviewer/review.json" },
        { name: "x.reviewer/findings/" },
        { name: "x.reviewer/findings/010-a.md" },
      ]),
    );
    expect(read.ok && [...read.files.keys()]).toEqual(["findings/010-a.md", "review.json"]);
  });

  it("names the second of two names one folder holds that fold to one file", () => {
    expect(foldedTwin(["findings", "layers", "FINDINGS"])).toBe("FINDINGS");
    expect(foldedTwin(["findings", "layers", "review.md"])).toBe(null);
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

/** Whether the scratch volume stores `a` and `A` as two files: a case-sensitive volume (Linux, or
 * a case-sensitive APFS) is the only kind that can hold two folders one Mac volume would merge. */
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

/** Deflating 33 MiB of zeros to build the bomb: 1.1 s beside a second full run (p75-stability). */
const BOMB_MS = 30_000;

/** Creating a file per code point of the folding ranges: 1.0 s beside a second full run. */
const FOLDING_MS = 30_000;

/** Writing ten thousand and one files, which the cap needs: 1.4 s inside a full run and 2.7 s
 * beside a second one, against the default 5 s that it once ran past. */
const CROWD_MS = 30_000;
