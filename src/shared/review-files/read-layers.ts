import { readRangeItem } from "../markdown";
import { ReviewLayerRange, type ReviewLayerInput } from "../review";
import { blockItems, type FrontMatterEntry, type FrontMatterItem } from "./front-matter";
import { LayerKeys } from "./keys";
import { byNumberedName, LAYERS_DIR } from "./names";
import { locate, locateKey, readMarkdown, type Reading } from "./reading";

type WholeFileRange = { file: string; note?: string };
export type FolderLayerRange = ReviewLayerRange | WholeFileRange;

export type FolderLayer = Omit<ReviewLayerInput, "ranges" | "children"> & {
  ranges: FolderLayerRange[];
  children: FolderLayer[];
};

const RANGES_KEY = "ranges";

export type LayerEntry = {
  path: string;
  folders: readonly string[];
  stem: string | null;
  bytes: Uint8Array;
};

type LayerSiblings = { folder: string; field: string };

type Sibling =
  | { kind: "file"; name: string; entry: LayerEntry }
  | { kind: "folder"; name: string; folder: string };

type Outline = {
  files: Map<string, LayerEntry[]>;
  indexes: Map<string, LayerEntry>;
  subfolders: Map<string, Set<string>>;
};

function outlineOf(entries: readonly LayerEntry[]): Outline {
  const outline: Outline = { files: new Map(), indexes: new Map(), subfolders: new Map() };
  for (const entry of entries) {
    const folder = entry.folders.join("/");
    if (entry.stem === null) {
      outline.indexes.set(folder, entry);
    } else {
      const files = outline.files.get(folder);
      if (files === undefined) {
        outline.files.set(folder, [entry]);
      } else {
        files.push(entry);
      }
    }
    entry.folders.forEach((name, depth) => {
      const parent = entry.folders.slice(0, depth).join("/");
      const names = outline.subfolders.get(parent) ?? new Set<string>();
      names.add(name);
      outline.subfolders.set(parent, names);
    });
  }
  return outline;
}

export function readLayers(
  entries: readonly LayerEntry[],
  draft: boolean,
  reading: Reading,
): FolderLayer[] {
  const outline = outlineOf(entries);
  const readSiblings = ({ folder, field }: LayerSiblings): FolderLayer[] => {
    const files = (outline.files.get(folder) ?? []).map(
      (entry): Sibling => ({ kind: "file", name: `${entry.stem ?? ""}.md`, entry }),
    );
    const folders = [...(outline.subfolders.get(folder) ?? [])].map(
      (name): Sibling => ({
        kind: "folder",
        name,
        folder: folder === "" ? name : `${folder}/${name}`,
      }),
    );
    const siblings = [...files, ...folders].toSorted((a, b) => byNumberedName(a.name, b.name));
    return siblings.flatMap((sibling, position) => {
      const at = `${field}[${position}]`;
      if (sibling.kind === "file") {
        const layer = readLayer(sibling.entry, at, draft, reading);
        return layer === null ? [] : [{ ...layer, children: [] }];
      }
      const index = outline.indexes.get(sibling.folder);
      if (index === undefined) {
        reading.problems.push({
          file: `${LAYERS_DIR}/${sibling.folder}/`,
          line: 1,
          column: 1,
          kind: "missingIndex",
        });
        return [];
      }
      const layer = readLayer(index, at, draft, reading);
      const children = readSiblings({ folder: sibling.folder, field: `${at}.children` });
      return layer === null ? [] : [{ ...layer, children }];
    });
  };
  return readSiblings({ folder: "", field: "layers" });
}

type LayerFields = Omit<FolderLayer, "children">;

function readLayer(
  entry: LayerEntry,
  field: string,
  draft: boolean,
  reading: Reading,
): LayerFields | null {
  const { path } = entry;
  const read = readMarkdown(path, entry.bytes, LayerKeys, reading);
  if (read === null) {
    return null;
  }
  const ranges = rangeItems({ path, field, draft }, read.entries.get(RANGES_KEY), reading);
  locate(reading, field, path, 1);
  locateKey(reading, `${field}.label`, path, read.entries.get("label"));
  locateKey(reading, `${field}.summary`, path, read.entries.get("summary"));
  locateKey(reading, `${field}.skim`, path, read.entries.get("skim"));
  locateKey(reading, `${field}.ranges`, path, read.entries.get(RANGES_KEY));
  if (read.text !== "") {
    locate(reading, `${field}.description`, path, read.textLine);
  }
  const { label, summary, skim } = read.fields;
  return {
    label,
    ...(summary === undefined ? {} : { summary }),
    ...(read.text === "" ? {} : { description: read.text }),
    ranges,
    ...(skim === undefined ? {} : { skim: true }),
  };
}

type RangeSite = { path: string; field: string; draft: boolean };

function rangeItems(
  site: RangeSite,
  entry: FrontMatterEntry | undefined,
  reading: Reading,
): FolderLayerRange[] {
  if (entry === undefined) {
    return [];
  }
  const items: readonly FrontMatterItem[] =
    entry.value.kind === "text" ? blockItems(entry.value) : entry.value.items;
  const ranges: FolderLayerRange[] = [];
  for (const item of items) {
    const range = rangeOf(site, item, reading);
    if (range !== null) {
      locate(reading, `${site.field}.ranges[${ranges.length}]`, site.path, item.at.line);
      ranges.push(range);
    }
  }
  return ranges;
}

function rangeOf(
  { path, draft }: RangeSite,
  item: FrontMatterItem,
  reading: Reading,
): FolderLayerRange | null {
  const read = readRangeItem(item.value);
  if (read === null) {
    reading.problems.push({
      file: path,
      ...item.at,
      kind: "badPlace",
      value: item.value,
      lines: "optional",
    });
    return null;
  }
  if (read.note !== null) {
    const note = ReviewLayerRange.shape.note.safeParse(read.note);
    if (!note.success) {
      const message = note.error.issues[0]?.message ?? "not a note";
      reading.problems.push({
        file: path,
        ...item.at,
        kind: "fieldInvalid",
        key: RANGES_KEY,
        message,
      });
      return null;
    }
  }
  const note = read.note === null ? {} : { note: read.note };
  if (read.span !== null) {
    return { file: read.file, ...read.span, ...note };
  }
  if (draft) {
    return { file: read.file, ...note };
  }
  if (reading.mode === "strict") {
    reading.problems.push({ file: path, ...item.at, kind: "wholeFileSealed", value: item.value });
  } else {
    reading.wholeFileRanges += 1;
  }
  return null;
}
