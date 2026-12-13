import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { buildCommand } from "@stricli/core";
import { errorMessage } from "../../src/shared/errors";
import { rangeItemSpelling, readRangeItem } from "../../src/shared/markdown";
import { pullRequestUrl, type PullRequest } from "../../src/shared/pull-request";
import { rangesYaml, yamlLines } from "../../src/shared/review-files/front-matter";
import { LAYERS_DIR, REVIEW_JSON, REVIEW_MD } from "../../src/shared/review-files/names";
import {
  isDraft,
  readReviewJson,
  REVIEW_FORMAT,
  type DraftReviewJson,
} from "../../src/shared/review-files/review-json";
import { encodeText, markdownFile } from "../../src/shared/review-files/text";
import { changedLineUniverse, type FileUniverse } from "../../src/tools/review-coverage";
import { EXIT_READY, type LocalContext } from "../context";
import { checkPinsNow, draftReviewJsonText, excludeDrafts, writeDraftFolder } from "../draft";
import {
  jsonLayout,
  PRETTY_FLAG,
  writeCannotRun,
  writeJson,
  type CliError,
  type JsonFlags,
} from "../errors";
import { capturePatch, git } from "../git";
import { readPullRequestArg, resolvePullRequest } from "../pull-request";
import { resolveRange } from "../range";
import { DRAFT_DIR } from "../review-source";

// `rvw init` — start a review as a folder of files at `.rvw/review/` in the checkout, with the
// range set once. Every later verb in the draft (`check`, `emit`) reads the range from its
// `review.json` instead of resolving it again, and holds the refs to the commits pinned here: the
// default base is a fork point, and a fetch between `check` and `emit` used to move it under a
// review nobody re-read. A ref that has moved is refused with `rvw init --repin`, which resolves
// the same refs again and rewrites only the pins.
//
// What it writes: `review.json` (the refs as resolved — a branch as written, anything else as its
// commit — and `pinned`), a `review.md` with an empty title and no body, which `rvw check` refuses
// until the author writes both (or deletes the file for a review with no overview), and with
// `--layers files` a `layers/999-unsorted.md` naming every changed file whole, so the walkthrough
// starts complete and the author moves lines out of it into chapters rather than typing paths.
// And `/.rvw/` in the repository's `info/exclude` (`cli/draft.ts` says why the draft lives in the
// checkout at all).
//
// An existing draft is never written over: it is someone's work in progress.

type InitFlags = JsonFlags & {
  readonly repo?: string;
  readonly base?: string;
  readonly head?: string;
  readonly pr?: string;
  readonly layers?: "files";
  readonly repin?: boolean;
};

/** What `--json` reports. */
type InitReport = {
  readonly ok: true;
  readonly draft: string;
  readonly repo: string;
  readonly base: string;
  /** As on `rvw emit`: the ref a defaulted base is the fork point with, null when `--base` was
   * given or on `--repin`, which keeps the base as written. */
  readonly baseFrom: string | null;
  readonly head: string;
  readonly pinned: DraftReviewJson["pinned"];
  readonly pr: PullRequest | null;
  readonly repinned: boolean;
  /** How many files `--layers files` named; null without it, 0 when it wrote no layer file. */
  readonly unsorted: number | null;
  /** Whether this run added `/.rvw/` to `info/exclude`. */
  readonly excluded: boolean;
};

/** The layer `--layers files` writes: last in the outline, so chapters the author adds sort above
 * it, and named for what it is, the lines no chapter has taken yet. */
const UNSORTED_LAYER = `${LAYERS_DIR}/999-unsorted.md`;
const UNSORTED_LABEL = "Unsorted";

/** The overview stub: a title to write and no body, refused by `rvw check` until both are there. */
const OVERVIEW_STUB = markdownFile("title:\n", undefined);

export const initCommand = buildCommand<InitFlags, [], LocalContext>({
  docs: {
    brief: "Start a review: a draft folder at .rvw/review/ with the range set and pinned",
    fullDescription: [
      "Writes .rvw/review/ in the checkout: review.json (the range: --repo/--base/--head resolved as",
      "rvw emit resolves them, and the commits each ref names, pinned), and review.md with an empty",
      "title. Write the overview's title and verdict in review.md's front matter and its body below",
      "(rvw add overview writes it; rvw add writes each file below, checked first);",
      "each finding is findings/NNN-slug.md (front matter at:, severity:, tag:, then the body) with",
      "an optional NNN-slug.evidence.md and NNN-slug.postable.md beside it; each layer is",
      "layers/NNN-slug.md (label:, summary:, ranges: |, then the description). Then rvw check, and",
      "rvw emit when it passes. `rvw skills present-review` prints the authoring guide's path.",
      "--layers files adds layers/999-unsorted.md naming every changed file whole: move lines out",
      "of it into chapters, and what is left there is what no chapter covers yet.",
      "/.rvw/ is added to the repository's info/exclude, so the draft is never untracked work.",
      "check and emit refuse a draft whose ref has moved off its pin (exit 2); --repin resolves the",
      "same refs again and rewrites only the pins. An existing draft is otherwise refused (exit 2).",
    ].join("\n"),
    customUsage: ["", "--base main", "--base main --pr 123 --layers files", "--repin"],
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
        brief: "Range base — a branch where one fits; default the fork point (echoed)",
        optional: true,
      },
      head: {
        kind: "parsed",
        placeholder: "ref",
        parse: String,
        brief: "Range head — a branch where one fits; default the branch you are on",
        optional: true,
      },
      pr: {
        kind: "parsed",
        placeholder: "pull-request",
        parse: String,
        brief:
          "The pull request reviewed: its URL, owner/repo#123, or its number (repo from origin)",
        optional: true,
      },
      layers: {
        kind: "enum",
        values: ["files"],
        brief: "files: start the outline with one layer naming every changed file whole",
        optional: true,
      },
      repin: {
        kind: "boolean",
        brief: "Pin the draft's refs to the commits they name now; nothing else changes",
        optional: true,
      },
      json: {
        kind: "boolean",
        brief: "Report the draft as JSON on stdout",
        optional: true,
      },
      pretty: PRETTY_FLAG,
    },
    positional: { kind: "tuple", parameters: [] },
  },
  func(this: LocalContext, flags: InitFlags): void {
    const layout = jsonLayout(flags);
    const repin = flags.repin === true;
    if (
      repin &&
      (flags.base !== undefined ||
        flags.head !== undefined ||
        flags.pr !== undefined ||
        flags.layers !== undefined)
    ) {
      writeCannotRun(this, layout, {
        code: "flagConflict",
        message:
          "--repin keeps the draft's refs and files and moves only the pins — to review another range, remove .rvw/review and run rvw init again",
      });
      return;
    }
    const prArg = flags.pr === undefined ? null : readPullRequestArg(flags.pr);
    if (prArg !== null && !prArg.ok) {
      writeCannotRun(this, layout, prArg.error);
      return;
    }

    const toplevel = git(this.env, resolve(this.cwd, flags.repo ?? "."), {
      subcommand: "rev-parse",
      args: ["--show-toplevel"],
    });
    if (!toplevel.ok) {
      writeCannotRun(this, layout, { code: "gitFailed", message: toplevel.message });
      return;
    }
    const repoPath = toplevel.stdout.trim();
    const root = join(repoPath, DRAFT_DIR);

    if (repin) {
      const repinned = repinDraft(this.env, root);
      if (!repinned.ok) {
        writeCannotRun(this, layout, repinned.error);
        return;
      }
      const { draft } = repinned;
      report(this, layout, {
        ok: true,
        draft: root,
        repo: draft.repo,
        base: draft.base,
        baseFrom: null,
        head: draft.head,
        pinned: draft.pinned,
        pr: draft.pr ?? null,
        repinned: true,
        unsorted: null,
        excluded: false,
      });
      return;
    }

    if (existsSync(root)) {
      writeCannotRun(this, layout, {
        code: "draftExists",
        message: `a draft is already at ${root} — rvw check it, rvw init --repin to pin it to where its refs are now, or remove it to start again`,
      });
      return;
    }

    const resolved = resolveRange(this.env, { ...flags, repo: repoPath }, this.cwd);
    if (!resolved.ok) {
      writeCannotRun(this, layout, resolved.error);
      return;
    }
    const range = resolved.range;
    const prResolved = prArg === null ? null : resolvePullRequest(this.env, repoPath, prArg.arg);
    if (prResolved !== null && !prResolved.ok) {
      writeCannotRun(this, layout, prResolved.error);
      return;
    }
    const pr = prResolved === null ? null : prResolved.pr;

    const draft: DraftReviewJson = {
      format: REVIEW_FORMAT,
      repo: range.repoPath,
      base: range.base,
      head: range.head,
      ...(pr === null ? {} : { pr }),
      pinned: { base: range.baseSha, head: range.headSha },
    };
    const files = new Map<string, Uint8Array>([
      [REVIEW_JSON, encodeText(draftReviewJsonText(draft))],
      [REVIEW_MD, encodeText(OVERVIEW_STUB)],
    ]);

    let unsorted: number | null = null;
    if (flags.layers === "files") {
      const capture = capturePatch(this.env, range.repoPath, range.baseSha, range.headSha);
      if (!capture.ok) {
        writeCannotRun(this, layout, { code: "gitFailed", message: capture.message });
        return;
      }
      const items = unsortedItems(changedLineUniverse(capture.patch));
      unsorted = items.files;
      if (items.ranges.length > 0) {
        files.set(UNSORTED_LAYER, encodeText(unsortedLayer(items.ranges)));
      }
    }

    const written = writeDraftFolder(root, files);
    if (!written.ok) {
      writeCannotRun(
        this,
        layout,
        "error" in written
          ? written.error
          : {
              code: "draftExists",
              message: `a draft appeared at ${root} while this one was written`,
            },
      );
      return;
    }
    const excluded = excludeDrafts(this.env, repoPath);
    if (!excluded.ok) {
      writeCannotRun(this, layout, excluded.error);
      return;
    }
    report(this, layout, {
      ok: true,
      draft: root,
      repo: draft.repo,
      base: draft.base,
      baseFrom: range.baseFrom,
      head: draft.head,
      pinned: draft.pinned,
      pr,
      repinned: false,
      unsorted,
      excluded: excluded.added,
    });
  },
});

function report(
  context: LocalContext,
  layout: ReturnType<typeof jsonLayout>,
  out: InitReport,
): void {
  if (layout !== null) {
    writeJson(context, out, layout);
    context.process.exitCode = EXIT_READY;
    return;
  }
  const write = (line: string): void => {
    context.process.stdout.write(`${line}\n`);
  };
  write(
    `${out.draft}: ${out.repinned ? "pins moved" : "draft written"} for ${out.repo}: ${out.base}...${out.head}`,
  );
  if (out.baseFrom !== null) {
    write(`base: the fork point with ${out.baseFrom} — pass --base to review against another ref`);
  }
  write(`pinned: base ${out.pinned.base.slice(0, 12)}, head ${out.pinned.head.slice(0, 12)}`);
  if (out.pr !== null) {
    write(`pull request: ${pullRequestUrl(out.pr)}`);
  }
  // No coverable file means no layer file was written, so none is named.
  if (out.unsorted === 0) {
    write(
      `--layers files: no changed file has lines to range over, so no ${UNSORTED_LAYER} was written`,
    );
  } else if (out.unsorted !== null) {
    write(`${UNSORTED_LAYER}: ${out.unsorted} changed file(s) to sort into chapters`);
  }
  if (!out.repinned) {
    write(
      "next: rvw add overview, rvw add finding, rvw add layer (or write the files: rvw skills --brief), then rvw check; rvw emit when it passes",
    );
  }
  context.process.exitCode = EXIT_READY;
}

/** The unsorted layer's ranges: each coverable file whole, as the draft sugar `rvw emit` expands,
 * or — for a path the range grammar would read as something else (one holding ` | `, or ending
 * like a line spec) — its changed spans, which say the same lines. A binary or a pure rename has
 * no lines to range over and is left out, as emit would refuse it. */
function unsortedItems(universe: readonly FileUniverse[]): { files: number; ranges: string[] } {
  const ranges: string[] = [];
  let files = 0;
  for (const entry of universe) {
    if (!entry.coverable) {
      continue;
    }
    files += 1;
    const whole = readRangeItem(entry.file);
    if (whole !== null && whole.file === entry.file && whole.span === null && whole.note === null) {
      ranges.push(entry.file);
      continue;
    }
    for (const span of entry.spans) {
      ranges.push(rangeItemSpelling({ file: entry.file, ...span }));
    }
  }
  return { files, ranges };
}

function unsortedLayer(ranges: readonly string[]): string {
  return markdownFile(yamlLines([["label", UNSORTED_LABEL]]) + rangesYaml(ranges), undefined);
}

/** The draft at `root` with its pins moved to the commits its refs name now. */
function repinDraft(
  env: NodeJS.ProcessEnv,
  root: string,
): { ok: true; draft: DraftReviewJson } | { ok: false; error: CliError } {
  const path = join(root, REVIEW_JSON);
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    return {
      ok: false,
      error: {
        code: "noDraft",
        message: `no draft to re-pin at ${root}: ${errorMessage(error)} — run rvw init`,
      },
    };
  }
  const read = readReviewJson(text, "strict");
  if (!read.ok || !isDraft(read.reviewJson)) {
    return {
      ok: false,
      error: {
        code: "noDraft",
        message: `${path} is not a draft's review.json (rvw writes it; run rvw check to see why), so there is nothing to re-pin`,
      },
    };
  }
  const now = checkPinsNow(env, read.reviewJson);
  if (!now.ok) {
    return now;
  }
  const draft: DraftReviewJson = { ...read.reviewJson, pinned: now.pinned };
  try {
    writeFileSync(path, draftReviewJsonText(draft));
  } catch (error) {
    return {
      ok: false,
      error: { code: "writeFailed", message: `cannot write ${path}: ${errorMessage(error)}` },
    };
  }
  return { ok: true, draft };
}
