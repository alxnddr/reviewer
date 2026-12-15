import { EXIT_CANNOT_RUN, type LocalContext } from "./context";

export type CliErrorCode =
  | "badRef"
  | "noBase"
  | "gitFailed"
  | "flagConflict"
  | "fileNotInDiff"
  | "placeNotInDiff"
  | "badPullRequest"
  | "badArtifactPath"
  | "artifactUnreadable"
  | "noDraft"
  | "draftExists"
  | "pinMoved"
  | "outExists"
  | "noSuchFinding"
  | "sharedFindingId"
  | "noReviewedHead"
  | "writeFailed"
  | "notInstalled"
  | "noSuchSkill"
  | "skillsUnreadable"
  | "noSuchComponent"
  | "textUnreadable"
  | "noSuchEntry"
  | "noRoom"
  | "diagramCheckUnavailable"
  | "internal";

export type CliError = { readonly code: CliErrorCode; readonly message: string };

export type CliErrorEnvelope = { readonly ok: false; readonly error: CliError };

export type JsonLayout = "compact" | "pretty";

export type JsonFlags = { readonly json?: boolean; readonly pretty?: boolean };

export const PRETTY_FLAG = {
  kind: "boolean",
  brief: "Indent the JSON document for a human to read (implies --json)",
  optional: true,
} as const;

export function jsonLayout(flags: JsonFlags): JsonLayout | null {
  if (flags.pretty === true) {
    return "pretty";
  }
  return flags.json === true ? "compact" : null;
}

export function writeJson(context: LocalContext, value: unknown, layout: JsonLayout): void {
  const text = layout === "pretty" ? JSON.stringify(value, null, 2) : JSON.stringify(value);
  context.process.stdout.write(`${text}\n`);
}

export function writeCannotRun(
  context: LocalContext,
  layout: JsonLayout | null,
  error: CliError,
): void {
  if (layout === null) {
    context.process.stderr.write(`${error.message}\n`);
  } else {
    const envelope: CliErrorEnvelope = { ok: false, error };
    writeJson(context, envelope, layout);
  }
  context.process.exitCode = EXIT_CANNOT_RUN;
}
