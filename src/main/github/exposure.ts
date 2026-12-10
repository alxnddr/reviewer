import {
  EXPOSING_ENVIRONMENT,
  EXPOSING_SWITCHES,
  type ExposingSwitch,
} from "../../shared/github-posting";

// Whether this run of the app can be read from outside: started with a switch that hands another
// program its window, its memory or its network traffic. While it can, main refuses to take a
// token and refuses to post (`debuggingEnabled`, `handlers.ts`), and Settings ▸ GitHub says which
// switch (`github:status`'s `exposedBy`). The app keeps running — nothing else in it holds a
// secret — and the reader is told to quit and open it normally.
//
// **Why the fuses are not enough.** C0's fuses turn off `ELECTRON_RUN_AS_NODE`, `NODE_OPTIONS` and
// Node's `--inspect` arguments, which close the ways to run code *as* Reviewer. Chromium's own
// switches are a different door: `open -a Reviewer --args --remote-debugging-port=9222` lets any
// process on the machine drive the window over the DevTools protocol — read the token field as it
// is typed, and press Post on the reader's behalf — and `--log-net-log` with
// `--net-log-capture-mode=IncludeSensitive` writes every request, `Authorization` header included,
// to a file. An agent running as the reader can relaunch the app with either. So the switches are
// read at start, and their presence switches the token off for the run. The same function refuses
// the reader's command (`agent-command/handlers.ts`): a door that drives the window could press
// Review, so on such a run no command is saved, checked or run.
//
// **What is checked, and why each**: `EXPOSING_SWITCHES` and `EXPOSING_ENVIRONMENT` in
// `shared/github-posting.ts`, by name only, never by value, each sorted by what it exposes
// (`exposureKind`). They live there because Settings ▸ GitHub says what the switch does and
// `exposedBy` carries only the name.
//
// **Packaged builds only.** `bun run dev` starts Electron with its own debugging switches, and a
// developer is the one person who means to have them.
//
// **The reader's `gh`** (`gh/`). On an exposed run gh is not run at all, reads included:
// `connection.ts` answers `off` without asking it, so every call falls to anonymous, as with a
// pasted token, which cannot be added at all. gh's token never enters this process for a switch
// to expose, but a DevTools door into the window drives every read and every Post a signed-in gh
// can make, and the reader's whole account stands behind that sign-in. The switches above are
// Chromium's and reach nothing gh does: gh is its own Go process with its own network stack. What
// does reach gh is its environment, and that is why `gh/env.ts` builds it from an allowlist over
// the reader's *login shell* (`gh/shell-env.ts`), never from this process's: a `GH_DEBUG`,
// `GH_TOKEN`, `GH_HOST` or `SSLKEYLOGFILE` the app was launched with never reaches gh, so this
// list need not grow a gh column. One thing does pass: a proxy variable the reader's own shell
// sets (`HTTPS_PROXY` and kin) — the gh path's counterpart of the system proxy the list leaves alone,
// the reader's network's business, and still bound to a certificate gh trusts.
//
// **What it does not cover.** A debugger attached to the running process (`lldb -p`) reads its
// memory regardless of switches. Blocking that is the hardened runtime, which arrives with code
// signing; until then the threat model's rule 4 holds — the token is kept for one launch only.

export type ExposureInput = {
  packaged: boolean;
  /** Chromium's view of the command line (`app.commandLine.hasSwitch`). */
  hasSwitch: (name: string) => boolean;
  /** The raw arguments, for a switch Chromium does not report (Node's own) — read in both of
   * Chromium's spellings, `--name` and `-name`, with or without `=value`. */
  argv: readonly string[];
  env: Readonly<Record<string, string | undefined>>;
};

/** The switches and variables that expose this run, by name — empty when none, and always
 * empty unpackaged. */
export function exposingSwitches(input: ExposureInput): ExposingSwitch[] {
  if (!input.packaged) {
    return [];
  }
  const inArgv = (name: string): boolean =>
    input.argv.some((arg) =>
      ["--", "-"].some((dash) => arg === `${dash}${name}` || arg.startsWith(`${dash}${name}=`)),
    );
  return [
    ...EXPOSING_SWITCHES.filter((name) => input.hasSwitch(name) || inArgv(name)),
    ...EXPOSING_ENVIRONMENT.filter((name) => (input.env[name] ?? "") !== ""),
  ];
}
