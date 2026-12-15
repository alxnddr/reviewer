import { buildCommand } from "@stricli/core";
import { findingStems, FINDINGS_DIR } from "../../src/shared/review-files/names";
import { encodeText, wholeTextFile } from "../../src/shared/review-files/text";
import {
  cannotRun,
  DONE,
  draftHere,
  JSON_FLAGS,
  readBack,
  stdinText,
  writeFailed,
  writeGate,
  type Done,
  type Failed,
} from "../add-write";
import { EXIT_READY, type LocalContext } from "../context";
import type { OpenedDraft } from "../draft";
import { pinnedPatch } from "../draft-pins";
import { writeDraftFile } from "../draft-write";
import { draftEntryById } from "../entry-id";
import { jsonLayout, writeJson, type JsonFlags } from "../errors";
import { folderMapOf, locatedFileProblem, locatedProblems } from "../located";

type SiblingFlags = JsonFlags & { readonly replace?: boolean };

type Part = "evidence" | "postable";

const PART_WORDS: { readonly [P in Part]: { brief: string; text: string; refused: string } } = {
  evidence: {
    brief: "Write a finding's evidence (verbatim tool output) from stdin",
    text: ", kept verbatim",
    refused: "",
  },
  postable: {
    brief: "Write a finding's postable (the comment as posted to the PR's author) from stdin",
    text: "; every reference in it is checked as rvw check checks it",
    refused: ", a reference that does not resolve",
  },
};

function siblingDocs(part: Part) {
  const words = PART_WORDS[part];
  const file = part === "evidence" ? "out.txt" : "author.md";
  return {
    brief: words.brief,
    fullDescription: [
      `Writes findings/NNN-slug.${part}.md beside the finding the id names (030, or its whole`,
      `name), with stdin as its text${words.text}.`,
      "An existing one is refused unless --replace. Exit 1 when the text is refused (empty, a",
      `carriage return${words.refused}), nothing written; 2 when`,
      "there is no draft, no finding has the id, or stdin is a terminal.",
    ].join("\n"),
    customUsage: [`030 < ${file}`, `030-rerun-discards-edits --replace < ${file}`],
  };
}

export function siblingCommand(part: Part) {
  return buildCommand<SiblingFlags, [string], LocalContext>({
    docs: siblingDocs(part),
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
      const written = await addSibling(this, { part, id, replace: flags.replace === true });
      if (!written.ok) {
        writeFailed(this, layout, written);
        return;
      }
      if (layout === null) {
        this.process.stdout.write(`${written.path}\n`);
      } else {
        writeJson(this, { ok: true, file: written.path, replaced: written.replaced }, layout);
      }
      this.process.exitCode = EXIT_READY;
    },
  });
}

type SiblingAsk = { readonly part: Part; readonly id: string; readonly replace: boolean };

type SiblingWritten = { readonly ok: true; readonly path: string; readonly replaced: boolean };

async function addSibling(
  context: LocalContext,
  { part, id, replace }: SiblingAsk,
): Promise<SiblingWritten | Failed> {
  const opened = await draftHere(context);
  if (!opened.ok) {
    return opened;
  }
  const { draft } = opened;
  const found = draftEntryById(findingStems(draft.files.keys()), id, "finding");
  if (!found.ok) {
    return found;
  }
  const path = `${FINDINGS_DIR}/${found.entry}.${part}.md`;
  const existed = draft.files.has(path);
  if (!replace && existed) {
    return cannotRun({
      code: "outExists",
      message: `${path} is already in the draft — pass --replace to write over it`,
    });
  }
  const text = stdinText(context, `the finding's ${part}`, `rvw add ${part} ${id} < file`);
  if (!text.ok) {
    return text;
  }
  const file = wholeTextFile(text.text);
  const checked = await checkSibling(context.env, draft, {
    path,
    file,
    bodyPath: `${FINDINGS_DIR}/${found.entry}.md`,
    postable: part === "postable",
  });
  if (!checked.ok) {
    return checked;
  }
  const written = writeDraftFile(draft.root, path, encodeText(file), replace);
  return written.ok ? { ok: true, path, replaced: replace && existed } : written;
}

type SiblingFile = {
  readonly path: string;
  readonly file: string;
  readonly bodyPath: string;
  readonly postable: boolean;
};

async function checkSibling(
  env: NodeJS.ProcessEnv,
  draft: OpenedDraft,
  sibling: SiblingFile,
): Promise<Done | Failed> {
  const read = readBack(draft, new Map([[sibling.path, sibling.file]]), [sibling.bodyPath]);
  if (!read.ok && read.problems.length > 0) {
    return { ok: false, refused: read.problems.map(locatedFileProblem) };
  }
  if (!sibling.postable || !read.ok) {
    return DONE;
  }
  const patch = pinnedPatch(env, draft.reviewJson);
  if (!patch.ok) {
    return patch;
  }
  const gated = await writeGate(env, draft, patch, { comments: read.comments, layers: [] });
  if (!gated.ok) {
    return gated;
  }
  const about = (gated.kind === "refused" ? gated.problems : []).filter(
    (problem) => "site" in problem && problem.site.at === "comment",
  );
  if (about.length > 0) {
    return { ok: false, refused: locatedProblems(about, folderMapOf(read.locations, read)) };
  }
  return DONE;
}
