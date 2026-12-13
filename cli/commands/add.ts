import { buildCommand, buildRouteMap } from "@stricli/core";
import { ANALYSIS_CACHE_KEY, filesByAnchorPath, parsePatch } from "../../src/shared/diff/patch";
import { placeSpelling } from "../../src/shared/markdown";
import { ReviewComment, ReviewVerdict, type AnchorSpan } from "../../src/shared/review";
import { rangesYaml, readFrontMatter, yamlLines } from "../../src/shared/review-files/front-matter";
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
  OverviewKeys,
  readReviewFiles,
  type FolderLayer,
} from "../../src/shared/review-files/read";
import {
  decodeText,
  encodeText,
  markdownFile,
  splitFrontMatter,
  wholeTextFile,
  withoutFinalNewline,
} from "../../src/shared/review-files/text";
import { hunkLines } from "../../src/tools/review-coverage";
import { emitReviewArtifact } from "../../src/tools/review-emit";
import type { ValidationDeps, ValidationProblem } from "../../src/tools/review-validator";
import { EXIT_PROBLEMS, EXIT_READY, type LocalContext, type StdinText } from "../context";
import { openDraft, pinnedPatch, writeDraftFile, type OpenedDraft } from "../draft";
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
import { defaultReviewPath } from "../review-source";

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
// call does not give (the body when nothing is piped, the verdict when `--verdict` is left out),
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

/** The gate run over the new part alone: no overview, and only the comments and layers given.
 * `deps` is the head read a postable's references outside the diff need. */
function gate(
  draft: OpenedDraft,
  patch: string,
  part: { comments: readonly ReviewComment[]; layers: readonly FolderLayer[] },
  deps: ValidationDeps = {},
): ValidationProblem[] {
  const result = emitReviewArtifact({
    repo: draft.reviewJson.repo,
    base: draft.reviewJson.base,
    head: draft.reviewJson.head,
    patch,
    comments: part.comments,
    layers: part.layers,
    deps,
  });
  return result.ok ? [] : result.problems;
}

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
};

const SEVERITIES = ReviewComment.shape.severity.unwrap().options;

const findingCommand = buildCommand<FindingFlags, [string], LocalContext>({
  docs: {
    brief: "Write a finding: its place, severity and tag; its body on stdin",
    fullDescription: [
      "Writes findings/NNN-slug.md in the draft at .rvw/review/: the place as at:, -s and -t as",
      "severity: and tag:, and stdin as the body. The id is the next ten after the last finding's;",
      "the slug comes from the body's first line. The place is placed against the diff the draft",
      "pins first, and the lines it landed on are echoed, numbered; a place that does not place is",
      "refused (exit 1) with the nearest place that would, and nothing is written. Exit 2 when",
      "there is no draft, its pins moved, or stdin is a terminal.",
    ].join("\n"),
    customUsage: ["src/a.ts:12-14 -s important -t bug < body.md", "src/a.ts:7@deletions < body.md"],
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
    const body = stdinText(this, "the finding's body", `rvw add finding ${place} < body.md`);
    if (!body.ok) {
      writeCannotRun(this, layout, body.error);
      return;
    }
    const named = appendedNames(
      findingStems(draft.files.keys()),
      [findingNameText(body.text)],
      FINDING_SLUG,
    );
    const [stem] = named.ok ? named.names : [];
    if (stem === undefined) {
      writeCannotRun(this, layout, noRoomAfter(named.ok ? "" : named.after));
      return;
    }
    const path = `${FINDINGS_DIR}/${stem}.md`;
    const text = markdownFile(
      yamlLines([
        ["at", place],
        ["severity", flags.severity],
        ["tag", flags.tag],
      ]),
      body.text,
    );
    const read = readBack(draft, new Map([[path, text]]));
    if (!read.ok) {
      writeRefusal(this, layout, read.problems.map(locatedFileProblem));
      return;
    }
    const patch = pinnedPatch(this.env, draft.reviewJson);
    if (!patch.ok) {
      writeCannotRun(this, layout, patch.error);
      return;
    }
    const problems = gate(draft, patch.patch, { comments: read.comments, layers: [] });
    if (problems.length > 0) {
      writeRefusal(this, layout, locatedProblems(problems, folderMap(read)));
      return;
    }
    const written = writeDraftFile(draft.root, path, encodeText(text), false);
    if (!written.ok) {
      writeCannotRun(this, layout, written.error);
      return;
    }
    const comment = read.comments[0];
    const at = comment === undefined ? place : placeSpelling(comment);
    const lines = comment === undefined ? [] : landedLines(patch.patch, comment);
    if (layout === null) {
      this.process.stdout.write(`${path}: ${at}\n`);
      for (const line of numbered(lines)) {
        this.process.stdout.write(`${line}\n`);
      }
    } else {
      writeJson(this, { ok: true, file: path, id: namePrefix(stem), at, lines }, layout);
    }
    this.process.exitCode = EXIT_READY;
  },
});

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
        const head = headFiles(this.env, draft.reviewJson.repo, patch.head);
        const problems = gate(
          draft,
          patch.patch,
          { comments: read.comments, layers: [] },
          head.deps,
        );
        // A read the gate could not make leaves its answer incomplete, as in `check`: exit 2.
        if (head.failures().length > 0) {
          writeCannotRun(this, layout, {
            code: "gitFailed",
            message: headFailureMessage(head.failures()),
          });
          return;
        }
        // Only what the postable says: whether the finding's own anchor places is `add finding`'s
        // and `check`'s to say.
        const about = problems.filter(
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
};

const layerCommand = buildCommand<LayerFlags, string[], LocalContext>({
  docs: {
    brief: "Write a layer: its label and ranges, after the last layer or another",
    fullDescription: [
      "Writes layers/NNN-slug.md in the draft: the label, --summary, and the ranges as a",
      "ranges: | block. Each range is spelt as a ranges: | line: path:12-30, path:7-9@deletions,",
      "or a path alone for every changed line of the file, then optionally ' | ' and a note. The",
      "layer goes after the last top-level layer, or --after the one an id names, halfway to the",
      "next; when there is no number between them it is refused rather than renumbered. Every",
      "range is placed against the diff the draft pins first; one that does not place is refused",
      "(exit 1) with the nearest place that would, and nothing is written. --skim writes skim: true:",
      "the app opens the layer's files folded, still counted as covered. --describe reads the",
      "description from stdin; rvw check gates its tags against the rest of the draft.",
    ].join("\n"),
    customUsage: [
      "'The registry' src/lib/product.sh:1-161 config.example.md",
      "'Callers' --after 010 --summary 'Who reads it now' 'src/a.ts:40-52 | the one caller'",
      "'Lockfile' bun.lock --skim --describe < lockfile.md",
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
    ...ranges: string[]
  ): Promise<void> {
    const layout = jsonLayout(flags);
    const opened = await draftHere(this);
    if (!opened.ok) {
      writeCannotRun(this, layout, opened.error);
      return;
    }
    const { draft } = opened;
    const names = topLayerNames(draft.files);
    let after: string | null = null;
    if (flags.after !== undefined) {
      const found = entryById(names, String, flags.after, "layer", "the draft");
      if (!found.ok) {
        writeCannotRun(this, layout, found.error);
        return;
      }
      after = found.entry;
    }
    const slot = slotAfter(names, after);
    if (!slot.ok) {
      writeCannotRun(
        this,
        layout,
        slot.next === ""
          ? noRoomAfter(slot.after)
          : {
              code: "noRoom",
              message: `no id between ${slot.after} and ${slot.next} — rvw add does not renumber; rename one of them (git mv keeps it a rename) and try again`,
            },
      );
      return;
    }
    let description: string | undefined;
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
    const stem = numberedName(
      slot.prefix,
      label,
      LAYER_SLUG,
      new Set(names.map((each) => slugOfName(each))),
    );
    const path = `${LAYERS_DIR}/${stem}.md`;
    const text = markdownFile(
      yamlLines([
        ["label", label],
        ["summary", flags.summary],
        ["skim", flags.skim === true ? "true" : undefined],
      ]) + rangesYaml(ranges),
      description,
    );
    const read = readBack(draft, new Map([[path, text]]));
    if (!read.ok) {
      writeRefusal(this, layout, read.problems.map(locatedFileProblem));
      return;
    }
    const patch = pinnedPatch(this.env, draft.reviewJson);
    if (!patch.ok) {
      writeCannotRun(this, layout, patch.error);
      return;
    }
    const layers = read.layers.map(({ description: _description, ...layer }) => layer);
    const problems = gate(draft, patch.patch, { comments: [], layers });
    if (problems.length > 0) {
      writeRefusal(this, layout, locatedProblems(problems, folderMap(read)));
      return;
    }
    const written = writeDraftFile(draft.root, path, encodeText(text), false);
    if (!written.ok) {
      writeCannotRun(this, layout, written.error);
      return;
    }
    if (layout === null) {
      this.process.stdout.write(`${path}: ${ranges.length} range(s), each places\n`);
    } else {
      writeJson(
        this,
        { ok: true, file: path, id: namePrefix(stem), ranges: ranges.length },
        layout,
      );
    }
    this.process.exitCode = EXIT_READY;
  },
});

/** What review.md holds before `add overview` writes it. */
type ExistingOverview =
  | { readonly kind: "none" }
  /** `rvw init`'s: an empty title and nothing else, there to be written over. */
  | { readonly kind: "placeholder" }
  | {
      readonly kind: "authored";
      readonly title: string;
      readonly verdict: string | undefined;
      readonly body: string;
    }
  /** It does not read as front matter at all: `check` says why. */
  | { readonly kind: "unreadable" };

/** review.md as its front matter and body say, read only as far as telling `rvw init`'s placeholder
 * from an overview someone wrote: the strict read refuses the placeholder's empty title, so it
 * cannot be the one asked. */
function existingOverview(draft: OpenedDraft): ExistingOverview {
  const bytes = draft.files.get(REVIEW_MD);
  if (bytes === undefined) {
    return { kind: "none" };
  }
  const decoded = decodeText(REVIEW_MD, bytes, "markdown");
  const split = decoded.ok ? splitFrontMatter(REVIEW_MD, decoded.text) : null;
  if (split === null || !split.ok) {
    return { kind: "unreadable" };
  }
  const keys = readFrontMatter(
    REVIEW_MD,
    split.split.yaml,
    new Set(Object.keys(OverviewKeys.shape)),
  );
  if (!keys.ok) {
    return { kind: "unreadable" };
  }
  const text = (key: string): string | undefined => {
    const entry = keys.entries.get(key);
    return entry?.value.kind === "text" ? entry.value.value : undefined;
  };
  const title = text("title") ?? "";
  const verdict = text("verdict");
  const { text: body } = split.split;
  const untouched =
    title === "" && verdict === undefined && body === "" && keys.unknownKeys.length === 0;
  return untouched ? { kind: "placeholder" } : { kind: "authored", title, verdict, body };
}

/** The `--verdict` value that removes the verdict: the reader's verdict enum has no "none", so a
 * flag value that is not a verdict is the one spelling that cannot be mistaken for one. */
const NO_VERDICT = "none";

const VERDICT_VALUES = [...ReviewVerdict.options, NO_VERDICT] as const;

type OverviewFlags = JsonFlags & {
  readonly title?: string;
  readonly verdict?: (typeof VERDICT_VALUES)[number];
  readonly replace?: boolean;
};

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
    brief: "Write review.md: the overview's title and verdict; its body on stdin",
    fullDescription: [
      "Writes review.md in the draft: --title and --verdict as its front matter, and stdin, when",
      "something is piped, as its body. It writes over the empty review.md rvw init leaves; an",
      "overview already written is replaced only with --replace, which keeps its body and verdict",
      "unless new ones are given (--title too), and --verdict none removes the verdict. Values are",
      "quoted where YAML needs it, so a title reads back as typed; a title is one line.",
      "Read back as rvw check reads it first; the body's tags and references are rvw check's to",
      "judge, against the rest of the draft. Exit 1 when it is refused, nothing written; 2 when",
      "there is no draft, review.md holds an overview and --replace is not given, or there is no",
      "title to write.",
    ].join("\n"),
    customUsage: [
      "--title 'Parse: headers end at a blank line' --verdict caution < overview.md",
      "--replace --verdict none < overview.md",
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
    const existing = existingOverview(draft);
    const replace = flags.replace === true;
    if (!replace && (existing.kind === "authored" || existing.kind === "unreadable")) {
      writeCannotRun(this, layout, {
        code: "outExists",
        message:
          existing.kind === "authored"
            ? `${REVIEW_MD} already holds an overview — pass --replace to write over it (its body and verdict are kept unless new ones are given)`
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
        ["verdict", flags.verdict === NO_VERDICT ? undefined : (flags.verdict ?? kept?.verdict)],
      ]),
      body === "" ? undefined : body,
    );
    const back = readBack(draft, new Map([[REVIEW_MD, text]]));
    // An overview with no body yet is `check`'s to refuse, as `rvw init`'s placeholder is: the title
    // is often written first, and the body once the findings are in.
    const problems = back.ok
      ? []
      : back.problems.filter(
          (problem) => !(problem.kind === "emptyText" && problem.field === "overview body"),
        );
    if (problems.length > 0) {
      writeRefusal(
        this,
        layout,
        problems.map((problem) => locatedFileProblem(problem)),
      );
      return;
    }
    const written = writeDraftFile(
      draft.root,
      REVIEW_MD,
      encodeText(text),
      existing.kind !== "none",
    );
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
