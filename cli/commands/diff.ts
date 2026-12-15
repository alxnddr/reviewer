import { buildCommand } from "@stricli/core";
import { assertNever } from "../../src/shared/assert";
import { changedLineUniverse, changedLineUniverseWithLines } from "../../src/tools/review-coverage";
import { draftInCheckout, type DraftInCheckout } from "../draft";
import { pinnedPatch } from "../draft-pins";
import { capturePatch, shortSha } from "../git";
import { resolveRange } from "../range";
import { EXIT_READY, type LocalContext } from "../context";
import {
  AT_CONTEXT_LINES,
  fileStats,
  numberedLines,
  numberedLinesAt,
  selectFiles,
  statLines,
} from "../diff-views";
import { placeSpelling, readPlace, type Place } from "../../src/shared/markdown";
import {
  jsonLayout,
  PRETTY_FLAG,
  writeCannotRun,
  writeJson,
  type CliError,
  type JsonFlags,
  type JsonLayout,
} from "../errors";

type DiffFlags = JsonFlags & {
  readonly repo?: string;
  readonly base?: string;
  readonly head?: string;
  readonly lines?: boolean;
  readonly numbered?: boolean;
  readonly stat?: boolean;
  readonly file?: readonly string[];
  readonly at?: Place;
};

type DiffOutput =
  | { readonly kind: "patch" }
  | { readonly kind: "numbered"; readonly at: Place | null }
  | { readonly kind: "stat"; readonly layout: JsonLayout | null }
  | { readonly kind: "universe"; readonly layout: JsonLayout; readonly lines: boolean };

type DiffOutputChoice =
  | { readonly ok: true; readonly output: DiffOutput }
  | { readonly ok: false; readonly error: CliError };

export const diffCommand = buildCommand<DiffFlags, [], LocalContext>({
  docs: {
    brief: "Print the range's diff — the exact patch anchors are placed against",
    fullDescription: [
      "Writes the byte-stable patch for base...head to stdout, verbatim: the same capture `rvw",
      "emit` gates against and the app re-derives on open, so an anchor authored from this diff",
      "places. In a checkout holding a draft (.rvw/review/) and with neither --base nor --head,",
      "it prints the draft's pinned range, as rvw add and rvw check read it, and says so on",
      "stderr; a draft whose refs moved is refused (exit 2) until rvw init --repin. Otherwise each",
      "of --repo/--base/--head defaults to the repo you are standing in, exactly as `rvw emit`",
      "resolves them: committed history only, the base the fork point with the branch's upstream",
      "(unless that is its own pushed copy) or the default branch; the ref it was measured from",
      "is named on stderr.",
      "",
      "--numbered prints the patch with line numbers in a gutter, about the patch's size. Each",
      "file opens with `file <path> (<status>)`, the path as a place names it. Each hunk opens",
      "with `@@ old 9-11 new 9-12 @@`, its extent per side: the lines an anchor inside it may",
      "name, context included. Each hunk line is two right-aligned columns, the old number then",
      "the new, blank on the side the line is not on, a space, and the line as the patch wrote",
      "it (`+`, `-` or a space first). Write a new number as path:12-30 and an old one as",
      "path:12-30@deletions; a context line has both.",
      "",
      "--stat prints one line per file: its status letter, its added and removed line counts,",
      "its hunks, its path, and `not coverable: <reason>` for a file no layer range can hold (a",
      "binary, a pure rename, a file with no changed lines); then the totals.",
      "",
      "--json instead prints, per file, `spans`: the contiguous changed lines per side, which",
      "layers must cover; and `hunks`: each hunk's extent per side, context lines included, which",
      "is where an anchor may sit (inside one hunk, never across two). Binaries and pure renames",
      "are named non-coverable, with no hunks. --lines (implies --json) adds `hunkLines` per",
      "file: each hunk's extent per side and its lines in reading order, each with its kind",
      "(context, addition, deletion), its `old` and `new` line numbers (null on the side it is",
      "not on) and its text. --numbered says the same numbers in a fraction of the bytes.",
      "--stat --json prints the stat per file as JSON. JSON is one line; --pretty indents it.",
      "",
      `--numbered --at <place> prints only the rows within ${AT_CONTEXT_LINES} lines of the place (path:12-30, or`,
      "path:7@deletions for the old side's numbers) from that file's hunks, under each hunk's header:",
      "the code around an anchor without paging a whole file.",
      "--file <path>, repeatable, limits any of these to the files named: a path as a place",
      "writes it, or a renamed file's old path. The diff is captured whole first, so a renamed",
      "file keeps its hunks.",
      "",
      "Exit 0 on a captured range; 2 when the range cannot be resolved, the draft's pins moved,",
      "git cannot produce the diff, a --file names no file in it, --at names a place no line of",
      "the diff is near (past the file's end, or far from every hunk), or two flags ask for",
      "different outputs (--numbered with --json, --pretty, --lines or --stat; --stat with --lines).",
    ].join("\n"),
    customUsage: [
      "",
      "--numbered",
      "--numbered --file src/a.ts --file src/b.ts",
      "--numbered --at src/a.ts:390-420",
      "--stat",
      "--json",
      "--lines --file src/a.ts",
      "--base main",
      "--repo . --base main --head feature --json",
    ],
  },
  parameters: {
    flags: {
      repo: {
        kind: "parsed",
        placeholder: "path",
        parse: String,
        brief: "Path to the target git repo; default the cwd's work-tree toplevel",
        optional: true,
      },
      base: {
        kind: "parsed",
        placeholder: "ref",
        parse: String,
        brief:
          "Range base — any revision git resolves; default the draft's pin, else the fork point",
        optional: true,
      },
      head: {
        kind: "parsed",
        placeholder: "ref",
        parse: String,
        brief:
          "Range head — any revision git resolves; default the draft's pin, else the current branch",
        optional: true,
      },
      numbered: {
        kind: "boolean",
        brief: "Print the patch with each line's old and new numbers in a gutter",
        optional: true,
      },
      stat: {
        kind: "boolean",
        brief: "Print one line per file: +/- counts, hunks, and whether a layer can cover it",
        optional: true,
      },
      file: {
        kind: "parsed",
        placeholder: "path",
        parse: String,
        variadic: true,
        brief: "Limit the output to this file (repeatable)",
        optional: true,
      },
      at: {
        kind: "parsed",
        placeholder: "place",
        parse: atPlace,
        brief: `With --numbered, only the rows within ${AT_CONTEXT_LINES} lines of this place (path:12-30)`,
        optional: true,
      },
      json: {
        kind: "boolean",
        brief: "Print per file the changed spans and hunk extents as JSON instead of the patch",
        optional: true,
      },
      pretty: PRETTY_FLAG,
      lines: {
        kind: "boolean",
        brief: "Also print each hunk's lines with their text and old/new numbers (implies --json)",
        optional: true,
      },
    },
    positional: { kind: "tuple", parameters: [] },
  },
  func(this: LocalContext, flags: DiffFlags): void {
    const errorLayout = jsonLayout(flags) ?? (flags.lines === true ? "compact" : null);
    const choice = diffOutput(flags);
    if (!choice.ok) {
      writeCannotRun(this, errorLayout, choice.error);
      return;
    }
    const { output } = choice;

    const captured = captureRange(this, flags);
    if (!captured.ok) {
      writeCannotRun(this, errorLayout, captured.error);
      return;
    }

    const selection = selectFiles(captured.patch, flags.file ?? []);
    if (!selection.ok) {
      writeCannotRun(this, errorLayout, {
        code: "fileNotInDiff",
        message: `--file ${selection.missing.join(", ")}: not a file in ${captured.range} — \`rvw diff --stat\` lists them`,
      });
      return;
    }

    if (captured.note !== null) {
      this.process.stderr.write(`rvw diff: ${captured.note}\n`);
    }

    const refused = writeOutput(this, output, selection.patch, captured.range);
    if (refused !== null) {
      writeCannotRun(this, errorLayout, refused);
      return;
    }
    this.process.exitCode = EXIT_READY;
  },
});

type CapturedRange =
  | {
      readonly ok: true;
      readonly patch: string;
      readonly range: string;
      readonly note: string | null;
    }
  | { readonly ok: false; readonly error: CliError };

function captureRange(context: LocalContext, flags: DiffFlags): CapturedRange {
  const named = flags.base !== undefined || flags.head !== undefined;
  const draft: DraftInCheckout = named
    ? { kind: "none" }
    : draftInCheckout(context.env, context.cwd, flags.repo);
  switch (draft.kind) {
    case "unreadable":
      return { ok: false, error: draft.error };
    case "draft": {
      const pinned = pinnedPatch(context.env, draft.reviewJson);
      if (!pinned.ok) {
        return pinned;
      }
      const { base, head } = draft.reviewJson;
      const at = (ref: string, sha: string): string =>
        ref === sha ? shortSha(sha) : `${ref}@${shortSha(sha)}`;
      return {
        ok: true,
        patch: pinned.patch,
        range: `${base}...${head}`,
        note: `the draft's pinned range ${at(base, pinned.base)}...${at(head, pinned.head)}; pass --base to diff another range`,
      };
    }
    case "none": {
      const resolved = resolveRange(context.env, flags, context.cwd);
      if (!resolved.ok) {
        return resolved;
      }
      const { repoPath, base, head, baseFrom } = resolved.range;
      const capture = capturePatch(context.env, repoPath, base, head);
      if (!capture.ok) {
        return { ok: false, error: { code: "gitFailed", message: capture.message } };
      }
      return {
        ok: true,
        patch: capture.patch,
        range: `${base}...${head}`,
        note:
          baseFrom === null
            ? null
            : `${base}...${head} — base is the fork point with ${baseFrom}; pass --base to change it`,
      };
    }
    default:
      return assertNever(draft);
  }
}

function atPlace(input: string): Place {
  const place = readPlace(input);
  if (place === null) {
    throw new Error(`"${input}" is not a place — it reads path:12-30, or path:7@deletions`);
  }
  return place;
}

function diffOutput(flags: DiffFlags): DiffOutputChoice {
  const layout = jsonLayout(flags);
  const lines = flags.lines === true;
  if (flags.numbered === true) {
    return numberedOutput(flags);
  }
  if (flags.at !== undefined) {
    return conflict("--at cuts the numbered form — pass --numbered with it");
  }
  if (flags.stat === true) {
    if (lines) {
      return conflict("--stat prints one line per file; it does not take --lines");
    }
    return { ok: true, output: { kind: "stat", layout } };
  }
  if (layout !== null || lines) {
    return { ok: true, output: { kind: "universe", layout: layout ?? "compact", lines } };
  }
  return { ok: true, output: { kind: "patch" } };
}

function numberedOutput(flags: DiffFlags): DiffOutputChoice {
  const others = [
    flags.json === true ? "--json" : null,
    flags.pretty === true ? "--pretty" : null,
    flags.lines === true ? "--lines" : null,
    flags.stat === true ? "--stat" : null,
  ].filter((flag) => flag !== null);
  if (others.length > 0) {
    return conflict(`--numbered is the patch as text; it does not take ${others.join(", ")}`);
  }
  if (flags.at !== undefined && flags.file !== undefined) {
    return conflict("--at names its file; it does not take --file");
  }
  return { ok: true, output: { kind: "numbered", at: flags.at ?? null } };
}

function conflict(message: string): DiffOutputChoice {
  return { ok: false, error: { code: "flagConflict", message } };
}

function writeOutput(
  context: LocalContext,
  output: DiffOutput,
  patch: string,
  range: string,
): CliError | null {
  switch (output.kind) {
    case "patch":
      context.process.stdout.write(patch);
      return null;
    case "numbered": {
      if (output.at === null) {
        writeLines(context, numberedLines(patch));
        return null;
      }
      const at = numberedLinesAt(patch, output.at);
      switch (at.kind) {
        case "lines":
          writeLines(context, at.lines);
          return null;
        case "noFile":
          return {
            code: "fileNotInDiff",
            message: `--at ${output.at.file}: not a file in ${range} — \`rvw diff --stat\` lists them`,
          };
        case "noRows":
          return { code: "placeNotInDiff", message: noRowsNear(output.at, at.spans) };
        default:
          return assertNever(at);
      }
    }
    case "stat":
      if (output.layout === null) {
        writeLines(context, statLines(fileStats(patch)));
      } else {
        writeJson(context, fileStats(patch), output.layout);
      }
      return null;
    case "universe":
      writeJson(
        context,
        output.lines ? changedLineUniverseWithLines(patch) : changedLineUniverse(patch),
        output.layout,
      );
      return null;
    default:
      assertNever(output);
  }
}

function noRowsNear(place: Place, spans: readonly string[]): string {
  const side = place.span.side === "additions" ? "new" : "old";
  const where =
    spans.length === 0
      ? `the diff holds no ${side} lines of ${place.file}`
      : `its hunks hold ${side} lines ${spans.join(", ")}`;
  return `--at ${placeSpelling({ file: place.file, ...place.span })}: no line of the diff is within ${AT_CONTEXT_LINES} lines of it — ${where}`;
}

function writeLines(context: LocalContext, lines: readonly string[]): void {
  context.process.stdout.write(lines.map((line) => `${line}\n`).join(""));
}
