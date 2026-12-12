// The environment every `gh` the app runs gets: built from an allowlist, never a copy of
// `process.env` with things deleted. Pure.
//
// **Why built.** `gh` reads a dozen variables that change what a call does, and the app must
// decide each one, not inherit it. A token in the environment (`GH_TOKEN`, `GITHUB_TOKEN`) would
// replace the reader's stored sign-in; an Enterprise token (`GH_ENTERPRISE_TOKEN`,
// `GITHUB_ENTERPRISE_TOKEN`) is sent to any host that is not github.com; `GH_HOST` and `GH_REPO`
// pick the host and repository; `GH_DEBUG` logs whole requests; `GH_FORCE_TTY` and
// `CLICOLOR_FORCE` turn the JSON into coloured text; agent markers (`CLAUDECODE`, `AI_AGENT`)
// change the User-Agent. A copy would carry whichever of these the app's own launch happened to
// have — Finder gives launchd's environment, `bun run dev` a terminal's — so none is copied.
//
// **What is passed through**, from the reader's login shell (`shell-env.ts`), when set there:
// where gh keeps its sign-in (`GH_CONFIG_DIR`, the XDG directories: a reader who sets
// `XDG_CONFIG_HOME` in `.zshrc` keeps gh's login under it, and a gh without it reports "not
// logged in"), the proxy and CA variables (Go's network stack reads only these — not the macOS
// system proxy Electron's `net` honours), and the basics a process expects (`PATH`, `HOME`,
// `USER`, `LOGNAME`, `TMPDIR`).
//
// **What is set**, whatever the shell says: no prompts, no pager, no spinner, no update notices,
// no colour, a dumb terminal, and no telemetry. `GH_TELEMETRY=0` is a choice about the reader's
// data: each gh may otherwise leave a detached `gh send-telemetry` behind, in a process group of
// its own that the app's kill does not reach, reporting on calls the reader never typed.

/** Variables taken from the reader's shell, when it sets them. */
const PASSED_THROUGH = [
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "TMPDIR",
  "GH_CONFIG_DIR",
  "XDG_CONFIG_HOME",
  "XDG_STATE_HOME",
  "XDG_CACHE_HOME",
  "XDG_DATA_HOME",
  "HTTPS_PROXY",
  "HTTP_PROXY",
  "NO_PROXY",
  "ALL_PROXY",
  "https_proxy",
  "http_proxy",
  "no_proxy",
  "all_proxy",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
] as const;

/** Variables the app sets, over anything the shell said. */
const SET: Readonly<Record<string, string>> = {
  GH_PROMPT_DISABLED: "1",
  GH_NO_UPDATE_NOTIFIER: "1",
  GH_NO_EXTENSION_UPDATE_NOTIFIER: "1",
  GH_PAGER: "cat",
  GH_SPINNER_DISABLED: "1",
  GH_TELEMETRY: "0",
  NO_COLOR: "1",
  CLICOLOR: "0",
  TERM: "dumb",
};

/** launchd's PATH: what gh gets when the shell named none. */
const DEFAULT_PATH = "/usr/bin:/bin:/usr/sbin:/sbin";

/** The child environment for gh, from `source` (the login shell's, over the process basics). */
export function ghEnv(
  source: Readonly<Record<string, string | undefined>>,
): Record<string, string> {
  const env: Record<string, string> = { PATH: DEFAULT_PATH };
  for (const name of PASSED_THROUGH) {
    const value = source[name];
    if (value !== undefined && value !== "") {
      env[name] = value;
    }
  }
  return { ...env, ...SET };
}
