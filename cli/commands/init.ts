import { join, resolve } from "node:path";
import { buildCommand } from "@stricli/core";
import {
  pullRequestUrl,
  type PullRequest,
  type PullRequestArg,
} from "../../src/shared/pull-request";
import { REVIEW_JSON, REVIEW_MD, type ReviewFiles } from "../../src/shared/review-files/names";
import { REVIEW_FORMAT, type DraftReviewJson } from "../../src/shared/review-files/review-json";
import { encodeText, markdownFile } from "../../src/shared/review-files/text";
import { changedLineUniverse } from "../../src/tools/review-coverage";
import { EXIT_READY, type LocalContext } from "../context";
import { pinnedLine, repinDraft, type RepinRefs } from "../draft-pins";
import { existingDraft } from "../draft-stamp";
import {
  draftReviewJsonText,
  excludeDrafts,
  replaceDraftFolder,
  writeDraftFolder,
} from "../draft-write";
import {
  jsonLayout,
  PRETTY_FLAG,
  writeCannotRun,
  writeJson,
  type CliError,
  type JsonFlags,
} from "../errors";
import { capturePatch, toplevel } from "../git";
import { readPullRequestArg, resolvePullRequest } from "../pull-request";
import { resolveRange } from "../range";
import { DRAFT_DIR } from "../review-source";
import { shownField } from "../shown-text";
import { UNSORTED_LAYER, unsortedItems, unsortedLayer } from "../scaffold";

type InitFlags = JsonFlags & {
  readonly repo?: string;
  readonly base?: string;
  readonly head?: string;
  readonly pr?: string;
  readonly layers?: "files";
  readonly repin?: boolean;
};

type InitReport = {
  readonly ok: true;
  readonly draft: string;
  readonly repo: string;
  readonly base: string;
  readonly baseFrom: string | null;
  readonly head: string;
  readonly pinned: DraftReviewJson["pinned"];
  readonly pr: PullRequest | null;
  readonly repinned: boolean;
  readonly unsorted: number | null;
  readonly excluded: boolean;
  readonly replaced: string | null;
};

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
      "--layers files adds layers/999-unsorted.md naming every changed file whole, a scaffold: rvw add",
      "layer numbers new chapters before it, and a draft's coverage counts only chapters, so rvw check",
      "--coverage lists what is still to place and rvw add layer --rest takes it.",
      "/.rvw/ is added to the repository's info/exclude, so the draft is never untracked work.",
      "check and emit refuse a draft whose ref has moved off its pin (exit 2); --repin resolves the",
      "same refs again and rewrites only the pins, and --repin --head <ref> (or --base) moves the",
      "draft onto another ref first, keeping its files: for a head branch deleted after its merge,",
      "--head <the pinned commit> keeps reviewing what was reviewed. An existing draft is replaced only",
      "when rvw emit wrote a review from it and its files are unchanged since (the review's path is",
      "printed, for rvw carry); otherwise it is refused (exit 2).",
    ].join("\n"),
    customUsage: [
      "",
      "--base main",
      "--base main --pr 123 --layers files",
      "--repin",
      "--repin --head 3f2a9c1e",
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
        brief:
          "Pin the draft's refs (or the --base/--head given) to the commits they name now; the files are kept",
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
  async func(this: LocalContext, flags: InitFlags): Promise<void> {
    const layout = jsonLayout(flags);
    const started = await initDraft(this, flags);
    if (!started.ok) {
      writeCannotRun(this, layout, started.error);
      return;
    }
    report(this, layout, started.report);
  },
});

type Initialized = { ok: true; report: InitReport } | { ok: false; error: CliError };

const REPIN_CONFLICT: CliError = {
  code: "flagConflict",
  message:
    "--repin keeps the draft's files and moves its pins (and with --base or --head, its refs) — --pr and --layers are for a new draft: remove .rvw/review and run rvw init again",
};

async function initDraft(context: LocalContext, flags: InitFlags): Promise<Initialized> {
  const repin = flags.repin === true;
  if (repin && (flags.pr !== undefined || flags.layers !== undefined)) {
    return { ok: false, error: REPIN_CONFLICT };
  }
  const prArg = flags.pr === undefined ? null : readPullRequestArg(flags.pr);
  if (prArg !== null && !prArg.ok) {
    return prArg;
  }
  const top = toplevel(context.env, resolve(context.cwd, flags.repo ?? "."));
  if (!top.ok) {
    return { ok: false, error: { code: "gitFailed", message: top.message } };
  }
  const root = join(top.path, DRAFT_DIR);
  if (repin) {
    return repinned(context.env, root, { base: flags.base, head: flags.head });
  }
  return await startDraft(context, flags, { repoPath: top.path, root, prArg: prArg?.arg ?? null });
}

function repinned(env: NodeJS.ProcessEnv, root: string, refs: RepinRefs): Initialized {
  const moved = repinDraft(env, root, refs);
  if (!moved.ok) {
    return moved;
  }
  const { draft } = moved;
  return {
    ok: true,
    report: {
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
      replaced: null,
    },
  };
}

type DraftSite = {
  readonly repoPath: string;
  readonly root: string;
  readonly prArg: PullRequestArg | null;
};

async function startDraft(
  context: LocalContext,
  flags: InitFlags,
  { repoPath, root, prArg }: DraftSite,
): Promise<Initialized> {
  const existing = await existingDraft(root);
  if (existing.kind === "unemitted") {
    return {
      ok: false,
      error: {
        code: "draftExists",
        message: `a draft is already at ${root} — rvw check it, rvw init --repin to pin it to where its refs are now, or remove it to start again`,
      },
    };
  }
  const resolved = resolveRange(context.env, { ...flags, repo: repoPath }, context.cwd);
  if (!resolved.ok) {
    return resolved;
  }
  const { range } = resolved;
  const prResolved = prArg === null ? null : resolvePullRequest(context.env, repoPath, prArg);
  if (prResolved !== null && !prResolved.ok) {
    return prResolved;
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
  const unsorted = flags.layers === "files" ? unsortedScaffold(context.env, range, files) : null;
  if (unsorted !== null && typeof unsorted !== "number") {
    return unsorted;
  }
  const written = writeNewDraft(root, files, existing.kind === "emitted");
  if (written !== null) {
    return { ok: false, error: written };
  }
  const excluded = excludeDrafts(context.env, repoPath);
  if (!excluded.ok) {
    return excluded;
  }
  return {
    ok: true,
    report: {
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
      replaced: existing.kind === "emitted" ? existing.out : null,
    },
  };
}

type Range = {
  readonly repoPath: string;
  readonly baseSha: string;
  readonly headSha: string;
};

function unsortedScaffold(
  env: NodeJS.ProcessEnv,
  range: Range,
  files: Map<string, Uint8Array>,
): number | { ok: false; error: CliError } {
  const capture = capturePatch(env, range.repoPath, range.baseSha, range.headSha);
  if (!capture.ok) {
    return { ok: false, error: { code: "gitFailed", message: capture.message } };
  }
  const items = unsortedItems(changedLineUniverse(capture.patch));
  if (items.ranges.length > 0) {
    files.set(UNSORTED_LAYER, encodeText(unsortedLayer(items.ranges)));
  }
  return items.files;
}

function writeNewDraft(root: string, files: ReviewFiles, replace: boolean): CliError | null {
  const written = replace ? replaceDraftFolder(root, files) : writeDraftFolder(root, files);
  if (written.ok) {
    return null;
  }
  return "error" in written
    ? written.error
    : { code: "draftExists", message: `a draft appeared at ${root} while this one was written` };
}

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
  write(pinnedLine(out.pinned));
  if (out.pr !== null) {
    write(`pull request: ${pullRequestUrl(out.pr)}`);
  }
  if (out.unsorted === 0) {
    write(
      `--layers files: no changed file has lines to range over, so no ${UNSORTED_LAYER} was written`,
    );
  } else if (out.unsorted !== null) {
    write(`${UNSORTED_LAYER}: ${out.unsorted} changed file(s) to sort into chapters`);
  }
  if (out.replaced !== null) {
    const earlier = shownField(out.replaced);
    context.process.stderr.write(
      `replaced the draft already emitted as ${earlier} — rvw carry ${earlier} maps its findings onto this range\n`,
    );
  }
  if (!out.repinned) {
    write(
      "next: rvw add overview, rvw add finding, rvw add layer (or write the files: rvw skills --brief), then rvw check; rvw emit when it passes",
    );
  }
  context.process.exitCode = EXIT_READY;
}
