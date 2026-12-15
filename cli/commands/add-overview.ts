import { buildCommand } from "@stricli/core";
import { ReviewVerdict } from "../../src/shared/review";
import { yamlLines } from "../../src/shared/review-files/front-matter";
import { REVIEW_MD } from "../../src/shared/review-files/names";
import { encodeText, markdownFile } from "../../src/shared/review-files/text";
import {
  cannotRun,
  draftHere,
  JSON_FLAGS,
  pipedText,
  readBack,
  writeFailed,
  type Failed,
} from "../add-write";
import { EXIT_READY, type LocalContext } from "../context";
import type { OpenedDraft } from "../draft";
import { writeDraftFile } from "../draft-write";
import { jsonLayout, writeJson, type CliError, type JsonFlags } from "../errors";
import { locatedFileProblem, type LocatedProblem } from "../located";
import { existingOverview, overviewKeyProblems, type ExistingOverview } from "../overview-text";

const NONE = "none";

const VERDICT_VALUES = [...ReviewVerdict.options, NONE] as const;

type OverviewFlags = JsonFlags & {
  readonly title?: string;
  readonly verdict?: (typeof VERDICT_VALUES)[number];
  readonly because?: string;
  readonly about?: string;
  readonly replace?: boolean;
};

type OverviewBody = "written" | "kept" | "none";

type Authored = Extract<ExistingOverview, { kind: "authored" }>;

type OverviewWritten = {
  readonly ok: true;
  readonly replaced: boolean;
  readonly body: OverviewBody;
};

const OVERVIEW_BODY_LINE: { readonly [B in OverviewBody]: string } = {
  written: "title and body written",
  kept: "title written, body kept",
  none: "title written; no body yet — pipe one with rvw add overview --replace < overview.md",
};

function keptKey(given: string | undefined, kept: string | undefined): string | undefined {
  return given === NONE ? undefined : (given ?? kept);
}

function overviewTitle(input: string): string {
  if (/[\r\n]/u.test(input)) {
    throw new Error("a title is one line — it holds a line break");
  }
  return input;
}

export const overviewCommand = buildCommand<OverviewFlags, [], LocalContext>({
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
    const written = await addOverview(this, flags);
    if (!written.ok) {
      writeFailed(this, layout, written);
      return;
    }
    if (layout === null) {
      this.process.stdout.write(`${REVIEW_MD}: ${OVERVIEW_BODY_LINE[written.body]}\n`);
    } else {
      const { replaced, body } = written;
      writeJson(this, { ok: true, file: REVIEW_MD, replaced, body }, layout);
    }
    this.process.exitCode = EXIT_READY;
  },
});

function refusedOverwrite(existing: ExistingOverview, replace: boolean): CliError | null {
  if (replace) {
    return null;
  }
  switch (existing.kind) {
    case "authored":
      return {
        code: "outExists",
        message: `${REVIEW_MD} already holds an overview — pass --replace to write over it (its body and keys are kept unless new ones are given)`,
      };
    case "unreadable":
      return {
        code: "outExists",
        message: `${REVIEW_MD} is in the draft and does not read — rvw check says why; pass --replace to write over it`,
      };
    case "none":
    case "placeholder":
      return null;
  }
}

async function addOverview(
  context: LocalContext,
  flags: OverviewFlags,
): Promise<OverviewWritten | Failed> {
  const opened = await draftHere(context);
  if (!opened.ok) {
    return opened;
  }
  const { draft } = opened;
  const existing = existingOverview(draft.files);
  const refused = refusedOverwrite(existing, flags.replace === true);
  if (refused !== null) {
    return cannotRun(refused);
  }
  const kept = existing.kind === "authored" ? existing : null;
  const title = flags.title ?? kept?.title;
  if (title === undefined) {
    return cannotRun({
      code: "flagConflict",
      message: "no title to write — pass --title 'The change in one line'",
    });
  }
  const stdin = pipedText(context, "the overview's body");
  if (!stdin.ok) {
    return stdin;
  }
  const body = stdin.piped ?? kept?.body ?? "";
  const text = overviewText(flags, { title, body, kept });
  const problems = overviewProblems(draft, text);
  if (problems.length > 0) {
    return { ok: false, refused: problems };
  }
  const written = writeDraftFile(draft.root, REVIEW_MD, encodeText(text), existing.kind !== "none");
  if (!written.ok) {
    return written;
  }
  return {
    ok: true,
    replaced: existing.kind === "authored" || existing.kind === "unreadable",
    body: bodySource(stdin.piped, body),
  };
}

function bodySource(piped: string | null, body: string): OverviewBody {
  if (piped !== null) {
    return "written";
  }
  return body === "" ? "none" : "kept";
}

type OverviewParts = {
  readonly title: string;
  readonly body: string;
  readonly kept: Authored | null;
};

function overviewText(flags: OverviewFlags, { title, body, kept }: OverviewParts): string {
  return markdownFile(
    yamlLines([
      ["title", title],
      ["verdict", keptKey(flags.verdict, kept?.verdict)],
      ["because", keptKey(flags.because, kept?.because)],
      ["about", keptKey(flags.about, kept?.about)],
    ]),
    body === "" ? undefined : body,
  );
}

function overviewProblems(draft: OpenedDraft, text: string): LocatedProblem[] {
  const back = readBack(draft, new Map([[REVIEW_MD, text]]));
  const readProblems = back.ok
    ? []
    : back.problems
        .filter((problem) => !(problem.kind === "emptyText" && problem.field === "overview body"))
        .map((problem) => locatedFileProblem(problem));
  return [...readProblems, ...overviewKeyProblems(new Map([[REVIEW_MD, encodeText(text)]]))];
}
