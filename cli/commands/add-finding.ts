import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { buildCommand } from "@stricli/core";
import { ANALYSIS_CACHE_KEY, filesByAnchorPath, parsePatch } from "../../src/shared/diff/patch";
import { errorMessage } from "../../src/shared/errors";
import { placeSpelling } from "../../src/shared/markdown";
import { ReviewComment, type AnchorSpan } from "../../src/shared/review";
import { yamlLines } from "../../src/shared/review-files/front-matter";
import {
  appendedNames,
  FINDING_SLUG,
  findingNameText,
  findingStems,
  FINDINGS_DIR,
  namePrefix,
} from "../../src/shared/review-files/names";
import {
  encodeText,
  markdownFile,
  wholeTextFile,
  withoutFinalNewline,
} from "../../src/shared/review-files/text";
import { hunkLines } from "../../src/tools/review-coverage";
import {
  cannotRun,
  draftHere,
  JSON_FLAGS,
  noRoomAfter,
  noText,
  overwrite,
  pipedText,
  readBack,
  textOf,
  writeFailed,
  writeGate,
  type CannotRun,
  type Failed,
} from "../add-write";
import { EXIT_READY, type LocalContext } from "../context";
import type { OpenedDraft } from "../draft";
import { pinnedPatch } from "../draft-pins";
import { writeNewDraftFiles } from "../draft-write";
import { draftEntryById } from "../entry-id";
import { jsonLayout, writeJson, type JsonFlags, type JsonLayout } from "../errors";
import { NO_CARDS, rewriteCards } from "../finding-tags";
import { folderMapOf, locatedFileProblem, locatedProblems } from "../located";

type FindingFlags = JsonFlags & {
  readonly severity?: ReviewComment["severity"];
  readonly tag?: string;
  readonly evidence?: string;
  readonly postable?: string;
  readonly replace?: string;
};

const SEVERITIES = ReviewComment.shape.severity.unwrap().options;

const SIBLING_PARTS = ["evidence", "postable"] as const;

type SiblingPart = (typeof SIBLING_PARTS)[number];

type Replaced = { readonly stem: string; readonly comment: ReviewComment | null };

type LandedLine = { readonly line: number; readonly text: string };

type FindingWritten = {
  readonly ok: true;
  readonly path: string;
  readonly stem: string;
  readonly at: string;
  readonly lines: readonly LandedLine[];
  readonly siblings: readonly string[];
  readonly replaced: boolean;
  readonly was: ReviewComment | null;
  readonly rewrote: readonly string[];
};

type Step<T> = { ok: true; value: T } | CannotRun;

export const findingCommand = buildCommand<FindingFlags, [string], LocalContext>({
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
    const written = await addFinding(this, flags, place);
    if (!written.ok) {
      writeFailed(this, layout, written);
      return;
    }
    reportFinding(this, layout, written);
    this.process.exitCode = EXIT_READY;
  },
});

type Target = {
  readonly draft: OpenedDraft;
  readonly stem: string;
  readonly body: string;
  readonly replaced: boolean;
  readonly was: ReviewComment | null;
};

async function findingTarget(
  context: LocalContext,
  flags: FindingFlags,
  place: string,
): Promise<Step<Target>> {
  const opened = await draftHere(context);
  if (!opened.ok) {
    return opened;
  }
  const { draft } = opened;
  const replaced = replacedFinding(draft, flags.replace);
  if (!replaced.ok) {
    return replaced;
  }
  const was = replaced.value?.comment ?? null;
  const body = findingBody(context, place, was?.body);
  if (!body.ok) {
    return body;
  }
  const stem = replaced.value?.stem ?? newStem(draft, body.value);
  if (typeof stem !== "string") {
    return stem;
  }
  const value = { draft, stem, body: body.value, replaced: replaced.value !== null, was };
  return { ok: true, value };
}

async function addFinding(
  context: LocalContext,
  flags: FindingFlags,
  place: string,
): Promise<FindingWritten | Failed> {
  const target = await findingTarget(context, flags, place);
  if (!target.ok) {
    return target;
  }
  const { draft, stem, body, replaced, was } = target.value;
  const path = `${FINDINGS_DIR}/${stem}.md`;
  const fields = { severity: flags.severity ?? was?.severity, tag: flags.tag ?? was?.tag };
  const added = findingFiles(context, flags, { stem, place, body, ...fields });
  if (!added.ok) {
    return added;
  }
  const placed = await placeFinding(context.env, draft, added.value);
  if (!placed.ok) {
    return placed;
  }
  const encoded = new Map([...added.value].map(([name, file]) => [name, encodeText(file)]));
  const written = replaced
    ? overwrite(draft.root, encoded)
    : writeNewDraftFiles(draft.root, encoded);
  if (!written.ok) {
    return written;
  }
  const { comment, patch } = placed.value;
  const at = comment === undefined ? place : placeSpelling(comment);
  const cards = was === null ? NO_CARDS : rewriteCards(draft, was, at);
  if (!cards.ok) {
    return cards;
  }
  return {
    ok: true,
    path,
    stem,
    at,
    lines: comment === undefined ? [] : landedLines(patch, comment),
    siblings: [...added.value.keys()].filter((name) => name !== path),
    replaced,
    was,
    rewrote: cards.value,
  };
}

function replacedFinding(draft: OpenedDraft, id: string | undefined): Step<Replaced | null> {
  if (id === undefined) {
    return { ok: true, value: null };
  }
  const found = draftEntryById(findingStems(draft.files.keys()), id, "finding");
  if (!found.ok) {
    return found;
  }
  return { ok: true, value: { stem: found.entry, comment: existingFinding(draft, found.entry) } };
}

function existingFinding(draft: OpenedDraft, stem: string): ReviewComment | null {
  const path = `${FINDINGS_DIR}/${stem}.md`;
  const bytes = draft.files.get(path);
  if (bytes === undefined) {
    return null;
  }
  const read = readBack(draft, new Map([[path, textOf(bytes)]]));
  return read.ok ? (read.comments[0] ?? null) : null;
}

function findingBody(context: LocalContext, place: string, kept: string | undefined): Step<string> {
  const stdin = pipedText(context, "the finding's body");
  if (!stdin.ok) {
    return stdin;
  }
  const body = stdin.piped ?? kept;
  if (body === undefined) {
    return cannotRun({
      code: "textUnreadable",
      message: noText(stdin.read, "the finding's body", `rvw add finding ${place} < body.md`),
    });
  }
  return { ok: true, value: body };
}

function newStem(draft: OpenedDraft, body: string): string | CannotRun {
  const named = appendedNames(
    findingStems(draft.files.keys()),
    [findingNameText(body)],
    FINDING_SLUG,
  );
  const [stem] = named.ok ? named.names : [];
  return stem ?? cannotRun(noRoomAfter(named.ok ? "" : named.after));
}

type FindingText = {
  readonly stem: string;
  readonly place: string;
  readonly body: string;
  readonly severity: string | undefined;
  readonly tag: string | undefined;
};

function findingFiles(
  context: LocalContext,
  flags: FindingFlags,
  finding: FindingText,
): Step<Map<string, string>> {
  const text = markdownFile(
    yamlLines([
      ["at", finding.place],
      ["severity", finding.severity],
      ["tag", finding.tag],
    ]),
    finding.body,
  );
  const added = new Map([[`${FINDINGS_DIR}/${finding.stem}.md`, text]]);
  for (const part of SIBLING_PARTS) {
    const given = flags[part];
    if (given === undefined) {
      continue;
    }
    const sibling = siblingFile(context, part, given);
    if (!sibling.ok) {
      return sibling;
    }
    added.set(`${FINDINGS_DIR}/${finding.stem}.${part}.md`, sibling.value);
  }
  return { ok: true, value: added };
}

function siblingFile(context: LocalContext, part: SiblingPart, given: string): Step<string> {
  const path = resolve(context.cwd, given);
  try {
    const text = withoutFinalNewline(readFileSync(path, "utf8"));
    if (text === "") {
      return cannotRun({ code: "textUnreadable", message: `--${part} ${given} is empty` });
    }
    return { ok: true, value: wholeTextFile(text) };
  } catch (error) {
    return cannotRun({
      code: "textUnreadable",
      message: `cannot read --${part} ${given}: ${errorMessage(error)}`,
    });
  }
}

type Placed = { readonly comment: ReviewComment | undefined; readonly patch: string };

async function placeFinding(
  env: NodeJS.ProcessEnv,
  draft: OpenedDraft,
  added: ReadonlyMap<string, string>,
): Promise<{ ok: true; value: Placed } | Failed> {
  const read = readBack(draft, added);
  if (!read.ok) {
    return { ok: false, refused: read.problems.map(locatedFileProblem) };
  }
  const patch = pinnedPatch(env, draft.reviewJson);
  if (!patch.ok) {
    return patch;
  }
  const gated = await writeGate(env, draft, patch, { comments: read.comments, layers: [] });
  if (!gated.ok) {
    return gated;
  }
  if (gated.kind === "refused") {
    return {
      ok: false,
      refused: locatedProblems(gated.problems, folderMapOf(read.locations, read)),
    };
  }
  return { ok: true, value: { comment: read.comments[0], patch: patch.patch } };
}

function landedLines(patch: string, anchor: AnchorSpan): LandedLine[] {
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

function reportFinding(
  context: LocalContext,
  layout: JsonLayout | null,
  written: FindingWritten,
): void {
  const { path, at, lines, siblings, replaced, was, rewrote } = written;
  if (layout !== null) {
    const json = { ok: true, file: path, id: namePrefix(written.stem), at, lines, siblings };
    writeJson(context, { ...json, replaced, rewrote }, layout);
    return;
  }
  const width = String(lines.at(-1)?.line ?? 0).length;
  const out = [
    `${path}: ${at}`,
    ...lines.map(({ line, text }) => `  ${String(line).padStart(width)} │ ${text}`),
    ...siblings,
  ];
  context.process.stdout.write(out.map((line) => `${line}\n`).join(""));
  if (rewrote.length > 0 && was !== null) {
    context.process.stderr.write(
      `rewrote <Finding at='${placeSpelling(was)}'> to at='${at}' in ${rewrote.join(", ")}\n`,
    );
  }
}
