import { constants as fsConstants } from "node:fs";
import { access, open, stat, type FileHandle } from "node:fs/promises";
import { ShellMeaning, type CommandCheck } from "../../shared/agent-command-ipc";
import { lookUp, searchesPath, type ExecAnswer } from "./program-lookup";
import { unsafePathEntries } from "./run-output";

const SHEBANG_READ = 512;

export type CheckOutput = { path: string; shellMeaning: ShellMeaning | null };

export function checkOutputOf(stdout: string): CheckOutput | null {
  const third = stdout.lastIndexOf("\u0000");
  const second = third <= 0 ? -1 : stdout.lastIndexOf("\u0000", third - 1);
  const first = second <= 0 ? -1 : stdout.lastIndexOf("\u0000", second - 1);
  if (first === -1) {
    return null;
  }
  const meaning = ShellMeaning.safeParse(stdout.slice(second + 1, third));
  return {
    path: stdout.slice(first + 1, second),
    shellMeaning: meaning.success ? meaning.data : null,
  };
}

async function fileAnswer(path: string): Promise<ExecAnswer> {
  let isFile: boolean;
  try {
    const info = await stat(path);
    if (info.isDirectory()) {
      return { kind: "cannotStart", why: "folder" };
    }
    isFile = info.isFile();
  } catch {
    return { kind: "absent" };
  }
  try {
    await access(path, fsConstants.X_OK);
  } catch {
    return { kind: "cannotStart", why: "notExecutable" };
  }
  return isFile ? { kind: "starts" } : { kind: "cannotStart", why: "notExecutable" };
}

async function interpreterOf(path: string): Promise<string | null> {
  let handle: FileHandle | null = null;
  try {
    handle = await open(path, fsConstants.O_RDONLY);
    const buffer = Buffer.alloc(SHEBANG_READ);
    const { bytesRead } = await handle.read(buffer, 0, SHEBANG_READ, 0);
    const head = buffer.subarray(0, bytesRead).toString("latin1");
    if (!head.startsWith("#!")) {
      return null;
    }
    const line = head.slice(2).split("\n")[0] ?? "";
    const interpreter = line.replace(/^[ \t]+/u, "").split(/[ \t]/u)[0] ?? "";
    return interpreter === "" ? null : interpreter;
  } catch {
    return null;
  } finally {
    await handle?.close();
  }
}

export async function execAnswer(candidate: string): Promise<ExecAnswer> {
  const own = await fileAnswer(candidate);
  const interpreter = own.kind === "starts" ? await interpreterOf(candidate) : null;
  if (interpreter === null) {
    return own;
  }
  const runs = await fileAnswer(interpreter);
  switch (runs.kind) {
    case "starts":
      return runs;
    case "absent":
      return { kind: "cannotStart", why: "interpreterMissing" };
    case "cannotStart":
      return { kind: "cannotStart", why: "interpreterUnusable" };
  }
}

export type CheckRequest = { program: string; expanded: string };

export async function checkFrom(
  { program, expanded }: CheckRequest,
  output: CheckOutput,
  answer: (candidate: string) => Promise<ExecAnswer>,
): Promise<CommandCheck> {
  const [first, ...rest] = unsafePathEntries(output.path, null);
  if (first !== undefined) {
    return { kind: "unsafePath", program, entries: [first, ...rest] };
  }
  const searched = searchesPath(expanded);
  const shellMeaning = searched ? output.shellMeaning : null;
  const lookup = await lookUp(expanded, output.path, answer);
  switch (lookup.kind) {
    case "found":
      return { kind: "found", program, path: lookup.path, shellMeaning };
    case "notFound":
      return { kind: "notFound", program, searched, shellMeaning, passedOver: lookup.passedOver };
  }
}
