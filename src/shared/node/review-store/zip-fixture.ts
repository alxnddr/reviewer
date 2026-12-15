import { crc32 } from "./zip-format";

const UNIX_HOST = 3 << 8;
const encoder = new TextEncoder();

export function unixMode(mode: number): number {
  return mode * 2 ** 16;
}

export type RawEntry = {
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
  local?: LocalLie;
  descriptor?: "signed" | "bare";
  descriptorSize?: number;
  at?: number;
  noLocal?: boolean;
  padAfter?: number;
};

type LocalLie = { flags?: number; crc?: number; compressedSize?: number; size?: number };

type RawEnd = { disk?: number; total?: number; prefix?: number; beforeEnd?: number };

type EntryBytes = {
  name: Uint8Array;
  localName: Uint8Array;
  data: Uint8Array;
  crc: number;
  size: number;
  method: number;
  flags: number;
};

export const REVIEW_JSON_ENTRY: RawEntry = { name: "review.json", content: encoder.encode("{}") };

function entryBytes(entry: RawEntry): EntryBytes {
  const content = entry.content ?? new Uint8Array();
  const name = typeof entry.name === "string" ? encoder.encode(entry.name) : entry.name;
  return {
    name,
    localName: entry.localName === undefined ? name : encoder.encode(entry.localName),
    data: entry.data ?? content,
    crc: entry.crc ?? crc32(content),
    size: entry.size ?? content.length,
    method: entry.method ?? 0,
    flags: (entry.flags ?? 0) | (entry.descriptor === undefined ? 0 : 0x8),
  };
}

function localPart(entry: RawEntry, bytes: EntryBytes): Uint8Array {
  const { crc, data, size } = bytes;
  const lie = entry.local ?? {};
  const sums = entry.descriptor === undefined ? [crc, data.length, size] : [0, 0, 0];
  const local = new DataView(new ArrayBuffer(30));
  local.setUint32(0, 0x04_03_4b_50, true);
  local.setUint16(4, 20, true);
  local.setUint16(6, lie.flags ?? bytes.flags, true);
  local.setUint16(8, bytes.method, true);
  local.setUint16(12, 0x21, true);
  local.setUint32(14, lie.crc ?? sums[0] ?? 0, true);
  local.setUint32(18, lie.compressedSize ?? sums[1] ?? 0, true);
  local.setUint32(22, lie.size ?? sums[2] ?? 0, true);
  local.setUint16(26, bytes.localName.length, true);
  const descriptor = descriptorOf(entry.descriptor, [
    crc,
    data.length,
    entry.descriptorSize ?? size,
  ]);
  const pad = new Uint8Array(entry.padAfter ?? 0);
  return joined([new Uint8Array(local.buffer), bytes.localName, data, descriptor, pad]);
}

function centralRecord(entry: RawEntry, bytes: EntryBytes, here: number): Uint8Array {
  const record = new DataView(new ArrayBuffer(46));
  record.setUint32(0, 0x02_01_4b_50, true);
  record.setUint16(4, entry.madeBy ?? UNIX_HOST | 20, true);
  record.setUint16(6, 20, true);
  record.setUint16(8, bytes.flags, true);
  record.setUint16(10, bytes.method, true);
  record.setUint16(14, 0x21, true);
  record.setUint32(16, bytes.crc, true);
  record.setUint32(20, bytes.data.length, true);
  record.setUint32(24, bytes.size, true);
  record.setUint16(28, bytes.name.length, true);
  record.setUint32(38, entry.external ?? unixMode(0o100_644), true);
  record.setUint32(42, entry.at ?? here, true);
  return joined([new Uint8Array(record.buffer), bytes.name]);
}

function endRecord(end: RawEnd, count: number, directory: number, offset: number): Uint8Array {
  const tail = new DataView(new ArrayBuffer(22));
  tail.setUint32(0, 0x06_05_4b_50, true);
  tail.setUint16(4, end.disk ?? 0, true);
  tail.setUint16(8, end.total ?? count, true);
  tail.setUint16(10, end.total ?? count, true);
  tail.setUint32(12, directory, true);
  tail.setUint32(16, offset, true);
  return new Uint8Array(tail.buffer);
}

export function rawZip(entries: readonly RawEntry[], end: RawEnd = {}): Uint8Array {
  const parts: Uint8Array[] = [new Uint8Array(end.prefix ?? 0)];
  const central: Uint8Array[] = [];
  let offset = end.prefix ?? 0;
  for (const entry of entries) {
    const bytes = entryBytes(entry);
    central.push(centralRecord(entry, bytes, offset));
    if (entry.noLocal !== true) {
      const local = localPart(entry, bytes);
      parts.push(local);
      offset += local.length;
    }
  }
  const directory = joined(central);
  const tail = endRecord(end, entries.length, directory.length, offset);
  return joined([...parts, directory, new Uint8Array(end.beforeEnd ?? 0), tail]);
}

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

export function overlappingBomb(count: number, kernelBytes: number): Uint8Array {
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
