import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as z from "zod";
import { createGh, type Gh, type GhDeps } from "./gh/gh";

// A `gh` for the tests to spawn: `gh-stand-in.mjs` behind a launcher written into a fresh temp
// directory, with the table it answers from beside it. Tests drive the real spawn path against it
// (`gh/gh.ts`, `gh/transport.ts`, the client, the poster) — it is a proxy for the real binary in
// argv, exit codes and the `--include` format, not a claim about everything gh does.
//
// It records every run (argv, environment, stdin), so a test says what gh was asked as well as
// what came back; and it can hang (with a child of its own in its process group, so a test can
// prove the group was killed) or write more than the cap on request.

export type StandInAnswer = {
  status?: number;
  headers?: Record<string, string>;
  body?: string;
  /** Write this many bytes of body instead of `body`. */
  bytes?: number;
  proto?: string;
  /** Override the exit code gh would choose. */
  exit?: number;
  /** Never answer. */
  hang?: boolean;
  /** Write nothing to stdout and exit with this code, as gh does when it cannot connect. */
  exitOnly?: number;
  stderr?: string;
};

export type StandInTable = {
  /** What `--version` prints; null makes it fail. */
  version: string | null;
  /** What `auth status --json hosts` prints. */
  auth: unknown;
  /** Exit with this code from `auth status`, printing nothing. */
  authExit?: number;
  authHang?: boolean;
  /** `METHOD endpoint`, or `POST graphql <OperationName>`, to the answers in order. */
  api?: Record<string, StandInAnswer[]>;
};

const StandInCall = z.object({
  argv: z.array(z.string()),
  env: z.record(z.string(), z.string()),
  cwd: z.string(),
  pid: z.number(),
  stdin: z.string().nullable(),
});
export type StandInCall = z.infer<typeof StandInCall>;

const Hanging = z.object({ hanging: z.number(), sleeper: z.number() });
export type Hanging = z.infer<typeof Hanging>;

export type StandIn = {
  /** The executable to choose as the reader's gh. */
  path: string;
  dir: string;
  setTable: (table: StandInTable) => void;
  calls: () => StandInCall[];
  /** The processes a hanging run left, to check that none survives. */
  hanging: () => Hanging[];
  remove: () => void;
};

/** `auth status --json hosts` for a reader signed in to github.com as `login`, as gh 2.106.1
 * prints it. */
export function signedInAs(login: string): unknown {
  return {
    hosts: {
      "github.com": [
        {
          state: "success",
          error: "",
          active: true,
          host: "github.com",
          login,
          tokenSource: "keyring",
          scopes: "gist, read:org, repo",
          gitProtocol: "https",
        },
      ],
    },
  };
}

const STAND_IN = join(__dirname, "gh-stand-in.mjs");

/** A stand-in gh in a temp directory; `remove` deletes it. Runs under this process's own node. */
export function createStandIn(table?: StandInTable): StandIn {
  const dir = mkdtempSync(join(tmpdir(), "rvw-gh-"));
  const path = join(dir, "gh");
  writeFileSync(
    path,
    `#!/bin/sh\nRVW_STAND_IN_HOME='${dir}' exec '${process.execPath}' '${STAND_IN}' "$@"\n`,
  );
  chmodSync(path, 0o755);
  const tablePath = join(dir, "rvw-stand-in.json");
  // Written aside and renamed in, so a gh starting while the table changes reads the old one or
  // the new one, never half of one; the uses are cleared so every answer list starts again.
  const setTable = (next: StandInTable): void => {
    writeFileSync(`${tablePath}.next`, JSON.stringify(next));
    renameSync(`${tablePath}.next`, tablePath);
    rmSync(join(dir, "rvw-stand-in-used"), { recursive: true, force: true });
  };
  setTable(table ?? { version: "2.106.1", auth: signedInAs("octocat") });
  const records = (): unknown[] => {
    const file = join(dir, "rvw-stand-in-calls.jsonl");
    return existsSync(file)
      ? readFileSync(file, "utf8")
          .split("\n")
          .filter((line) => line !== "")
          .map((line): unknown => JSON.parse(line))
      : [];
  };
  return {
    path,
    dir,
    setTable,
    calls: () =>
      records().flatMap((record) => {
        const call = StandInCall.safeParse(record);
        return call.success ? [call.data] : [];
      }),
    hanging: () =>
      records().flatMap((record) => {
        const hang = Hanging.safeParse(record);
        return hang.success ? [hang.data] : [];
      }),
    remove: () => rmSync(dir, { recursive: true, force: true }),
  };
}

/** Whether a process is still running. */
export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** The app's `Gh` pointed at `made`: its path as the gh the reader's shell finds, its directory as
 * gh's config directory (as the reader's shell would say it) and as where gh runs. */
export function ghOf(made: StandIn, overrides: Partial<GhDeps> = {}): Gh {
  const home = realpathSync(tmpdir());
  return createGh({
    shellEnv: () => Promise.resolve({ env: { GH_CONFIG_DIR: made.dir }, gh: made.path }),
    base: { HOME: home, USER: "reader", LOGNAME: "reader", TMPDIR: home },
    home,
    user: "reader",
    cwd: made.dir,
    // A real gh installed at a fixed path (/opt/homebrew/bin/gh) must never answer a test.
    isExecutable: (path) =>
      Promise.resolve(
        (path.startsWith(home) || path.startsWith(tmpdir())) &&
          existsSync(path) &&
          statSync(path).isFile(),
      ),
    ...overrides,
  });
}
