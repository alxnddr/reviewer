import { deflateSync } from "fflate/browser";
import { describe, expect, it } from "vitest";
import { foldedTwin, MAX_REVIEW_ENTRIES, REVIEW_MAX_BYTES } from "./limits";
import { overlappingBomb, rawZip, REVIEW_JSON_ENTRY, unixMode, type RawEntry } from "./zip-fixture";
import { crc32 } from "./zip-format";
import { readZip } from "./zip-read";

const encoder = new TextEncoder();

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

  it.each([0, 3])("refuses a symlink whatever host made it (host %i)", (host) => {
    expect(readZip(rawZip([REVIEW_JSON_ENTRY, { ...link, madeBy: (host << 8) | 20 }]))).toEqual({
      ok: false,
      code: "symlinkInside",
      name: "patch.diff",
    });
  });

  it.each([
    ["a FIFO", 0o010_644],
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

describe("two names one file on a Mac", () => {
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

const BOMB_MS = 30_000;
