import { spawnSync } from "node:child_process";

// Which machine an ssh host alias names, asked of ssh itself. A checkout cloned as
// `git@github.com-work:owner/repo.git` reaches GitHub through a `Host github.com-work` block in
// the reader's `~/.ssh/config`; git never expands that alias, so the remote's URL alone does not
// say it is GitHub (`shared/pull-request.ts`'s `sshAliasOf` and `parseGitHubRemote`). Review Pull
// Request… (`main/pull-request/flow.ts`) and `rvw emit --pr <number>` (`cli/pull-request.ts`)
// both need the answer, which is why this sits in the node half of shared: main and the CLI only.
//
// **What is run.** `/usr/bin/ssh -G -- <host>`, argv only, no shell: `-G` prints the
// configuration ssh would use for that host and exits without connecting, and its last
// `hostname` line is the machine it would connect to — the rule `gh` itself follows for remotes.
// The absolute path, because a GUI app's PATH is launchd's and the reader's PATH could put
// another `ssh` first; `--`, and a host held to `SSH_ALIAS` (a letter or digit first), because a
// host starting with `-` would be read as an option. One ssh per alias, a short timeout, the
// output capped, stdin closed so a `Match exec` line that asks a question gets no answer.
//
// **Any failure keeps the alias unresolved**, which is what the remote was before this module
// existed: not GitHub, and the reader can still Locate the checkout by hand or pass the full
// URL. Answers are kept for the life of the process (`createSshHostResolver`'s map), because
// the reader's ssh configuration does not change between two locates, and the CLI asks once.
// Failures are not: an ssh that timed out on a slow `Match exec` or could not start answers
// nothing about the alias, and keeping that as "not GitHub" would cost the reader a restart. The
// next locate asks again.
//
// **Two runners.** `rvw` asks synchronously, here (`resolveSshHostsSync`), once per run. Main
// asks through `main/pull-request/ssh.ts`, which runs ssh in a process group of its own and
// tracks it, so a timeout stops a `Match exec` child with it and quit stops whatever is still
// running.
//
// **`Match exec`.** ssh evaluates `Match exec` lines while printing `-G`, which runs whatever
// command the reader's configuration names. That is the reader's own configuration running as
// it does on every `git fetch` from that remote, and `gh` runs `ssh -G` unattended the same way.

/** ssh at its fixed macOS (and Linux) path. */
export const SSH_BINARY = "/usr/bin/ssh";

/** A host ssh may be asked about: a letter or digit first, then letters, digits, `.` and `-`.
 * What every real alias looks like, and nothing that ssh could read as an option or a pattern. */
const SSH_ALIAS = /^[A-Za-z0-9][A-Za-z0-9.-]*$/u;

/** `ssh -G` reads files and prints a few kilobytes; anything slower is a `Match exec` hanging. */
export const SSH_TIMEOUT_MS = 5_000;
export const SSH_MAX_OUTPUT_BYTES = 256 * 1024;

/** Host as the remote writes it (ssh matches `Host` patterns case-sensitively, so its case is
 * kept) to the host ssh would connect to (lowercased). */
export type SshHosts = ReadonlyMap<string, string>;

/** ssh's `-G` answer for one host — asked with `sshConfigArgv`'s argv and no other — its stdout,
 * or null when it could not answer. A host, not an argv: ssh given free arguments runs any
 * command (`-o ProxyCommand=…`, a `-F` file's `Match exec`). */
export type SshRun = (host: string) => Promise<string | null>;

/** The argv that asks ssh about `host`, or null for a host it must not be asked about. */
export function sshConfigArgv(host: string): readonly string[] | null {
  return SSH_ALIAS.test(host) ? ["-G", "--", host] : null;
}

/** The host on `ssh -G`'s last `hostname` line, lowercased, or null when there is none. */
export function hostnameIn(config: string): string | null {
  let found: string | null = null;
  for (const line of config.split("\n")) {
    const match = /^hostname\s+(\S+)\s*$/iu.exec(line);
    if (match?.[1] !== undefined) {
      found = match[1].toLowerCase();
    }
  }
  return found;
}

/** Asks ssh about each alias once per resolver and keeps its answer — but not a run that failed,
 * which is asked again next time. */
export function createSshHostResolver(
  run: SshRun,
): (aliases: readonly string[]) => Promise<SshHosts> {
  const known = new Map<string, Promise<string | null>>();
  const ask = (alias: string): Promise<string | null> => {
    const kept = known.get(alias);
    if (kept !== undefined) {
      return kept;
    }
    if (sshConfigArgv(alias) === null) {
      return Promise.resolve(null);
    }
    const asked = run(alias);
    const answer = asked.then((stdout) => (stdout === null ? null : hostnameIn(stdout)));
    known.set(alias, answer);
    void asked.then((stdout) => {
      if (stdout === null && known.get(alias) === answer) {
        known.delete(alias);
      }
    });
    return answer;
  };
  return async (aliases) => {
    const hosts = new Map<string, string>();
    for (const alias of new Set(aliases)) {
      const host = await ask(alias);
      if (host !== null) {
        hosts.set(alias, host);
      }
    }
    return hosts;
  };
}

/** The same question, synchronously — for `rvw`, whose every git call is a `spawnSync` and
 * which asks about one alias, once, per run. */
export function resolveSshHostsSync(env: NodeJS.ProcessEnv, aliases: readonly string[]): SshHosts {
  const hosts = new Map<string, string>();
  for (const alias of new Set(aliases)) {
    const argv = sshConfigArgv(alias);
    if (argv === null) {
      continue;
    }
    const result = spawnSync(SSH_BINARY, [...argv], {
      env,
      stdio: ["ignore", "pipe", "pipe"],
      timeout: SSH_TIMEOUT_MS,
      maxBuffer: SSH_MAX_OUTPUT_BYTES,
      killSignal: "SIGKILL",
      encoding: "utf8",
    });
    const host = result.status === 0 ? hostnameIn(result.stdout) : null;
    if (host !== null) {
      hosts.set(alias, host);
    }
  }
  return hosts;
}
