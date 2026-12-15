// The app and rvw must produce byte-identical patches, or anchors placed against an embedded patch drift.
export const DIFF_CONFIG = [
  "-c",
  "core.quotepath=false",
  "-c",
  "diff.noprefix=false",
  "-c",
  "diff.mnemonicPrefix=false",
] as const;

export const DIFF_ARGS = ["--no-color", "--no-ext-diff", "--find-renames", "--patch"] as const;

export const MAX_PATCH_BYTES = 32 * 1024 * 1024;

export function rangeSpec(base: string, head: string): string {
  return `${base}...${head}`;
}

export type GitInvocation<Subcommand extends string, Config extends readonly string[]> = {
  readonly config?: Config;
  readonly subcommand: Subcommand;
  readonly args: readonly string[];
};

export function gitArgv(invocation: GitInvocation<string, readonly string[]>): readonly string[] {
  return [...(invocation.config ?? []), invocation.subcommand, ...invocation.args];
}

export function committedDiff(revs: readonly string[]): GitInvocation<"diff", typeof DIFF_CONFIG> {
  return { config: DIFF_CONFIG, subcommand: "diff", args: [...DIFF_ARGS, ...revs, "--"] };
}

export function rangeDiff(base: string, head: string): GitInvocation<"diff", typeof DIFF_CONFIG> {
  return committedDiff([rangeSpec(base, head)]);
}

export const GIT_ENV_PINS = {
  GIT_TERMINAL_PROMPT: "0",
  GIT_OPTIONAL_LOCKS: "0",
  LC_ALL: "C",
} as const;

export const GIT_ENV_STRIP = ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"] as const;

export function hardenedGitEnv(base: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...base, ...GIT_ENV_PINS };
  for (const key of GIT_ENV_STRIP) {
    delete env[key];
  }
  return env;
}
