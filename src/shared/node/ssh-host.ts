import { spawnSync } from "node:child_process";

// Absolute: a GUI app's PATH is launchd's.
export const SSH_BINARY = "/usr/bin/ssh";

// A letter or digit first, so a host can never read as an ssh option.
const SSH_ALIAS = /^[A-Za-z0-9][A-Za-z0-9.-]*$/u;

export const SSH_TIMEOUT_MS = 5_000;
export const SSH_MAX_OUTPUT_BYTES = 256 * 1024;

export type SshHosts = ReadonlyMap<string, string>;

export type SshRun = (host: string) => Promise<string | null>;

export function sshConfigArgv(host: string): readonly string[] | null {
  return SSH_ALIAS.test(host) ? ["-G", "--", host] : null;
}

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
