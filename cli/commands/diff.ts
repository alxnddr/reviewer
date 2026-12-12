import { buildCommand } from "@stricli/core";
import { changedLineUniverse, changedLineUniverseWithLines } from "../../src/tools/review-coverage";
import { capturePatch } from "../git";
import { resolveRange } from "../range";
import { EXIT_READY, type LocalContext } from "../context";
import { jsonLayout, PRETTY_FLAG, writeCannotRun, writeJson, type JsonFlags } from "../errors";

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
// Read-only: nothing is written (that is `rvw emit`), and the range flags default exactly as
// `emit`'s do, so what you read here is what you are about to author against.
//
// A defaulted base is the one decision made here on the caller's behalf, and it used to be
// invisible: the patch carries no header, and on a pushed branch the base it picked could make
// the range a fraction of the work, or nothing. So the ref it was measured from is said — on
// **stderr**, in both modes, because stdout is a patch (or, under `--json`, a bare array an
// older consumer already parses) and must stay pipeable. Said only when the base was defaulted:
// a caller who named `--base` already knows.

type DiffFlags = JsonFlags & {
  readonly repo?: string;
  readonly base?: string;
  readonly head?: string;
  readonly lines?: boolean;
};

export const diffCommand = buildCommand<DiffFlags, [], LocalContext>({
  docs: {
    brief: "Print the range's diff — the exact patch anchors are placed against",
    fullDescription: [
      "Writes the byte-stable patch for base...head to stdout, verbatim: the same capture `rvw",
      "emit` gates against and the app re-derives on open, so an anchor authored from this diff",
      "places. Each of --repo/--base/--head defaults to the repo you are standing in, exactly as",
      "`rvw emit` resolves them: committed history only, the base the fork point with the",
      "branch's upstream (unless that is its own pushed copy) or the default branch; the ref it",
      "was measured from is named on stderr. --json instead prints, per file, `spans`: the",
      "contiguous changed lines per side, which layers must cover; and `hunks`: each hunk's",
      "extent per side, context lines included, which is where an anchor may sit (inside one",
      "hunk, never across two). Binaries and pure renames are named non-coverable, with no",
      "hunks. --lines (implies --json) adds `hunkLines` per file: each hunk's extent per side and",
      "its lines in reading order, each with its kind (context, addition, deletion), its `old` and",
      "`new` line numbers (null on the side it is not on) and its text — the numbers an anchor is",
      "written in, so there is no need to number the file by hand. Exit 0 on a captured range; 2",
      "when the range cannot be resolved or git cannot produce the diff.",
    ].join("\n"),
    customUsage: [
      "",
      "--json",
      "--lines",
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
        brief: "Range base — any revision git resolves; default the fork point (named on stderr)",
        optional: true,
      },
      head: {
        kind: "parsed",
        placeholder: "ref",
        parse: String,
        brief: "Range head — any revision git resolves; default the current branch",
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
    const layout = jsonLayout(flags) ?? (flags.lines === true ? "compact" : null);
    const resolved = resolveRange(this.env, flags, this.cwd);
    if (!resolved.ok) {
      writeCannotRun(this, layout, resolved.error);
      return;
    }
    const { repoPath, base, head, baseFrom } = resolved.range;

    const capture = capturePatch(this.env, repoPath, base, head);
    if (!capture.ok) {
      writeCannotRun(this, layout, { code: "gitFailed", message: capture.message });
      return;
    }

    if (baseFrom !== null) {
      this.process.stderr.write(
        `rvw diff: ${base}...${head} — base is the fork point with ${baseFrom}; pass --base to change it\n`,
      );
    }

    if (layout !== null && flags.lines === true) {
      writeJson(this, changedLineUniverseWithLines(capture.patch), layout);
    } else if (layout === null) {
      // Verbatim, and nothing else on the channel — no header naming the range, because the
      // point of this verb is that its stdout *is* a patch, pipeable into anything that reads
      // one. The range it resolved is `rvw emit --json`'s to report.
      this.process.stdout.write(capture.patch);
    } else {
      writeJson(this, changedLineUniverse(capture.patch), layout);
    }
    this.process.exitCode = EXIT_READY;
  },
});
