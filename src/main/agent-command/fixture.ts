import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as z from "zod";
import type { ShellAccount } from "./shell";

export const RECORDER_PROGRAMS = [
  "review-recorder",
  "review-fails",
  "review-says",
  "review-stubborn",
  "review-lingers",
  "review-twin",
] as const;

export const FAILS_STDERR = ["warming up", "", "herdr: no server", "is herdr running?"];

export const LINGER_MS = 1_500;

const Recording = z.object({
  program: z.string(),
  file: z.string(),
  argv: z.array(z.string()),
  cwd: z.string(),
  env: z.record(z.string(), z.string()),
  pid: z.int(),
});
export type Recording = z.infer<typeof Recording>;

export type CommandRig = {
  home: string;
  bin: string;
  scratch: string;
  account: (shell: string) => ShellAccount;
  recordings: () => readonly Recording[];
  lingered: (pid: number) => boolean;
  dispose: () => void;
};

export function recorderSource(): string {
  return `#!${process.execPath}
const { mkdirSync, writeFileSync } = require("node:fs");
const { basename, join } = require("node:path");
const program = basename(process.argv[1]);
const dir = join(process.env.HOME, "recorded");
mkdirSync(dir, { recursive: true });
const recording = {
  program,
  file: process.argv[1],
  argv: process.argv.slice(2),
  cwd: process.cwd(),
  env: { ...process.env },
  pid: process.pid,
};
writeFileSync(join(dir, Date.now() + "-" + process.pid + ".json"), JSON.stringify(recording));
if (program === "review-fails") {
  process.stderr.write(${JSON.stringify(`${FAILS_STDERR.join("\n")}\n`)});
  process.exitCode = 3;
} else if (program === "review-says") {
  process.stderr.write(process.argv[2] + "\\n");
  process.exitCode = 2;
} else if (program === "review-stubborn") {
  process.on("SIGTERM", () => {});
  setTimeout(() => {}, 60000);
} else if (program === "review-lingers") {
  setTimeout(() => {
    writeFileSync(join(process.env.HOME, "lingered-" + process.pid), "");
  }, ${LINGER_MS});
}
`;
}

export const RIG_ALIAS = "review-alias";

export const RIG_FUNCTION = "review_function";

export const RIG_TWIN = "review-twin";

export type RigPath = "prepend" | "only" | "withDot";

export function createCommandRig(
  options: { zshrc?: string; path?: RigPath; login?: string } = {},
): CommandRig {
  const scratch = realpathSync.native(mkdtempSync(join(tmpdir(), "reviewer-command-")));
  const home = join(scratch, "home");
  const bin = join(scratch, "bin");
  mkdirSync(home);
  mkdirSync(bin);
  const source = recorderSource();
  for (const program of RECORDER_PROGRAMS) {
    const path = join(bin, program);
    writeFileSync(path, source);
    chmodSync(path, 0o755);
  }
  const quoted = `'${bin}'`;
  const setPath = {
    prepend: `export PATH=${quoted}:"$PATH"\n`,
    only: `export PATH=${quoted}\n`,
    withDot: `export PATH=${quoted}:"$PATH":.\n`,
  }[options.path ?? "prepend"];
  const named = `alias ${RIG_ALIAS}=review-recorder\nalias ${RIG_TWIN}=review-fails\n${RIG_FUNCTION}() { review-recorder "$@"; }\n`;
  const extra = options.login ?? "";
  const login = `export RIG_STARTUP=scratch\n${setPath}${named}${extra}`;
  writeFileSync(join(home, ".zshenv"), "export RIG_STARTUP=scratch\n");
  writeFileSync(join(home, ".zprofile"), setPath);
  writeFileSync(
    join(home, ".zshrc"),
    `export RIG_STARTUP=scratch\n${named}${extra}${options.zshrc ?? ""}\n`,
  );
  writeFileSync(join(home, ".bash_profile"), login);
  writeFileSync(join(home, ".profile"), login);
  const recorded = join(home, "recorded");
  return {
    home,
    bin,
    scratch,
    account: (shell) => ({ shell, home, user: "reader", tmpdir: scratch }),
    recordings: () => {
      if (!existsSync(recorded)) {
        return [];
      }
      return readdirSync(recorded)
        .toSorted()
        .map((name) => Recording.parse(JSON.parse(readFileSync(join(recorded, name), "utf8"))));
    },
    lingered: (pid) => existsSync(join(home, `lingered-${pid}`)),
    dispose: () => {
      rmSync(scratch, { recursive: true, force: true });
    },
  };
}
