import type { PullRequest } from "../src/shared/pull-request";
import type { ReviewArtifact } from "../src/shared/review";
import { reviewFromFiles } from "../src/shared/review-files/read";
import { filesOfArtifact } from "../src/shared/review-files/write";
import type { ReviewKind } from "../src/shared/review-kind";
import type { emitReviewArtifact } from "../src/tools/review-emit";
import { describeProblem } from "../src/tools/review-problem-text";
import type { ValidationProblem, ValidationWarning } from "../src/tools/review-problems";
import { overviewWordsOf } from "../src/tools/review-words";
import type { LocalContext } from "./context";
import { diagramPreviewText, writeDiagramPreviews, type DiagramPreviewsOutcome } from "./diagrams";
import { stampEmitted } from "./draft-stamp";
import { prepareDraft, type Prepared } from "./draft-source";
import { outPathFor, outputOf } from "./emit-output";
import type { CliError, JsonFlags } from "./errors";
import { gateDraft } from "./gate";
import { capturePatch } from "./git";
import { launchReviewer } from "./launch";
import { locatedFileProblem, locatedProblems, type LocatedProblem } from "./located";
import { outInsideReview } from "./out-path";
import { readPullRequestArg, resolvePullRequest } from "./pull-request";
import { writeSealed } from "./review-write";

export type EmitFlags = JsonFlags & {
  readonly repo?: string;
  readonly draft?: string;
  readonly out?: string;
  readonly format?: ReviewKind;
  readonly zip?: boolean;
  readonly open: boolean;
  readonly embedPatch?: boolean;
  readonly pr?: string;
  readonly dryRun?: boolean;
  readonly diagrams?: string;
};

export type PreviewText = { readonly stdout: string[]; readonly stderr: string[] };

export type Refusal = {
  readonly label: string;
  readonly dryRun: boolean;
  readonly problems: readonly ValidationProblem[];
  readonly located: readonly LocatedProblem[];
  readonly overviewWords: number | null;
  readonly diagrams: DiagramPreviewsOutcome | null;
  readonly previews: PreviewText | null;
};

export type EmitWritten = {
  readonly prepared: Prepared;
  readonly artifact: ReviewArtifact;
  readonly warnings: readonly ValidationWarning[];
  readonly patch: string;
  readonly out: string | null;
  readonly kind: ReviewKind;
  readonly dryRun: boolean;
  readonly opened: boolean;
  readonly embedded: boolean;
  readonly pr: PullRequest | null;
  readonly overviewWords: number;
  readonly diagrams: DiagramPreviewsOutcome | null;
};

type Emitted =
  | { readonly kind: "cannotRun"; readonly error: CliError }
  | { readonly kind: "refused"; readonly refusal: Refusal }
  | { readonly kind: "written"; readonly written: EmitWritten };

type Gate =
  | {
      readonly kind: "gated";
      readonly result: ReturnType<typeof emitReviewArtifact>;
      readonly patch: string;
    }
  | { readonly kind: "cannotRun"; readonly error: CliError };

type Ready = {
  readonly prepared: Prepared;
  readonly kind: ReviewKind;
  readonly pr: PullRequest | null;
};

type Started =
  | { readonly kind: "ready"; readonly ready: Ready }
  | Exclude<Emitted, { kind: "written" }>;

function cannotRun(error: CliError): { readonly kind: "cannotRun"; readonly error: CliError } {
  return { kind: "cannotRun", error };
}

async function startEmit(
  context: LocalContext,
  flags: EmitFlags,
  draftPath: string | undefined,
): Promise<Started> {
  const output = outputOf(flags);
  if (!output.ok) {
    return cannotRun(output.error);
  }
  const prArg = flags.pr === undefined ? null : readPullRequestArg(flags.pr);
  if (prArg !== null && !prArg.ok) {
    return cannotRun(prArg.error);
  }
  const preparation = await prepareDraft(context, flags, draftPath);
  if (preparation.kind === "cannotRun") {
    return preparation;
  }
  if (preparation.kind === "refused") {
    const { label, located } = preparation;
    const dryRun = flags.dryRun === true;
    const refusal = { label, dryRun, problems: [], located, overviewWords: null };
    return { kind: "refused", refusal: { ...refusal, diagrams: null, previews: null } };
  }
  const { prepared } = preparation;
  const resolved =
    prArg === null ? null : resolvePullRequest(context.env, prepared.repoPath, prArg.arg);
  if (resolved !== null && !resolved.ok) {
    return cannotRun(resolved.error);
  }
  const pr = resolved === null ? prepared.pr : resolved.pr;
  return { kind: "ready", ready: { prepared, kind: output.kind, pr } };
}

async function emitReviewGate(
  context: LocalContext,
  flags: EmitFlags,
  ready: Ready,
): Promise<Gate> {
  const { prepared, pr } = ready;
  const capture = capturePatch(context.env, prepared.repoPath, prepared.baseSha, prepared.headSha);
  if (!capture.ok) {
    return cannotRun({ code: "gitFailed", message: capture.message });
  }
  const { overview, comments, layers } = prepared;
  const gated = await gateDraft(
    context.env,
    { repo: prepared.repoPath, head: prepared.headSha, diagramProse: [overview, layers] },
    {
      repo: prepared.repoPath,
      base: prepared.base,
      head: prepared.head,
      reviewedHead: prepared.headSha,
      ...(pr === null ? {} : { pr }),
      patch: capture.patch,
      embedPatch: flags.embedPatch === true,
      comments,
      layers,
      overview,
    },
  );
  if (!gated.ok) {
    return cannotRun(gated.error);
  }
  return { kind: "gated", result: gated.value, patch: capture.patch };
}

export function previewsOf(
  diagrams: DiagramPreviewsOutcome | null,
  saidElsewhere: readonly string[],
): PreviewText | null {
  return diagrams === null ? null : diagramPreviewText(diagrams, new Set(saidElsewhere));
}

export async function emitDraft(
  context: LocalContext,
  flags: EmitFlags,
  draftPath: string | undefined,
): Promise<Emitted> {
  const started = await startEmit(context, flags, draftPath);
  if (started.kind !== "ready") {
    return started;
  }
  const { ready } = started;
  const gate = await emitReviewGate(context, flags, ready);
  if (gate.kind === "cannotRun") {
    return gate;
  }
  const { prepared } = ready;
  const dryRun = flags.dryRun === true;
  const overviewWords = overviewWordsOf({ overview: prepared.overview });
  const diagrams =
    flags.diagrams === undefined
      ? null
      : writeDiagramPreviews(context.cwd, flags.diagrams, {
          overview: prepared.overview,
          layers: prepared.layers,
        });
  const label = `draft ${prepared.draft}`;
  const { result } = gate;
  if (!result.ok) {
    const { problems } = result;
    const located = locatedProblems(problems, prepared.map);
    const previews = previewsOf(
      diagrams,
      problems.map((problem) => describeProblem(problem)),
    );
    const refusal = { label, dryRun, problems, located, overviewWords, diagrams, previews };
    return { kind: "refused", refusal };
  }
  const files = filesOfArtifact(result.artifact);
  const readBack = reviewFromFiles(files, "strict");
  if (!readBack.ok) {
    const located = readBack.problems.map(locatedFileProblem);
    const refusal = { label, dryRun, problems: [], located, overviewWords, diagrams };
    return { kind: "refused", refusal: { ...refusal, previews: null } };
  }
  const placed = { ...ready, result, files, patch: gate.patch, dryRun };
  const out = await writeOut(context, flags, placed);
  if (out.kind === "cannotRun") {
    return out;
  }
  // The review exists from here on; nothing below may change the exit code.
  const opened = out.path !== null && flags.open && openWritten(context, out.path);
  return {
    kind: "written",
    written: {
      prepared,
      artifact: result.artifact,
      warnings: result.warnings,
      patch: gate.patch,
      out: out.path,
      kind: ready.kind,
      dryRun,
      opened,
      embedded: flags.embedPatch === true && gate.patch.length > 0,
      pr: ready.pr,
      overviewWords: overviewWords ?? 0,
      diagrams,
    },
  };
}

type Placed = Ready & {
  readonly files: ReturnType<typeof filesOfArtifact>;
  readonly dryRun: boolean;
};

type Out =
  | { readonly kind: "out"; readonly path: string | null }
  | { kind: "cannotRun"; error: CliError };

async function writeOut(context: LocalContext, flags: EmitFlags, placed: Placed): Promise<Out> {
  const { prepared, kind } = placed;
  const target = outPathFor(context, { out: flags.out, range: prepared, stamp: Date.now(), kind });
  const inside = outInsideReview(target);
  if (inside !== null) {
    return { kind: "cannotRun", error: inside };
  }
  if (placed.dryRun) {
    return { kind: "out", path: null };
  }
  const written = await writeSealed(target, kind, placed.files);
  if (!written.ok) {
    return { kind: "cannotRun", error: written.error };
  }
  const stamped = stampEmitted(prepared.draft, prepared.draftFiles, target);
  if (!stamped.ok) {
    context.process.stderr.write(
      `${stamped.error.message} — the review is written; rvw init will refuse this draft until it is removed\n`,
    );
  }
  return { kind: "out", path: target };
}

function openWritten(context: LocalContext, out: string): boolean {
  const launched = launchReviewer(context.platform, out, null, true);
  if (!launched.ok) {
    context.process.stderr.write(`${launched.message}\n`);
    context.process.stderr.write(`the review is written — retry with: rvw open ${out}\n`);
  }
  return launched.ok;
}
