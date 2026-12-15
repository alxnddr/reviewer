import { buildCommand } from "@stricli/core";
import { rangeItemSpelling } from "../../src/shared/markdown";
import { rangesYaml, yamlLines } from "../../src/shared/review-files/front-matter";
import {
  classifyPath,
  LAYER_SLUG,
  LAYERS_DIR,
  namePrefix,
  numberedName,
  slotAfter,
  slugOfName,
  type ReviewFiles,
} from "../../src/shared/review-files/names";
import type { FolderLayer, FolderLayerRange } from "../../src/shared/review-files/read-layers";
import { encodeText, markdownFile } from "../../src/shared/review-files/text";
import { coverageOfPatch, layerExtentsOf } from "../../src/tools/review-coverage";
import {
  cannotRun,
  draftHere,
  JSON_FLAGS,
  noRoomAfter,
  readBack,
  stdinText,
  textOf,
  writeFailed,
  writeGate,
  type CannotRun,
  type Failed,
  type Pinned,
} from "../add-write";
import { EXIT_READY, type LocalContext } from "../context";
import { uncoveredRanges } from "../coverage-report";
import type { OpenedDraft } from "../draft";
import { pinnedPatch } from "../draft-pins";
import { writeDraftFile } from "../draft-write";
import { draftEntryById } from "../entry-id";
import { jsonLayout, writeJson, type CliError, type JsonFlags } from "../errors";
import { folderMapOf, locatedFileProblem, locatedProblems } from "../located";
import { chaptersOf, UNSORTED_PREFIX, UNSORTED_STEM } from "../scaffold";

type LayerFlags = JsonFlags & {
  readonly after?: string;
  readonly summary?: string;
  readonly skim?: boolean;
  readonly describe?: boolean;
  readonly rest?: boolean;
  readonly replace?: string;
};

type Step<T> = { ok: true; value: T } | CannotRun;

type LayerPath = { readonly path: string; readonly existing: FolderLayer | null };

type LayerText = LayerPath & { readonly text: string };

type LayerWritten = {
  readonly ok: true;
  readonly path: string;
  readonly ranges: number;
  readonly replaced: boolean;
};

export const layerCommand = buildCommand<LayerFlags, string[], LocalContext>({
  docs: {
    brief: "Write a layer: its label and ranges, after the last layer or another",
    fullDescription: [
      "Writes layers/NNN-slug.md in the draft: the label, --summary, and the ranges as a",
      "ranges: | block. Each range is spelt as a ranges: | line: path:12-30, path:7-9@deletions,",
      "or a path alone for every changed line of the file, then optionally ' | ' and a note. The",
      "layer goes after the last top-level layer (before rvw init's Unsorted scaffold, which stays",
      "last), or --after the one an id names, halfway to the next; when there is no number between",
      "them it is refused rather than renumbered. --rest takes as its ranges every changed line no",
      "other layer holds (what rvw check --coverage lists), for the remainder or a --skim layer.",
      "--replace <id> writes over the top-level layer the id names, keeping its name: the label is",
      "the one given, and the ranges, --summary, --skim and the description are kept unless given.",
      "Every range is placed against the diff the draft pins first; one that does not place is",
      "refused (exit 1) with the nearest place that would, and nothing is written. --skim writes",
      "skim: true: the app opens the layer's files folded, still counted as covered. --describe",
      "reads the description from stdin; rvw check gates its tags against the rest of the draft.",
    ].join("\n"),
    customUsage: [
      "'The registry' src/lib/product.sh:1-161 config.example.md",
      "'Callers' --after 010 --summary 'Who reads it now' 'src/a.ts:40-52 | the one caller'",
      "'Lockfile' bun.lock --skim --describe < lockfile.md",
      "'Everything else' --rest --skim",
      "'The registry, renamed' --replace 010",
    ],
  },
  parameters: {
    flags: {
      after: {
        kind: "parsed",
        parse: String,
        placeholder: "layer",
        brief: "Put it after this top-level layer (010, or its whole name)",
        optional: true,
      },
      summary: {
        kind: "parsed",
        parse: String,
        placeholder: "text",
        brief: "One line under the label",
        optional: true,
      },
      skim: {
        kind: "boolean",
        brief: "Mark it nothing to read: its files open folded, still covered",
        optional: true,
      },
      describe: {
        kind: "boolean",
        brief: "Read the layer's description (markdown) from stdin",
        optional: true,
      },
      rest: {
        kind: "boolean",
        brief: "Take as ranges every changed line no other layer holds",
        optional: true,
      },
      replace: {
        kind: "parsed",
        parse: String,
        placeholder: "layer",
        brief: "Write over this top-level layer (010, or its whole name), keeping its name",
        optional: true,
      },
      ...JSON_FLAGS,
    },
    positional: {
      kind: "array",
      minimum: 1,
      parameter: { brief: "The label, then each range", parse: String, placeholder: "label range" },
    },
  },
  async func(
    this: LocalContext,
    flags: LayerFlags,
    label: string,
    ...given: string[]
  ): Promise<void> {
    const layout = jsonLayout(flags);
    const written = await addLayer(this, flags, label, given);
    if (!written.ok) {
      writeFailed(this, layout, written);
      return;
    }
    const { path, ranges, replaced } = written;
    if (layout === null) {
      this.process.stdout.write(`${path}: ${ranges} range(s), each places\n`);
    } else {
      const id = namePrefix(path.slice(LAYERS_DIR.length + 1));
      writeJson(this, { ok: true, file: path, id, ranges, replaced }, layout);
    }
    this.process.exitCode = EXIT_READY;
  },
});

function flagConflict(flags: LayerFlags, given: readonly string[]): CliError | null {
  if (flags.rest === true && given.length > 0) {
    return {
      code: "flagConflict",
      message: "--rest takes its ranges from the diff — give the label alone",
    };
  }
  if (flags.replace !== undefined && flags.after !== undefined) {
    return {
      code: "flagConflict",
      message: "--replace keeps the layer where it is — drop --after",
    };
  }
  return null;
}

async function addLayer(
  context: LocalContext,
  flags: LayerFlags,
  label: string,
  given: readonly string[],
): Promise<LayerWritten | Failed> {
  const conflict = flagConflict(flags, given);
  if (conflict !== null) {
    return cannotRun(conflict);
  }
  const opened = await draftHere(context);
  if (!opened.ok) {
    return opened;
  }
  const { draft } = opened;
  const placedAt = layerPath(draft, flags, label);
  if (!placedAt.ok) {
    return placedAt;
  }
  const { path, existing } = placedAt.value;
  const description = layerDescription(context, flags, existing);
  if (!description.ok) {
    return description;
  }
  const patch = pinnedPatch(context.env, draft.reviewJson);
  if (!patch.ok) {
    return patch;
  }
  const ranges = await layerRanges(context.env, {
    draft,
    patch,
    given,
    flags,
    placedAt: placedAt.value,
  });
  if (!ranges.ok) {
    return ranges;
  }
  const text = markdownFile(
    yamlLines([
      ["label", label],
      ["summary", flags.summary ?? existing?.summary],
      ["skim", (flags.skim ?? existing?.skim) === true ? "true" : undefined],
    ]) + rangesYaml(ranges.value),
    description.value,
  );
  const placed = await placeLayer(context.env, draft, patch, { ...placedAt.value, text });
  if (!placed.ok) {
    return placed;
  }
  const written = writeDraftFile(draft.root, path, encodeText(text), existing !== null);
  if (!written.ok) {
    return written;
  }
  return { ok: true, path, ranges: ranges.value.length, replaced: existing !== null };
}

function layerDescription(
  context: LocalContext,
  flags: LayerFlags,
  existing: FolderLayer | null,
): Step<string | undefined> {
  if (flags.describe !== true) {
    return { ok: true, value: existing?.description };
  }
  const read = stdinText(
    context,
    "the layer's description",
    `rvw add layer … --describe < description.md`,
  );
  return read.ok ? { ok: true, value: read.text } : read;
}

type RangesAsk = {
  readonly draft: OpenedDraft;
  readonly patch: Pinned;
  readonly given: readonly string[];
  readonly flags: LayerFlags;
  readonly placedAt: LayerPath;
};

async function layerRanges(
  env: NodeJS.ProcessEnv,
  { draft, patch, given, flags, placedAt }: RangesAsk,
): Promise<Step<readonly string[]>> {
  const { path, existing } = placedAt;
  if (flags.rest === true) {
    return await restOfDiff(env, draft, patch, existing === null ? null : path);
  }
  if (given.length === 0 && existing !== null) {
    return { ok: true, value: existing.ranges.map((range) => rangeItemOf(range)) };
  }
  return { ok: true, value: given };
}

async function placeLayer(
  env: NodeJS.ProcessEnv,
  draft: OpenedDraft,
  patch: Pinned,
  { path, existing, text }: LayerText,
): Promise<{ ok: true } | Failed> {
  const alongside = existing === null ? [] : layerFolderFiles(draft, path);
  const read = readBack(draft, new Map([[path, text]]), alongside);
  if (!read.ok) {
    return { ok: false, refused: read.problems.map(locatedFileProblem) };
  }
  const gated = await writeGate(env, draft, patch, { comments: [], layers: read.layers });
  if (!gated.ok) {
    return gated;
  }
  if (gated.kind === "refused") {
    return {
      ok: false,
      refused: locatedProblems(gated.problems, folderMapOf(read.locations, read)),
    };
  }
  return { ok: true };
}

function topLayerNames(files: ReviewFiles): string[] {
  const names = new Set<string>();
  for (const path of files.keys()) {
    const kind = classifyPath(path);
    if (kind.kind === "layer") {
      const name = kind.folders[0] ?? kind.stem;
      if (name !== null) {
        names.add(name);
      }
    }
  }
  return [...names];
}

function rangeItemOf(range: FolderLayerRange): string {
  if ("startLine" in range) {
    return rangeItemSpelling(range);
  }
  return range.note === undefined ? range.file : `${range.file} | ${range.note}`;
}

function layerFolderFiles(draft: OpenedDraft, path: string): string[] {
  if (!path.endsWith("/index.md")) {
    return [];
  }
  const folder = path.slice(0, -"index.md".length);
  return [...draft.files.keys()].filter((name) => name.startsWith(folder) && name !== path);
}

function existingLayer(draft: OpenedDraft, path: string): FolderLayer | null {
  const bytes = draft.files.get(path);
  if (bytes === undefined) {
    return null;
  }
  const read = readBack(draft, new Map([[path, textOf(bytes)]]), layerFolderFiles(draft, path));
  return read.ok ? (read.layers[0] ?? null) : null;
}

const REST_UNREADABLE: CliError = {
  code: "flagConflict",
  message: "--rest needs the draft's layers to read — rvw check says what is wrong",
};

const REST_UNPLACED: CliError = {
  code: "flagConflict",
  message: "--rest needs the draft's layers to place — rvw check says what is wrong",
};

const REST_EMPTY: CliError = {
  code: "flagConflict",
  message: "--rest found nothing: every changed line is in a layer already",
};

async function restOfDiff(
  env: NodeJS.ProcessEnv,
  draft: OpenedDraft,
  pinned: Pinned,
  without: string | null,
): Promise<Step<readonly string[]>> {
  const replaced = without === null ? null : without.replace(/index\.md$/u, "");
  const layerFiles = [...draft.files.keys()].filter(
    (name) =>
      classifyPath(name).kind === "layer" && (replaced === null || !name.startsWith(replaced)),
  );
  const read = readBack(draft, new Map(), layerFiles);
  if (!read.ok) {
    return cannotRun(REST_UNREADABLE);
  }
  const chapters = chaptersOf(read.layers, read.locations);
  const gated = await writeGate(env, draft, pinned, { comments: [], layers: chapters });
  if (!gated.ok) {
    return gated;
  }
  if (gated.kind === "refused") {
    return cannotRun(REST_UNPLACED);
  }
  const coverage = coverageOfPatch(pinned.patch, layerExtentsOf(gated.artifact.layers));
  const ranges = coverage.ok ? uncoveredRanges(coverage.report) : [];
  return ranges.length === 0 ? cannotRun(REST_EMPTY) : { ok: true, value: ranges };
}

function layerPath(draft: OpenedDraft, flags: LayerFlags, label: string): Step<LayerPath> {
  const names = topLayerNames(draft.files);
  if (flags.replace !== undefined) {
    const found = draftEntryById(names, flags.replace, "layer");
    if (!found.ok) {
      return found;
    }
    const file = `${LAYERS_DIR}/${found.entry}.md`;
    const path = draft.files.has(file) ? file : `${LAYERS_DIR}/${found.entry}/index.md`;
    return { ok: true, value: { path, existing: existingLayer(draft, path) } };
  }
  const after = flags.after === undefined ? null : draftEntryById(names, flags.after, "layer");
  if (after !== null && !after.ok) {
    return after;
  }
  const prefix = layerSlot(names, after === null ? null : after.entry);
  if (typeof prefix !== "number") {
    return cannotRun(prefix);
  }
  const taken = new Set(names.map((each) => slugOfName(each)));
  const stem = numberedName(prefix, label, LAYER_SLUG, taken);
  return { ok: true, value: { path: `${LAYERS_DIR}/${stem}.md`, existing: null } };
}

function layerSlot(names: readonly string[], after: string | null): number | CliError {
  const chapters =
    after === null && names.includes(UNSORTED_STEM)
      ? names.filter((name) => name !== UNSORTED_STEM)
      : names;
  const slot = slotAfter(chapters, after);
  if (slot.ok && (chapters === names || slot.prefix < UNSORTED_PREFIX)) {
    return slot.prefix;
  }
  const [from, next] = slot.ok ? [chapters.at(-1) ?? "", UNSORTED_STEM] : [slot.after, slot.next];
  if (next === "") {
    return noRoomAfter(from);
  }
  return {
    code: "noRoom",
    message: `no id between ${from} and ${next} — rvw add does not renumber; rename one of them (git mv keeps it a rename) and try again`,
  };
}
