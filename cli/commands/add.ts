import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { buildCommand, buildRouteMap } from "@stricli/core";
import { errnoCode, errorMessage } from "../../src/shared/errors";
import { ANALYSIS_CACHE_KEY, filesByAnchorPath, parsePatch } from "../../src/shared/diff/patch";
import { placeSpelling } from "../../src/shared/markdown";
import { ReviewComment, type AnchorSpan } from "../../src/shared/review";
import { rangesYaml, yamlLines } from "../../src/shared/review-files/front-matter";
import {
  classifyPath,
  FINDINGS_DIR,
  LAYERS_DIR,
  numberedName,
  prefixNumber,
  REVIEW_JSON,
  slotAfter,
  slugOfName,
  type ReviewFiles,
} from "../../src/shared/review-files/names";
import { readReviewFiles, type FolderLayer } from "../../src/shared/review-files/read";
import {
  isDraft,
  readReviewJson,
  type DraftReviewJson,
} from "../../src/shared/review-files/review-json";
import {
  encodeText,
  markdownFile,
  wholeTextFile,
  withoutFinalNewline,
} from "../../src/shared/review-files/text";
import { readFolder } from "../../src/shared/node/review-store/folder";
import { hunkLines } from "../../src/tools/review-coverage";
import { emitReviewArtifact } from "../../src/tools/review-emit";
import type { ValidationDeps, ValidationProblem } from "../../src/tools/review-validator";
import { EXIT_PROBLEMS, EXIT_READY, type LocalContext } from "../context";
import { checkPins } from "../draft";
import {
  jsonLayout,
  PRETTY_FLAG,
  writeCannotRun,
  writeJson,
  type CliError,
  type JsonFlags,
  type JsonLayout,
} from "../errors";
import { capturePatch } from "../git";
import { headFailureMessage, headFiles } from "../head-files";
import {
  locatedFileProblem,
  locatedLine,
  locatedProblems,
  type FolderMap,
  type LocatedProblem,
} from "../located";
import { defaultReviewPath, sourceError } from "../review-source";

// `rvw add finding | evidence | postable | layer` — write one file of the draft at `.rvw/review/`,
// checked before it is written. The folder can be written by hand and still is; these exist so an
// agent learns a place is wrong when it writes it, not twelve findings later at `rvw check`, and so
// it never spells a name, a front matter or a `ranges: |` block itself.
//
// What each one proves before writing: the new file reads back through the folder's own reader
// (`readReviewFiles`, the one `check` and the app read with), alone beside the draft's
// `review.json`, so its bytes are exactly what `check` expects; and what it claims about the diff
// passes the gate (`emitReviewArtifact`, against the commits the draft pins): a finding's `at:`
// places, a layer's ranges place (whole files expand as at emit), a postable's references resolve.
// Nothing else in the draft is judged here — a review.md still holding `rvw init`'s empty title is
// `check`'s to refuse, not a reason to refuse a finding. A layer's description is not gated here
// either: its `<Chapter>` and `<Finding>` tags name other layers and findings, which this check does
// not read; `check` does.
//
// A refusal is exit 1 and writes nothing, each problem printed where it would sit, as `check`
// prints it, with the gate's nearest valid place. A finding that places is echoed with the lines it
// landed on, numbered as `rvw diff --numbered` numbers them, which is the check an author makes by
// eye: are these the lines I meant.
//
// One text per call, on stdin (a finding's body, an evidence, a postable; a layer's description
// only with `--describe`), so there are never two prose fields in one stream to delimit. The read
// runs to the end of input: a body is required, and a terminal on stdin is refused rather than
// waited on. A layer reads stdin only when asked, because an agent's shell often hands a child an
// open stdin nobody closes, and a layer needs no text.
//
// Names are the core's (`numberedName`, `slotAfter`): a new finding goes after the last, a layer
// after the last or `--after` an id, halfway to the next. When two ids are a number apart there is
// no room and `add` says so rather than renumbering: an id another call already printed (`rvw add
// evidence 030`) must keep naming the finding it named, and an agent writing in parallel may hold
// any of them. An existing evidence or postable is refused unless `--replace`: a second write is as
// often a mistyped id as a rewrite, and the text it would replace has no other copy.

/** The draft being added to: where it is, its files as they are, its range. */
type Draft = {
  readonly root: string;
  readonly files: ReviewFiles;
  readonly reviewJson: DraftReviewJson;
};

type Opened = { ok: true; draft: Draft } | { ok: false; error: CliError };

async function openDraft(context: LocalContext): Promise<Opened> {
  const found = defaultReviewPath(context.env, context.cwd, undefined);
  if (!found.ok) {
    return found;
  }
  const root = found.path;
  const folder = await readFolder(root);
  if (!folder.ok) {
    return { ok: false, error: sourceError(root, folder) };
  }
  const bytes = folder.files.get(REVIEW_JSON);
  const read =
    bytes === undefined ? null : readReviewJson(new TextDecoder().decode(bytes), "strict");
  if (read === null || !read.ok) {
    return {
      ok: false,
      error: {
        code: "noDraft",
        message: `${root}/${REVIEW_JSON} is not a review.json rvw can read — rvw check says why, or remove .rvw/review and run rvw init`,
      },
    };
  }
  if (!isDraft(read.reviewJson)) {
    return {
      ok: false,
      error: {
        code: "badArtifactPath",
        message: `${root} is a written review, not a draft — rvw unpack --draft ${root} makes an editable draft of it`,
      },
    };
  }
  return { ok: true, draft: { root, files: folder.files, reviewJson: read.reviewJson } };
}

/** The text on stdin, under the folder's final-newline rule (a file saved with one reads without
 * it), or why there is none. */
function stdinText(
  context: LocalContext,
  what: string,
  usage: string,
): { ok: true; text: string } | { ok: false; error: CliError } {
  const read = context.readStdin();
  if (read.ok) {
    return { ok: true, text: withoutFinalNewline(read.bytes) };
  }
  return {
    ok: false,
    error: {
      code: "textUnreadable",
      message:
        read.reason === "tty"
          ? `${what} comes on stdin and a terminal is there — ${usage}`
          : `cannot read ${what} from stdin: ${read.message}`,
    },
  };
}

/** The diff the draft pins, captured. */
function pinnedPatch(
  context: LocalContext,
  draft: Draft,
): { ok: true; patch: string; head: string } | { ok: false; error: CliError } {
  const pins = checkPins(context.env, draft.reviewJson);
  if (!pins.ok) {
    return pins;
  }
  const capture = capturePatch(context.env, draft.reviewJson.repo, pins.base, pins.head);
  return capture.ok
    ? { ok: true, patch: capture.patch, head: pins.head }
    : { ok: false, error: { code: "gitFailed", message: capture.message } };
}

/** The new files read back alone beside the draft's `review.json` — and beside `alongside`, the
 * files they belong to (a finding's body, for its evidence) — through the folder's reader. Problems
 * are kept only for the new files: what is wrong elsewhere is `check`'s to say. */
function readBack(
  draft: Draft,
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
  draft: Draft,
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

/** Writes one file of the draft. `replace` false refuses a file already there (`wx`), which also
 * holds against another writer that took the name since the folder was read. */
function writeDraftFile(
  root: string,
  path: string,
  text: string,
  replace: boolean,
): { ok: true } | { ok: false; error: CliError } {
  const file = join(root, path);
  try {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, encodeText(text), { flag: replace ? "w" : "wx" });
    return { ok: true };
  } catch (error) {
    return {
      ok: false,
      error:
        errnoCode(error) === "EEXIST"
          ? {
              code: "outExists",
              message: `${path} is already in the draft${replace ? "" : " — pass --replace to write over it"}`,
            }
          : { code: "writeFailed", message: `cannot write ${file}: ${errorMessage(error)}` },
    };
  }
}

/** The stems of the draft's findings (`030-rerun-discards-edits`), from the body files. */
function findingStems(files: ReviewFiles): string[] {
  return [...files.keys()].flatMap((path) => {
    const kind = classifyPath(path);
    return kind.kind === "finding" && kind.part === "body" ? [kind.stem] : [];
  });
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

/** The entry an id names: the whole name (`030-x`), or its prefix as a number (`030`, `30`). */
function entryById(
  names: readonly string[],
  id: string,
  what: string,
): { ok: true; name: string } | { ok: false; error: CliError } {
  const wanted = prefixNumber(id);
  const matches = names.filter(
    (name) => name === id || (/^[0-9]+$/u.test(id) && prefixNumber(name) === wanted),
  );
  const [only] = matches;
  if (matches.length === 1 && only !== undefined) {
    return { ok: true, name: only };
  }
  const known =
    names.length === 0
      ? `there are no ${what}s yet`
      : `the ${what}s are ${names.toSorted().join(", ")}`;
  return {
    ok: false,
    error: {
      code: "noSuchEntry",
      message:
        matches.length === 0
          ? `no ${what} ${id} in the draft — ${known}`
          : `${id} names more than one ${what} (${matches.join(", ")}) — name it whole`,
    },
  };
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

/** The first line of a finding's body with words on it: the claim its slug is made from, as the
 * folder writer names findings. */
function claimLine(body: string): string {
  return body.split("\n").find((line) => line.trim() !== "") ?? "";
}

const FINDING_SLUG = "finding";
const LAYER_SLUG = "layer";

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
    const opened = await openDraft(this);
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
    const stems = findingStems(draft.files);
    const slot = slotAfter(stems, null);
    if (!slot.ok) {
      writeCannotRun(this, layout, {
        code: "noRoom",
        message: `no id after ${slot.after} — rename it to a shorter number`,
      });
      return;
    }
    const stem = numberedName(
      slot.prefix,
      claimLine(body.text),
      FINDING_SLUG,
      new Set(stems.map((each) => slugOfName(each))),
    );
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
    const patch = pinnedPatch(this, draft);
    if (!patch.ok) {
      writeCannotRun(this, layout, patch.error);
      return;
    }
    const problems = gate(draft, patch.patch, { comments: read.comments, layers: [] });
    if (problems.length > 0) {
      writeRefusal(this, layout, locatedProblems(problems, folderMap(read)));
      return;
    }
    const written = writeDraftFile(draft.root, path, text, false);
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
      writeJson(this, { ok: true, file: path, id: stem.split("-")[0], at, lines }, layout);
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
      const opened = await openDraft(this);
      if (!opened.ok) {
        writeCannotRun(this, layout, opened.error);
        return;
      }
      const { draft } = opened;
      const found = entryById(findingStems(draft.files), id, "finding");
      if (!found.ok) {
        writeCannotRun(this, layout, found.error);
        return;
      }
      const path = `${FINDINGS_DIR}/${found.name}.${part}.md`;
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
      const bodyPath = `${FINDINGS_DIR}/${found.name}.md`;
      const read = readBack(draft, new Map([[path, file]]), [bodyPath]);
      // A read refused only for the finding's own body leaves no problem here: `check` names why,
      // and the evidence or postable is still the author's to write.
      if (!read.ok && read.problems.length > 0) {
        writeRefusal(this, layout, read.problems.map(locatedFileProblem));
        return;
      }
      if (part === "postable" && read.ok) {
        const patch = pinnedPatch(this, draft);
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
      const written = writeDraftFile(draft.root, path, file, replace);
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
      "(exit 1) with the nearest place that would, and nothing is written. --describe reads the",
      "description from stdin; rvw check gates its tags against the rest of the draft.",
    ].join("\n"),
    customUsage: [
      "'The registry' src/lib/product.sh:1-161 config.example.md",
      "'Callers' --after 010 --summary 'Who reads it now' 'src/a.ts:40-52 | the one caller'",
      "'Lockfile' bun.lock --describe < lockfile.md",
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
    const opened = await openDraft(this);
    if (!opened.ok) {
      writeCannotRun(this, layout, opened.error);
      return;
    }
    const { draft } = opened;
    const names = topLayerNames(draft.files);
    let after: string | null = null;
    if (flags.after !== undefined) {
      const found = entryById(names, flags.after, "layer");
      if (!found.ok) {
        writeCannotRun(this, layout, found.error);
        return;
      }
      after = found.name;
    }
    const slot = slotAfter(names, after);
    if (!slot.ok) {
      writeCannotRun(this, layout, {
        code: "noRoom",
        message:
          slot.next === ""
            ? `no id after ${slot.after} — rename it to a shorter number`
            : `no id between ${slot.after} and ${slot.next} — rvw add does not renumber; rename one of them (git mv keeps it a rename) and try again`,
      });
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
      ]) + rangesYaml(ranges),
      description,
    );
    const read = readBack(draft, new Map([[path, text]]));
    if (!read.ok) {
      writeRefusal(this, layout, read.problems.map(locatedFileProblem));
      return;
    }
    const patch = pinnedPatch(this, draft);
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
    const written = writeDraftFile(draft.root, path, text, false);
    if (!written.ok) {
      writeCannotRun(this, layout, written.error);
      return;
    }
    if (layout === null) {
      this.process.stdout.write(`${path}: ${ranges.length} range(s), each places\n`);
    } else {
      writeJson(
        this,
        { ok: true, file: path, id: stem.split("-")[0], ranges: ranges.length },
        layout,
      );
    }
    this.process.exitCode = EXIT_READY;
  },
});

export const addRoutes = buildRouteMap<"finding" | "evidence" | "postable" | "layer", LocalContext>(
  {
    routes: {
      finding: findingCommand,
      evidence: siblingCommand("evidence"),
      postable: siblingCommand("postable"),
      layer: layerCommand,
    },
    docs: {
      brief:
        "Write one file of the draft, checked first: a finding, its evidence or postable, a layer",
      fullDescription: [
        "Each verb writes one file in the draft at .rvw/review/ after reading it back through the",
        "folder's own reader and placing what it says against the diff the draft pins. A refusal",
        "(exit 1) prints each problem where it would sit, with the nearest place that would place,",
        "and writes nothing. Texts come on stdin, one per call.",
      ].join("\n"),
    },
  },
);
