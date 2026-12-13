import { buildCommand } from "@stricli/core";
import { assertNever } from "../../src/shared/assert";
import { changedLineUniverse, changedLineUniverseWithLines } from "../../src/tools/review-coverage";
import { draftInCheckout, pinnedPatch, type DraftInCheckout } from "../draft";
import { capturePatch } from "../git";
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

// `rvw diff` — the diff the gate will judge against, printed. That is the whole idea, and it
// exists because the alternative was prose: the authoring instructions used to spell out
//
//   git -C <repo> -c core.quotepath=false -c diff.noprefix=false -c diff.mnemonicPrefix=false \
//       diff --find-renames --patch <base>...<head> --
//
// for the agent to run by hand, so that it read the same path bytes and line numbers `emit`
// would later capture. That is `rangeDiff` — the CLI's own private capture config — copied
// into a document, where any drift between the two silently invalidates every anchor authored
// from it. Here the two cannot drift: this verb captures through the same `capturePatch` the
// gate does and writes the bytes out unchanged.
//
// `--json` answers the other two questions an author has, in the machine form: per file and
// per side, the contiguous changed spans (where the change is — what layers must cover) and the
// hunk extents (where an anchor is legal — context lines included, so the only place a
// `pre-existing` finding can be pinned), with the files that carry no anchorable line named as
// such. The extents came second: an author used to learn a hunk's boundary from the refusal's
// "nearest on that side", which meant failing once to find out where it could have succeeded.
//
// `--lines` adds the third: each hunk's lines, with their text and their number on each side
// (`hunkLines`). Authors placing anchors were reading line numbers off `git show <head>:<file>
// | nl` — a second command, against the file rather than the patch, and no help at all on the
// old side. Opt-in and additive (the default `--json` is unchanged, since a large diff's text
// is most of its bytes), and it implies `--json`, the way `check --require-complete` implies
// `--coverage`: lines with numbers are only useful as data, and the plain patch already *is*
// the text.
//
// `--numbered` and `--stat` are the cheap forms (`cli/diff-views.ts` says what each costs and
// why): the patch with each line's old and new numbers in a gutter, which tells an author the
// numbers a place is written in for a few columns a line where `--lines` paid 3.6 times the
// patch; and one line per file. `--file` cuts any of the outputs down to the files it names,
// after the capture rather than as a git pathspec, because a pathspec changes the diff itself: a
// renamed file whose old path is outside it reads as an added file, and its hunks, and so its
// legal anchors, are not the ones the gate will place against.
//
// Read-only: nothing is written (a review is `rvw emit`'s, and the one write inside the checkout,
// the draft folder, is `rvw init`'s — `cli/draft.ts` says why that one is allowed), and the range
// is the one `emit` will gate — a draft's pins, else the flags defaulted exactly as `emit`
// defaults them — so what you read here is what you are about to author against.
//
// A defaulted base is the one decision made here on the caller's behalf, and it used to be
// invisible: the patch carries no header, and on a pushed branch the base it picked could make
// the range a fraction of the work, or nothing. So the ref it was measured from is said — on
// **stderr**, in both modes, because stdout is a patch (or, under `--json`, a bare array an
// older consumer already parses) and must stay pipeable. Said only when the base was defaulted:
// a caller who named `--base` already knows.
//
// Inside a checkout holding a draft (`.rvw/review/`), no range flag means the draft's range: the
// pinned commits, captured by the same `pinnedPatch` `rvw add`, `rvw brief` and `rvw check` place
// against. Defaulting afresh there let an agent read one diff and have its anchors placed against
// another (the fork point moves when the upstream does; the draft's pins do not), and the skill
// worked around it by repeating `--base`. A moved pin is refused as `check` refuses it, exit 2
// naming `rvw init --repin`, rather than quietly showing the commit the ref names now — that would
// be the same split, in the other direction. Either range flag is the caller's own range and wins,
// and the stderr line says which range was printed in both cases.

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

/** What one run prints. The flags can ask for two at once, so they are read into exactly one of
 * these before anything is captured, and a pair that cannot both be honoured is refused rather
 * than one of them silently winning. */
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
    // `--lines` implies JSON, so a cannot-run under it is the JSON envelope too.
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

/** The patch a run prints, the range it names in a refusal, and the line said on stderr about
 * where the range came from when the caller did not name it. */
type CapturedRange =
  | {
      readonly ok: true;
      readonly patch: string;
      readonly range: string;
      readonly note: string | null;
    }
  | { readonly ok: false; readonly error: CliError };

/** Commits are named by this many hex digits wherever rvw prints a pin. */
const PIN_DIGITS = 12;

/** With no `--base` or `--head`, the draft's pinned range when the checkout holds one — the bytes
 * `rvw add` and `rvw check` place against (`pinnedPatch`), refused as they refuse it once a ref has
 * moved; otherwise the range the flags resolve, defaulted as `emit` defaults it. */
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
      // A base that is not a branch is stored as its sha, which is its own pin.
      const at = (ref: string, sha: string): string =>
        ref === sha ? sha.slice(0, PIN_DIGITS) : `${ref}@${sha.slice(0, PIN_DIGITS)}`;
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

/** `--at`'s place, read as a finding's `at:` is read: lines required. */
function atPlace(input: string): Place {
  const place = readPlace(input);
  if (place === null) {
    throw new Error(`"${input}" is not a place — it reads path:12-30, or path:7@deletions`);
  }
  return place;
}

/** The one output the flags ask for, or the refusal naming the pair that conflicts. */
function diffOutput(flags: DiffFlags): DiffOutputChoice {
  const layout = jsonLayout(flags);
  const lines = flags.lines === true;
  if (flags.numbered === true) {
    const others = [
      flags.json === true ? "--json" : null,
      flags.pretty === true ? "--pretty" : null,
      lines ? "--lines" : null,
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

function conflict(message: string): DiffOutputChoice {
  return { ok: false, error: { code: "flagConflict", message } };
}

/** Print what `output` asks for, or answer why `--at`'s place cannot be shown: its file is not in
 * the range, or no row of the diff is near it — a place that is not in the diff either way, so
 * exit 2 like any other, never a file header over nothing. */
function writeOutput(
  context: LocalContext,
  output: DiffOutput,
  patch: string,
  range: string,
): CliError | null {
  switch (output.kind) {
    case "patch":
      // Verbatim, and nothing else on the channel — no header naming the range, because the
      // point of this verb is that its stdout *is* a patch, pipeable into anything that reads
      // one. The range it resolved is `rvw emit --json`'s to report.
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

/** Why `--at` showed nothing: no row of the diff within reach of the place, and where the file's
 * hunks are on that side, so the next place asked for is one the diff holds. */
function noRowsNear(place: Place, spans: readonly string[]): string {
  const side = place.span.side === "additions" ? "new" : "old";
  const where =
    spans.length === 0
      ? `the diff holds no ${side} lines of ${place.file}`
      : `its hunks hold ${side} lines ${spans.join(", ")}`;
  return `--at ${placeSpelling({ file: place.file, ...place.span })}: no line of the diff is within ${AT_CONTEXT_LINES} lines of it — ${where}`;
}

/** Display lines in one write: a large diff's numbered form is tens of thousands of lines. */
function writeLines(context: LocalContext, lines: readonly string[]): void {
  context.process.stdout.write(lines.map((line) => `${line}\n`).join(""));
}
