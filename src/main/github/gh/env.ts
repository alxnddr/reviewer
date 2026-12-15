// Built from an allowlist, never a copy of process.env: GH_TOKEN, GH_HOST, GH_DEBUG or an Enterprise token from the app's own launch must not reach gh.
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

const SET: Readonly<Record<string, string>> = {
  GH_PROMPT_DISABLED: "1",
  GH_NO_UPDATE_NOTIFIER: "1",
  GH_NO_EXTENSION_UPDATE_NOTIFIER: "1",
  GH_PAGER: "cat",
  GH_SPINNER_DISABLED: "1",
  // Otherwise each gh may leave a detached gh send-telemetry in a process group our kill does not reach.
  GH_TELEMETRY: "0",
  NO_COLOR: "1",
  CLICOLOR: "0",
  TERM: "dumb",
};

const DEFAULT_PATH = "/usr/bin:/bin:/usr/sbin:/sbin";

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
