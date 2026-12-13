import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { buildCommand, buildRouteMap } from "@stricli/core";
import { errorMessage } from "../../src/shared/errors";
import { ANALYSIS_CACHE_KEY, filesByAnchorPath, parsePatch } from "../../src/shared/diff/patch";
import { placeSpelling, rangeItemSpelling } from "../../src/shared/markdown";
import {
  ReviewComment,
  ReviewVerdict,
  type AnchorSpan,
  type ReviewArtifact,
} from "../../src/shared/review";
import { rangesYaml, yamlLines } from "../../src/shared/review-files/front-matter";
import {
  appendedNames,
  classifyPath,
  FINDING_SLUG,
  findingNameText,
  findingStems,
  FINDINGS_DIR,
  LAYER_SLUG,
  LAYERS_DIR,
  namePrefix,
  numberedName,
  REVIEW_JSON,
  REVIEW_MD,
  slotAfter,
  slugOfName,
  type ReviewFiles,
} from "../../src/shared/review-files/names";
import {
  readReviewFiles,
  type FolderLayer,
  type FolderLayerRange,
} from "../../src/shared/review-files/read";
import {
  encodeText,
  markdownFile,
  wholeTextFile,
  withoutFinalNewline,
} from "../../src/shared/review-files/text";
import { coverageOfPatch, hunkLines, layerExtentsOf } from "../../src/tools/review-coverage";
import { emitReviewArtifact } from "../../src/tools/review-emit";
import type { ValidationProblem } from "../../src/tools/review-validator";
import { EXIT_PROBLEMS, EXIT_READY, type LocalContext, type StdinText } from "../context";
import {
  openDraft,
  pinnedPatch,
  writeDraftFile,
  writeNewDraftFiles,
  type OpenedDraft,
} from "../draft";
import { rewriteFindingTags } from "../finding-tags";
import { chaptersOf, UNSORTED_PREFIX, UNSORTED_STEM } from "../scaffold";
import { uncoveredRanges } from "../coverage-report";
import {
  jsonLayout,
  PRETTY_FLAG,
  writeCannotRun,
  writeJson,
  type CliError,
  type JsonFlags,
  type JsonLayout,
} from "../errors";
import { entryById } from "../entry-id";
import { headFailureMessage, headFiles } from "../head-files";
import {
  locatedFileProblem,
  locatedLine,
  locatedProblems,
  type FolderMap,
  type LocatedProblem,
} from "../located";
import { defaultReviewPath, existingOverview, overviewKeyProblems } from "../review-source";

// `rvw add finding | evidence | postable | layer | overview` — write one file of the draft at
// `.rvw/review/`, checked before it is written. The folder can be written by hand and still is;
// these exist so an agent learns a place is wrong when it writes it, not twelve findings later at
// `rvw check`, and so it never spells a name, a front matter or a `ranges: |` block itself — a whole
// review can be written with them alone, review.md included.
//
// What each one proves before writing: the new file reads back through the folder's own reader
// (`readReviewFiles`, the one `check` and the app read with), alone beside the draft's
// `review.json`, so its bytes are exactly what `check` expects; and what it claims about the diff
// passes the gate (`emitReviewArtifact`, against the commits the draft pins): a finding's `at:`
// places, a layer's ranges place (whole files expand as at emit), a postable's references resolve.
// Nothing else in the draft is judged here — a review.md still holding `rvw init`'s empty title is
// `check`'s to refuse, not a reason to refuse a finding. A layer's description and the overview's
// body are not gated here either: their `<Chapter>` and `<Finding>` tags name other layers and
// findings, which this check does not read; `check` does. `add overview` writes over `rvw init`'s
// placeholder freely and over an overview someone wrote only with `--replace`, keeping what the
// call does not give (the body when nothing is piped, each front-matter key whose flag is left out),
// so the title can be written first and the body once the findings are in.
//
// A refusal is exit 1 and writes nothing, each problem printed where it would sit, as `check`
// prints it, with the gate's nearest valid place. A finding that places is echoed with the lines it
// landed on, numbered as `rvw diff --numbered` numbers them, which is the check an author makes by
// eye: are these the lines I meant.
//
// One text per call, on stdin (a finding's body, an evidence, a postable; a layer's description
// only with `--describe`), so there are never two prose fields in one stream to delimit. The read
// runs to the end of input once a first byte has come: a body is required, and a terminal, a pipe
// open with nothing on it by `STDIN_PEEK_MS` (`readStdinUnlessIdle`), or no bytes at all is
// refused with how to pipe it, never waited on. A layer reads stdin only when asked, because a
// layer needs no text and a pipe that does speak would be read as a description nobody meant.
//
// Names are the core's: a new finding goes after the last (`appendedNames`, which `rvw carry --into`
// names with too, so both give a draft the same next id), a layer after the last or `--after` an
// id, halfway to the next (`slotAfter`, `numberedName`). When two ids are a number apart there is
// no room and `add` says so rather than renumbering: an id another call already printed (`rvw add
// evidence 030`) must keep naming the finding it named, and an agent writing in parallel may hold
// any of them. An existing evidence or postable is refused unless `--replace`: a second write is as
// often a mistyped id as a rewrite, and the text it would replace has no other copy.

type Opened = { ok: true; draft: OpenedDraft } | { ok: false; error: CliError };

/** The draft `rvw check` would read, opened to add to. */
async function draftHere(context: LocalContext): Promise<Opened> {
  const found = defaultReviewPath(context.env, context.cwd, undefined);
  if (!found.ok) {
    return found;
  }
  const root = found.path;
  const opened = await openDraft(root);
  if (opened.ok) {
    return opened;
  }
  switch (opened.why) {
    case "unreadable":
      return opened;
    case "noReviewJson":
      return {
        ok: false,
        error: {
          code: "noDraft",
          message: `${root}/${REVIEW_JSON} is not a review.json rvw can read — rvw check says why, or remove .rvw/review and run rvw init`,
        },
      };
    case "written":
      return {
        ok: false,
        error: {
          code: "badArtifactPath",
          message: `${root} is a written review, not a draft — rvw unpack --draft ${root} makes an editable draft of it`,
        },
      };
  }
}

/** No id follows `after`: its prefix is too long to count past. */
function noRoomAfter(after: string): CliError {
  return { code: "noRoom", message: `no id after ${after} — rename it to a shorter number` };
}

/** The text on stdin, under the folder's final-newline rule (a file saved with one reads without
 * it), or why there is none: a terminal, a pipe still open and silent, nothing at all, or a read
 * that failed. Each says how to pipe the text, because the usual cause is a forgotten `< file`. */
function stdinText(
  context: LocalContext,
  what: string,
  usage: string,
): { ok: true; text: string } | { ok: false; error: CliError } {
  const read = context.readStdinUnlessIdle();
  if (read.ok && read.bytes !== "") {
    return { ok: true, text: withoutFinalNewline(read.bytes) };
  }
  return { ok: false, error: { code: "textUnreadable", message: noText(read, what, usage) } };
}

function noText(read: StdinText, what: string, usage: string): string {
  if (read.ok) {
    return `nothing came on stdin, and ${what} comes there — ${usage}`;
  }
  switch (read.reason) {
    case "tty":
      return `${what} comes on stdin and a terminal is there — ${usage}`;
    case "silent":
      return `${what} comes on stdin, which is open with nothing on it — ${usage}`;
    case "failed":
      return `cannot read ${what} from stdin: ${read.message}`;
  }
}

/** The new files read back alone beside the draft's `review.json` — and beside `alongside`, the
 * files they belong to (a finding's body, for its evidence) — through the folder's reader. Problems
 * are kept only for the new files: what is wrong elsewhere is `check`'s to say. */
function readBack(
  draft: OpenedDraft,
  added: ReadonlyMap<string, string>,
  alongside: readonly string[] = [],
): ReturnType<typeof readReviewFiles> {
  const files = new Map<string, Uint8Array>();
  for (const path of [REVIEW_JSON, ...alongside]) {
    const bytes = draft.files.get(path);
    if (bytes !== undefined) {
      files.set(path, bytes);
    }
  }
  for (const [path, text] of added) {
    files.set(path, encodeText(text));
  }
  const read = readReviewFiles(files, "strict");
  return read.ok
    ? read
    : { ok: false, problems: read.problems.filter((problem) => added.has(problem.file)) };
}

/** What a write is judged on: findings (their anchors and postables) and layers (their ranges). */
type WritePart = { comments: readonly ReviewComment[]; layers: readonly FolderLayer[] };

/** The one gate every `add` verb runs before it writes, so none can refuse what `rvw check`
 * accepts: `check`'s own gate (`emitReviewArtifact` against the pinned diff), over only the fields
 * whose verdict needs nothing but that diff and the head — a finding's anchor, its postable's
 * references, a layer's ranges — and with everything `check` hands the gate for them, the head
 * lookup included, so a reference to a file the change leaves alone resolves here as it does there.
 * A layer's description is dropped before the gate: its `<Finding>`, `<Chapter>` and `<Code>` tags
 * name findings, layers and files this call does not hold, and an author writes a draft in any
 * order, so the document tier is `check`'s alone. Each verb used to assemble its own partial gate,
 * and `--rest` handed it every description with no findings and no head, refusing the cards and
 * references `check` then passed. A head read git could not make is exit 2, as in `check`. */
function writeGate(
  env: NodeJS.ProcessEnv,
  draft: OpenedDraft,
  pinned: { patch: string; head: string },
  part: WritePart,
): WriteGate {
  const head = headFiles(env, draft.reviewJson.repo, pinned.head);
  const result = emitReviewArtifact({
    repo: draft.reviewJson.repo,
    base: draft.reviewJson.base,
    head: draft.reviewJson.head,
    patch: pinned.patch,
    comments: part.comments,
    layers: part.layers.map(({ description: _description, ...layer }) => layer),
    deps: head.deps,
  });
  if (head.failures().length > 0) {
    return {
      kind: "cannotRun",
      error: { code: "gitFailed", message: headFailureMessage(head.failures()) },
    };
  }
  return result.ok
    ? { kind: "placed", artifact: result.artifact }
    : { kind: "refused", problems: result.problems };
}

/** The write-time gate's answer: it could not run, or refused, or placed the part. */
type WriteGate =
  | { kind: "cannotRun"; error: CliError }
  | { kind: "refused"; problems: ValidationProblem[] }
  | { kind: "placed"; artifact: ReviewArtifact };

/** A refusal, exit 1: each problem where it would sit, nothing written. */
function writeRefusal(
  context: LocalContext,
  layout: JsonLayout | null,
  problems: readonly LocatedProblem[],
): void {
  context.process.exitCode = EXIT_PROBLEMS;
  if (layout !== null) {
    writeJson(context, { ok: false, located: problems }, layout);
    return;
  }
  context.process.stderr.write(`${problems.length} problem(s) — nothing written\n`);
  for (const problem of problems) {
    context.process.stderr.write(`${locatedLine(problem)}\n`);
  }
}

/** The top-level layers' names: a file's stem, or the folder of a layer with children. */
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

/** The finding's lines as `rvw diff --numbered` numbers them, each `12 │ text`: what the anchor
 * landed on, on its side. */
function landedLines(patch: string, anchor: AnchorSpan): { line: number; text: string }[] {
  const file = filesByAnchorPath(parsePatch(patch, ANALYSIS_CACHE_KEY)).get(anchor.file);
  if (file === undefined) {
    return [];
  }
  const side = anchor.side === "additions" ? "new" : "old";
  return hunkLines(file).flatMap((hunk) =>
    hunk.lines.flatMap((row) => {
      const line = row[side];
      return line !== null && line >= anchor.startLine && line <= anchor.endLine
        ? [{ line, text: row.text }]
        : [];
    }),
  );
}

function numbered(lines: readonly { line: number; text: string }[]): string[] {
  const width = String(lines.at(-1)?.line ?? 0).length;
  return lines.map(({ line, text }) => `  ${String(line).padStart(width)} │ ${text}`);
}

const JSON_FLAGS = {
  json: { kind: "boolean", brief: "Report what was written as JSON on stdout", optional: true },
  pretty: PRETTY_FLAG,
} as const;

type FindingFlags = JsonFlags & {
  readonly severity?: ReviewComment["severity"];
  readonly tag?: string;
  readonly evidence?: string;
  readonly postable?: string;
  readonly replace?: string;
};

const SEVERITIES = ReviewComment.shape.severity.unwrap().options;

/** The finding `--replace` names, as its file reads: null when it does not read, and then the call
 * must give the body itself. */
function existingFinding(draft: OpenedDraft, stem: string): ReviewComment | null {
  const path = `${FINDINGS_DIR}/${stem}.md`;
  const bytes = draft.files.get(path);
  if (bytes === undefined) {
    return null;
  }
  const read = readBack(draft, new Map([[path, textOf(bytes)]]));
  return read.ok ? (read.comments[0] ?? null) : null;
}

function textOf(bytes: Uint8Array): string {
  return new TextDecoder().decode(bytes);
}

/** A sibling's text read from the file a flag names, under the folder's final-newline rule, as the
 * file it becomes. Relative to the directory `rvw` runs in. */
function siblingFile(
  context: LocalContext,
  part: "evidence" | "postable",
  given: string,
): { ok: true; text: string } | { ok: false; error: CliError } {
  const path = resolve(context.cwd, given);
  try {
    const text = withoutFinalNewline(readFileSync(path, "utf8"));
    if (text === "") {
      return {
        ok: false,
        error: { code: "textUnreadable", message: `--${part} ${given} is empty` },
      };
    }
    return { ok: true, text: wholeTextFile(text) };
  } catch (error) {
    return {
      ok: false,
      error: {
        code: "textUnreadable",
        message: `cannot read --${part} ${given}: ${errorMessage(error)}`,
      },
    };
  }
}

/** Every `<Finding at='from'>` card in review.md and the layer files given the new place, written
 * back; the files it changed. */
function rewriteCards(
  draft: OpenedDraft,
  from: AnchorSpan,
  to: string,
): { ok: true; files: string[] } | { ok: false; error: CliError } {
  const changed: string[] = [];
  for (const [path, bytes] of draft.files) {
    const kind = classifyPath(path).kind;
    if (path !== REVIEW_MD && kind !== "layer") {
      continue;
    }
    const rewrite = rewriteFindingTags(textOf(bytes), from, to);
    if (rewrite.count === 0) {
      continue;
    }
    const written = writeDraftFile(draft.root, path, encodeText(rewrite.text), true);
    if (!written.ok) {
      return written;
    }
    changed.push(path);
  }
  return { ok: true, files: changed };
}

const findingCommand = buildCommand<FindingFlags, [string], LocalContext>({
  docs: {
    brief: "Write a finding: its place, severity and tag, its body on stdin, and its sibling files",
    fullDescription: [
      "Writes findings/NNN-slug.md in the draft at .rvw/review/: the place as at:, -s and -t as",
      "severity: and tag:, and stdin as the body. The id is the next ten after the last finding's;",
      "the slug comes from the body's first line. --evidence and --postable name files whose text",
      "becomes NNN-slug.evidence.md and NNN-slug.postable.md, so a whole finding is one call.",
      "--replace <id> writes over the finding the id names instead, keeping its name and id: what",
      "the call leaves out (the body when nothing is piped, -s, -t, a sibling) is kept, and when the",
      "place changes every <Finding at='…'> card in review.md and the layers that named the old",
      "place is rewritten to the new one (said on stderr). The place is placed against the diff the",
      "draft pins first, and the lines it landed on are echoed, numbered; a place that does not",
      "place, or a postable reference that does not resolve, is refused (exit 1) with the nearest",
      "place that would, and nothing is written. Exit 2 when there is no draft, its pins moved, no",
      "finding has the --replace id, a file cannot be read, or there is no body on stdin.",
    ].join("\n"),
    customUsage: [
      "src/a.ts:12-14 -s important -t bug < body.md",
      "src/a.ts:12-14 -s important --evidence out.txt --postable author.md < body.md",
      "src/a.ts:7@deletions < body.md",
      "src/a.ts:20-23 --replace 030",
    ],
  },
  parameters: {
    flags: {
      severity: {
        kind: "enum",
        values: SEVERITIES,
        brief:
          "How much it should block: blocking, important or minor; leave unset rather than guess",
        optional: true,
      },
      tag: {
        kind: "parsed",
        parse: String,
        placeholder: "tag",
        brief: "A short pill: bug, pre-existing, decision, question, …",
        optional: true,
      },
      evidence: {
        kind: "parsed",
        parse: String,
        placeholder: "file",
        brief: "A file of verbatim tool output, written beside it as its evidence",
        optional: true,
      },
      postable: {
        kind: "parsed",
        parse: String,
        placeholder: "file",
        brief: "A file holding the comment as posted to the PR's author, written as its postable",
        optional: true,
      },
      replace: {
        kind: "parsed",
        parse: String,
        placeholder: "finding",
        brief: "Write over this finding (030, or its whole name), keeping its id",
        optional: true,
      },
      ...JSON_FLAGS,
    },
    aliases: { s: "severity", t: "tag" },
    positional: {
      kind: "tuple",
      parameters: [
        {
          brief: "Where: path:12, path:12-30, or path:12-30@deletions",
          parse: String,
          placeholder: "place",
        },
      ],
    },
  },
  async func(this: LocalContext, flags: FindingFlags, place: string): Promise<void> {
    const layout = jsonLayout(flags);
    const opened = await draftHere(this);
    if (!opened.ok) {
      writeCannotRun(this, layout, opened.error);
      return;
    }
    const { draft } = opened;
    let replaced: { stem: string; comment: ReviewComment | null } | null = null;
    if (flags.replace !== undefined) {
      const found = entryById(
        findingStems(draft.files.keys()),
        String,
        flags.replace,
        "finding",
        "the draft",
      );
      if (!found.ok) {
        writeCannotRun(this, layout, found.error);
        return;
      }
      replaced = { stem: found.entry, comment: existingFinding(draft, found.entry) };
    }
    const stdin = this.readStdinUnlessIdle();
    if (!stdin.ok && stdin.reason === "failed") {
      writeCannotRun(this, layout, {
        code: "textUnreadable",
        message: `cannot read the finding's body from stdin: ${stdin.message}`,
      });
      return;
    }
    const piped = stdin.ok && stdin.bytes !== "" ? withoutFinalNewline(stdin.bytes) : null;
    const body = piped ?? replaced?.comment?.body;
    if (body === undefined) {
      writeCannotRun(this, layout, {
        code: "textUnreadable",
        message: noText(stdin, "the finding's body", `rvw add finding ${place} < body.md`),
      });
      return;
    }
    let stem = replaced?.stem;
    if (stem === undefined) {
      const named = appendedNames(
        findingStems(draft.files.keys()),
        [findingNameText(body)],
        FINDING_SLUG,
      );
      [stem] = named.ok ? named.names : [];
      if (stem === undefined) {
        writeCannotRun(this, layout, noRoomAfter(named.ok ? "" : named.after));
        return;
      }
    }
    const path = `${FINDINGS_DIR}/${stem}.md`;
    const text = markdownFile(
      yamlLines([
        ["at", place],
        ["severity", flags.severity ?? replaced?.comment?.severity],
        ["tag", flags.tag ?? replaced?.comment?.tag],
      ]),
      body,
    );
    const added = new Map([[path, text]]);
    for (const part of ["evidence", "postable"] as const) {
      const given = flags[part];
      if (given === undefined) {
        continue;
      }
      const sibling = siblingFile(this, part, given);
      if (!sibling.ok) {
        writeCannotRun(this, layout, sibling.error);
        return;
      }
      added.set(`${FINDINGS_DIR}/${stem}.${part}.md`, sibling.text);
    }
    const read = readBack(draft, added);
    if (!read.ok) {
      writeRefusal(this, layout, read.problems.map(locatedFileProblem));
      return;
    }
    const patch = pinnedPatch(this.env, draft.reviewJson);
    if (!patch.ok) {
      writeCannotRun(this, layout, patch.error);
      return;
    }
    const gated = writeGate(this.env, draft, patch, { comments: read.comments, layers: [] });
    if (gated.kind === "cannotRun") {
      writeCannotRun(this, layout, gated.error);
      return;
    }
    if (gated.kind === "refused") {
      writeRefusal(this, layout, locatedProblems(gated.problems, folderMap(read)));
      return;
    }
    const encoded = new Map([...added].map(([name, file]) => [name, encodeText(file)]));
    const written =
      replaced === null ? writeNewDraftFiles(draft.root, encoded) : overwrite(draft.root, encoded);
    if (!written.ok) {
      writeCannotRun(this, layout, written.error);
      return;
    }
    const comment = read.comments[0];
    const at = comment === undefined ? place : placeSpelling(comment);
    const was = replaced?.comment;
    const moved = was !== null && was !== undefined && placeSpelling(was) !== at;
    const cards = moved ? rewriteCards(draft, was, at) : { ok: true as const, files: [] };
    if (!cards.ok) {
      writeCannotRun(this, layout, cards.error);
      return;
    }
    const lines = comment === undefined ? [] : landedLines(patch.patch, comment);
    const siblings = [...added.keys()].filter((name) => name !== path);
    if (layout === null) {
      this.process.stdout.write(`${path}: ${at}\n`);
      for (const line of numbered(lines)) {
        this.process.stdout.write(`${line}\n`);
      }
      for (const sibling of siblings) {
        this.process.stdout.write(`${sibling}\n`);
      }
      if (cards.files.length > 0 && was !== null && was !== undefined) {
        this.process.stderr.write(
          `rewrote <Finding at='${placeSpelling(was)}'> to at='${at}' in ${cards.files.join(", ")}\n`,
        );
      }
    } else {
      writeJson(
        this,
        {
          ok: true,
          file: path,
          id: namePrefix(stem),
          at,
          lines,
          siblings,
          replaced: replaced !== null,
          rewrote: cards.files,
        },
        layout,
      );
    }
    this.process.exitCode = EXIT_READY;
  },
});

/** Each of `files` written over what the draft holds at its path, or as new. */
function overwrite(
  root: string,
  files: ReadonlyMap<string, Uint8Array>,
): { ok: true } | { ok: false; error: CliError } {
  for (const [path, bytes] of files) {
    const written = writeDraftFile(root, path, bytes, true);
    if (!written.ok) {
      return written;
    }
  }
  return { ok: true };
}

function folderMap(read: Extract<ReturnType<typeof readReviewFiles>, { ok: true }>): FolderMap {
  return {
    locations: read.locations,
    comments: read.comments,
    layers: read.layers,
    overviewBody: null,
  };
}

type SiblingFlags = JsonFlags & { readonly replace?: boolean };

/** `add evidence` and `add postable`: one sibling file beside a finding's body. */
function siblingCommand(part: "evidence" | "postable") {
  const what = part === "evidence" ? "the finding's evidence" : "the finding's postable";
  return buildCommand<SiblingFlags, [string], LocalContext>({
    docs: {
      brief:
        part === "evidence"
          ? "Write a finding's evidence (verbatim tool output) from stdin"
          : "Write a finding's postable (the comment as posted to the PR's author) from stdin",
      fullDescription: [
        `Writes findings/NNN-slug.${part}.md beside the finding the id names (030, or its whole`,
        `name), with stdin as its text${part === "postable" ? "; every reference in it is checked as rvw check checks it" : ", kept verbatim"}.`,
        "An existing one is refused unless --replace. Exit 1 when the text is refused (empty, a",
        "carriage return" +
          (part === "postable" ? ", a reference that does not resolve" : "") +
          "), nothing written; 2 when",
        "there is no draft, no finding has the id, or stdin is a terminal.",
      ].join("\n"),
      customUsage: [
        `030 < ${part === "evidence" ? "out.txt" : "author.md"}`,
        `030-rerun-discards-edits --replace < ${part === "evidence" ? "out.txt" : "author.md"}`,
      ],
    },
    parameters: {
      flags: {
        replace: { kind: "boolean", brief: `Write over an existing ${part}`, optional: true },
        ...JSON_FLAGS,
      },
      positional: {
        kind: "tuple",
        parameters: [
          {
            brief: "The finding: its id (030) or its whole name",
            parse: String,
            placeholder: "finding",
          },
        ],
      },
    },
    async func(this: LocalContext, flags: SiblingFlags, id: string): Promise<void> {
      const layout = jsonLayout(flags);
      const opened = await draftHere(this);
      if (!opened.ok) {
        writeCannotRun(this, layout, opened.error);
        return;
      }
      const { draft } = opened;
      const found = entryById(findingStems(draft.files.keys()), String, id, "finding", "the draft");
      if (!found.ok) {
        writeCannotRun(this, layout, found.error);
        return;
      }
      const path = `${FINDINGS_DIR}/${found.entry}.${part}.md`;
      const replace = flags.replace === true;
      if (!replace && draft.files.has(path)) {
        writeCannotRun(this, layout, {
          code: "outExists",
          message: `${path} is already in the draft — pass --replace to write over it`,
        });
        return;
      }
      const text = stdinText(this, what, `rvw add ${part} ${id} < file`);
      if (!text.ok) {
        writeCannotRun(this, layout, text.error);
        return;
      }
      const file = wholeTextFile(text.text);
      const bodyPath = `${FINDINGS_DIR}/${found.entry}.md`;
      const read = readBack(draft, new Map([[path, file]]), [bodyPath]);
      // A read refused only for the finding's own body leaves no problem here: `check` names why,
      // and the evidence or postable is still the author's to write.
      if (!read.ok && read.problems.length > 0) {
        writeRefusal(this, layout, read.problems.map(locatedFileProblem));
        return;
      }
      if (part === "postable" && read.ok) {
        const patch = pinnedPatch(this.env, draft.reviewJson);
        if (!patch.ok) {
          writeCannotRun(this, layout, patch.error);
          return;
        }
        const gated = writeGate(this.env, draft, patch, { comments: read.comments, layers: [] });
        if (gated.kind === "cannotRun") {
          writeCannotRun(this, layout, gated.error);
          return;
        }
        // Only what the postable says: whether the finding's own anchor places is `add finding`'s
        // and `check`'s to say.
        const about = (gated.kind === "refused" ? gated.problems : []).filter(
          (problem) => "site" in problem && problem.site.at === "comment",
        );
        if (about.length > 0) {
          writeRefusal(this, layout, locatedProblems(about, folderMap(read)));
          return;
        }
      }
      const written = writeDraftFile(draft.root, path, encodeText(file), replace);
      if (!written.ok) {
        writeCannotRun(this, layout, written.error);
        return;
      }
      if (layout === null) {
        this.process.stdout.write(`${path}\n`);
      } else {
        writeJson(
          this,
          { ok: true, file: path, replaced: replace && draft.files.has(path) },
          layout,
        );
      }
      this.process.exitCode = EXIT_READY;
    },
  });
}

type LayerFlags = JsonFlags & {
  readonly after?: string;
  readonly summary?: string;
  readonly skim?: boolean;
  readonly describe?: boolean;
  readonly rest?: boolean;
  readonly replace?: string;
};

/** A range item as the folder spells it, a whole file included. */
function rangeItemOf(range: FolderLayerRange): string {
  if ("startLine" in range) {
    return rangeItemSpelling(range);
  }
  return range.note === undefined ? range.file : `${range.file} | ${range.note}`;
}

/** The layer `--replace` names, as its file reads beside its children: null when it does not
 * read, and then the call must give what the layer needs itself. */
function existingLayer(draft: OpenedDraft, path: string): FolderLayer | null {
  const folder = path.endsWith("/index.md") ? path.slice(0, -"index.md".length) : null;
  const alongside =
    folder === null
      ? []
      : [...draft.files.keys()].filter((name) => name.startsWith(folder) && name !== path);
  const bytes = draft.files.get(path);
  if (bytes === undefined) {
    return null;
  }
  const read = readBack(draft, new Map([[path, textOf(bytes)]]), alongside);
  return read.ok ? (read.layers[0] ?? null) : null;
}

/** Every changed line no chapter of the draft holds yet, as range items: what `check --coverage`
 * lists as uncovered, with `rvw init`'s Unsorted scaffold not counted (`cli/scaffold.ts`).
 * `without` is a layer being replaced, whose own lines are taken again. */
function restOfDiff(
  env: NodeJS.ProcessEnv,
  draft: OpenedDraft,
  pinned: { patch: string; head: string },
  without: string | null,
): { ok: true; ranges: string[] } | { ok: false; error: CliError } {
  // A layer being replaced is left out with its children, so its own lines count as the rest.
  const replaced = without === null ? null : without.replace(/index\.md$/u, "");
  const layerFiles = [...draft.files.keys()].filter(
    (name) =>
      classifyPath(name).kind === "layer" && (replaced === null || !name.startsWith(replaced)),
  );
  const read = readBack(draft, new Map(), layerFiles);
  if (!read.ok) {
    return {
      ok: false,
      error: {
        code: "flagConflict",
        message: "--rest needs the draft's layers to read — rvw check says what is wrong",
      },
    };
  }
  const chapters = chaptersOf(read.layers, read.locations);
  const gated = writeGate(env, draft, pinned, { comments: [], layers: chapters });
  if (gated.kind === "cannotRun") {
    return { ok: false, error: gated.error };
  }
  if (gated.kind === "refused") {
    return {
      ok: false,
      error: {
        code: "flagConflict",
        message: "--rest needs the draft's layers to place — rvw check says what is wrong",
      },
    };
  }
  const coverage = coverageOfPatch(pinned.patch, layerExtentsOf(gated.artifact.layers));
  const ranges = coverage.ok ? uncoveredRanges(coverage.report) : [];
  if (ranges.length === 0) {
    return {
      ok: false,
      error: {
        code: "flagConflict",
        message: "--rest found nothing: every changed line is in a layer already",
      },
    };
  }
  return { ok: true, ranges };
}

const layerCommand = buildCommand<LayerFlags, string[], LocalContext>({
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
    if (flags.rest === true && given.length > 0) {
      writeCannotRun(this, layout, {
        code: "flagConflict",
        message: "--rest takes its ranges from the diff — give the label alone",
      });
      return;
    }
    if (flags.replace !== undefined && flags.after !== undefined) {
      writeCannotRun(this, layout, {
        code: "flagConflict",
        message: "--replace keeps the layer where it is — drop --after",
      });
      return;
    }
    const opened = await draftHere(this);
    if (!opened.ok) {
      writeCannotRun(this, layout, opened.error);
      return;
    }
    const { draft } = opened;
    const names = topLayerNames(draft.files);
    const placedAt = layerPath(this, layout, draft, names, flags, label);
    if (placedAt === null) {
      return;
    }
    const { path, existing } = placedAt;
    let description = existing?.description;
    if (flags.describe === true) {
      const read = stdinText(
        this,
        "the layer's description",
        `rvw add layer … --describe < description.md`,
      );
      if (!read.ok) {
        writeCannotRun(this, layout, read.error);
        return;
      }
      description = read.text;
    }
    const patch = pinnedPatch(this.env, draft.reviewJson);
    if (!patch.ok) {
      writeCannotRun(this, layout, patch.error);
      return;
    }
    let ranges = given;
    if (flags.rest === true) {
      const rest = restOfDiff(this.env, draft, patch, existing === null ? null : path);
      if (!rest.ok) {
        writeCannotRun(this, layout, rest.error);
        return;
      }
      ranges = rest.ranges;
    } else if (ranges.length === 0 && existing !== null) {
      ranges = existing.ranges.map((range) => rangeItemOf(range));
    }
    const skim = flags.skim ?? existing?.skim;
    const text = markdownFile(
      yamlLines([
        ["label", label],
        ["summary", flags.summary ?? existing?.summary],
        ["skim", skim === true ? "true" : undefined],
      ]) + rangesYaml(ranges),
      description,
    );
    const alongside =
      existing !== null && path.endsWith("/index.md")
        ? [...draft.files.keys()].filter(
            (name) => name.startsWith(path.slice(0, -"index.md".length)) && name !== path,
          )
        : [];
    const read = readBack(draft, new Map([[path, text]]), alongside);
    if (!read.ok) {
      writeRefusal(this, layout, read.problems.map(locatedFileProblem));
      return;
    }
    const gated = writeGate(this.env, draft, patch, { comments: [], layers: read.layers });
    if (gated.kind === "cannotRun") {
      writeCannotRun(this, layout, gated.error);
      return;
    }
    if (gated.kind === "refused") {
      writeRefusal(this, layout, locatedProblems(gated.problems, folderMap(read)));
      return;
    }
    const written = writeDraftFile(draft.root, path, encodeText(text), existing !== null);
    if (!written.ok) {
      writeCannotRun(this, layout, written.error);
      return;
    }
    if (layout === null) {
      this.process.stdout.write(`${path}: ${ranges.length} range(s), each places\n`);
    } else {
      writeJson(
        this,
        {
          ok: true,
          file: path,
          id: namePrefix(path.slice(LAYERS_DIR.length + 1)),
          ranges: ranges.length,
          replaced: existing !== null,
        },
        layout,
      );
    }
    this.process.exitCode = EXIT_READY;
  },
});

/** Where the layer is written: the file `--replace` names (and what it holds), or a new name after
 * the last chapter, or after `--after`. Null when it was refused, already said. */
function layerPath(
  context: LocalContext,
  layout: JsonLayout | null,
  draft: OpenedDraft,
  names: readonly string[],
  flags: LayerFlags,
  label: string,
): { path: string; existing: FolderLayer | null } | null {
  if (flags.replace !== undefined) {
    const found = entryById(names, String, flags.replace, "layer", "the draft");
    if (!found.ok) {
      writeCannotRun(context, layout, found.error);
      return null;
    }
    const file = `${LAYERS_DIR}/${found.entry}.md`;
    const path = draft.files.has(file) ? file : `${LAYERS_DIR}/${found.entry}/index.md`;
    return { path, existing: existingLayer(draft, path) };
  }
  let after: string | null = null;
  if (flags.after !== undefined) {
    const found = entryById(names, String, flags.after, "layer", "the draft");
    if (!found.ok) {
      writeCannotRun(context, layout, found.error);
      return null;
    }
    after = found.entry;
  }
  // A new layer with no --after goes after the last chapter, before `rvw init`'s scaffold.
  const chapters =
    after === null && names.includes(UNSORTED_STEM)
      ? names.filter((name) => name !== UNSORTED_STEM)
      : names;
  const slot = slotAfter(chapters, after);
  if (!slot.ok || (chapters !== names && slot.prefix >= UNSORTED_PREFIX)) {
    const [from, next] = slot.ok ? [chapters.at(-1) ?? "", UNSORTED_STEM] : [slot.after, slot.next];
    writeCannotRun(
      context,
      layout,
      next === ""
        ? noRoomAfter(from)
        : {
            code: "noRoom",
            message: `no id between ${from} and ${next} — rvw add does not renumber; rename one of them (git mv keeps it a rename) and try again`,
          },
    );
    return null;
  }
  const stem = numberedName(
    slot.prefix,
    label,
    LAYER_SLUG,
    new Set(names.map((each) => slugOfName(each))),
  );
  return { path: `${LAYERS_DIR}/${stem}.md`, existing: null };
}

/** The flag value that removes a key under `--replace`. For `--verdict` the reader's enum has no
 * "none", so a value that is not a verdict is the one spelling that cannot be mistaken for one.
 * `--because` and `--about` are free text, which has no such spelling, so they take the verdict's
 * own word: "none" is never the sentence either asks for. An empty value was the other candidate,
 * and it is what an unset shell variable expands to, so `--about "$ABOUT"` would remove the key
 * without a word; an empty value is written and refused, like any value the reader refuses. */
const NONE = "none";

const VERDICT_VALUES = [...ReviewVerdict.options, NONE] as const;

type OverviewFlags = JsonFlags & {
  readonly title?: string;
  readonly verdict?: (typeof VERDICT_VALUES)[number];
  readonly because?: string;
  readonly about?: string;
  readonly replace?: boolean;
};

/** A key as the call leaves it: removed by `none`, else the value given, else the one written. */
function keptKey(given: string | undefined, kept: string | undefined): string | undefined {
  return given === NONE ? undefined : (given ?? kept);
}

/** `--title` as one line. The front matter would carry a line break (written `"a\nb"`), but the
 * title is the overview's headline and the app draws it on one line, so a break in it is a slip in
 * the shell quoting, refused (exit 2) before anything is read. */
function overviewTitle(input: string): string {
  if (/[\r\n]/u.test(input)) {
    throw new Error("a title is one line — it holds a line break");
  }
  return input;
}

/** Where the body `add overview` wrote came from. */
type OverviewBody = "written" | "kept" | "none";

const overviewCommand = buildCommand<OverviewFlags, [], LocalContext>({
  docs: {
    brief: "Write review.md: the overview's title, verdict, because and about; its body on stdin",
    fullDescription: [
      "Writes review.md in the draft: --title, --verdict, --because and --about as its front",
      "matter, and stdin, when something is piped, as its body. It writes over the empty review.md",
      "rvw init leaves; an overview already written is replaced only with --replace, which keeps",
      "its body and every key unless new ones are given, and none removes a verdict, a because or",
      "an about. Values are quoted where YAML needs it, so each reads back as typed. A title, a",
      "because and an about are one line, the last two at most 220 characters, and a because",
      "needs a verdict. Read back as rvw check reads it first; the body's tags and references are",
      "rvw check's to judge, against the rest of the draft. Exit 1 when it is refused, nothing",
      "written; 2 when there is no draft, review.md holds an overview and --replace is not given,",
      "or there is no title to write.",
    ].join("\n"),
    customUsage: [
      "--title 'Parse: headers end at a blank line' --verdict caution --because 'An empty value still ends the header.' --about 'Headers now end at a blank line, so a value may be empty.' < overview.md",
      "--replace --verdict none --because none < overview.md",
    ],
  },
  parameters: {
    flags: {
      title: {
        kind: "parsed",
        parse: overviewTitle,
        placeholder: "text",
        brief: "The overview's headline, one line (with --replace, default the one written)",
        optional: true,
      },
      verdict: {
        kind: "enum",
        values: VERDICT_VALUES,
        brief: "Whether it should land: ready, caution or blocked; none removes it",
        optional: true,
      },
      because: {
        kind: "parsed",
        parse: String,
        placeholder: "text",
        brief:
          "Why the verdict is what it is, one sentence on one line; needs --verdict; none removes it",
        optional: true,
      },
      about: {
        kind: "parsed",
        parse: String,
        placeholder: "text",
        brief: "What the change does and why, one or two sentences on one line; none removes it",
        optional: true,
      },
      replace: {
        kind: "boolean",
        brief: "Write over an overview already written, keeping what is not given",
        optional: true,
      },
      ...JSON_FLAGS,
    },
  },
  async func(this: LocalContext, flags: OverviewFlags): Promise<void> {
    const layout = jsonLayout(flags);
    const opened = await draftHere(this);
    if (!opened.ok) {
      writeCannotRun(this, layout, opened.error);
      return;
    }
    const { draft } = opened;
    const existing = existingOverview(draft.files);
    const replace = flags.replace === true;
    if (!replace && (existing.kind === "authored" || existing.kind === "unreadable")) {
      writeCannotRun(this, layout, {
        code: "outExists",
        message:
          existing.kind === "authored"
            ? `${REVIEW_MD} already holds an overview — pass --replace to write over it (its body and keys are kept unless new ones are given)`
            : `${REVIEW_MD} is in the draft and does not read — rvw check says why; pass --replace to write over it`,
      });
      return;
    }
    const kept = existing.kind === "authored" ? existing : null;
    const title = flags.title ?? kept?.title;
    if (title === undefined) {
      writeCannotRun(this, layout, {
        code: "flagConflict",
        message: "no title to write — pass --title 'The change in one line'",
      });
      return;
    }
    const read = this.readStdinUnlessIdle();
    if (!read.ok && read.reason === "failed") {
      writeCannotRun(this, layout, {
        code: "textUnreadable",
        message: `cannot read the overview's body from stdin: ${read.message}`,
      });
      return;
    }
    const piped = read.ok && read.bytes !== "" ? withoutFinalNewline(read.bytes) : null;
    const body = piped ?? kept?.body ?? "";
    let source: OverviewBody = "none";
    if (piped !== null) {
      source = "written";
    } else if (body !== "") {
      source = "kept";
    }
    const text = markdownFile(
      yamlLines([
        ["title", title],
        ["verdict", keptKey(flags.verdict, kept?.verdict)],
        ["because", keptKey(flags.because, kept?.because)],
        ["about", keptKey(flags.about, kept?.about)],
      ]),
      body === "" ? undefined : body,
    );
    const bytes = encodeText(text);
    const back = readBack(draft, new Map([[REVIEW_MD, text]]));
    // An overview with no body yet is `check`'s to refuse, as `rvw init`'s placeholder is: the title
    // is often written first, and the body once the findings are in. The keys' own rule (a because
    // needs a verdict) is judged on the text about to be written, not on what reads back, because
    // an overview with no body does not read back and the rule needs only the two keys.
    const problems = [
      ...(back.ok
        ? []
        : back.problems
            .filter(
              (problem) => !(problem.kind === "emptyText" && problem.field === "overview body"),
            )
            .map((problem) => locatedFileProblem(problem))),
      ...overviewKeyProblems(new Map([[REVIEW_MD, bytes]])),
    ];
    if (problems.length > 0) {
      writeRefusal(this, layout, problems);
      return;
    }
    const written = writeDraftFile(draft.root, REVIEW_MD, bytes, existing.kind !== "none");
    if (!written.ok) {
      writeCannotRun(this, layout, written.error);
      return;
    }
    const replaced = existing.kind === "authored" || existing.kind === "unreadable";
    if (layout === null) {
      this.process.stdout.write(`${REVIEW_MD}: ${OVERVIEW_BODY_LINE[source]}\n`);
    } else {
      writeJson(this, { ok: true, file: REVIEW_MD, replaced, body: source }, layout);
    }
    this.process.exitCode = EXIT_READY;
  },
});

const OVERVIEW_BODY_LINE: { readonly [B in OverviewBody]: string } = {
  written: "title and body written",
  kept: "title written, body kept",
  none: "title written; no body yet — pipe one with rvw add overview --replace < overview.md",
};

export const addRoutes = buildRouteMap<
  "finding" | "evidence" | "postable" | "layer" | "overview",
  LocalContext
>({
  routes: {
    finding: findingCommand,
    evidence: siblingCommand("evidence"),
    postable: siblingCommand("postable"),
    layer: layerCommand,
    overview: overviewCommand,
  },
  docs: {
    brief:
      "Write one file of the draft, checked first: a finding, its evidence or postable, a layer, the overview",
    fullDescription: [
      "Each verb writes one file in the draft at .rvw/review/ after reading it back through the",
      "folder's own reader and placing what it says against the diff the draft pins. A refusal",
      "(exit 1) prints each problem where it would sit, with the nearest place that would place,",
      "and writes nothing. Texts come on stdin, one per call.",
    ].join("\n"),
  },
});
