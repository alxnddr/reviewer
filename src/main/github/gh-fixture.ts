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

export type StandInAnswer = {
  status?: number;
  headers?: Record<string, string>;
  body?: string;
  bytes?: number;
  proto?: string;
  exit?: number;
  hang?: boolean;
  exitOnly?: number;
  stderr?: string;
};

export type StandInTable = {
  version: string | null;
  auth: unknown;
  authExit?: number;
  authHang?: boolean;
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
  path: string;
  dir: string;
  setTable: (table: StandInTable) => void;
  calls: () => StandInCall[];
  hanging: () => Hanging[];
  remove: () => void;
};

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

export function createStandIn(table?: StandInTable): StandIn {
  const dir = mkdtempSync(join(tmpdir(), "rvw-gh-"));
  const path = join(dir, "gh");
  writeFileSync(
    path,
    `#!/bin/sh\nRVW_STAND_IN_HOME='${dir}' exec '${process.execPath}' '${STAND_IN}' "$@"\n`,
  );
  chmodSync(path, 0o755);
  const tablePath = join(dir, "rvw-stand-in.json");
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

export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export function ghOf(made: StandIn, overrides: Partial<GhDeps> = {}): Gh {
  const home = realpathSync(tmpdir());
  return createGh({
    shellEnv: () => Promise.resolve({ env: { GH_CONFIG_DIR: made.dir }, gh: made.path }),
    base: { HOME: home, USER: "reader", LOGNAME: "reader", TMPDIR: home },
    home,
    user: "reader",
    cwd: made.dir,
    isExecutable: (path) =>
      Promise.resolve(
        (path.startsWith(home) || path.startsWith(tmpdir())) &&
          existsSync(path) &&
          statSync(path).isFile(),
      ),
    ...overrides,
  });
}
