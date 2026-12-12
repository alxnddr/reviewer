import { describe, expect, it } from "vitest";
import { ghEnv } from "./env";

// The child environment is built, never copied: what the reader's shell sets for gh's sign-in
// and network passes through, the app's own switches are set over it, and everything else —
// a token, a host, debug output, an agent marker — is simply never there.

const SWITCHES = {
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

describe("ghEnv", () => {
  it("passes the sign-in and network variables through and sets the switches", () => {
    expect(
      ghEnv({
        PATH: "/opt/homebrew/bin:/usr/bin",
        HOME: "/Users/r",
        USER: "r",
        XDG_CONFIG_HOME: "/Users/r/.cfg",
        GH_CONFIG_DIR: "/Users/r/.cfg/gh",
        HTTPS_PROXY: "http://proxy:3128",
        no_proxy: "localhost",
        SSL_CERT_FILE: "/etc/corp.pem",
      }),
    ).toEqual({
      PATH: "/opt/homebrew/bin:/usr/bin",
      HOME: "/Users/r",
      USER: "r",
      XDG_CONFIG_HOME: "/Users/r/.cfg",
      GH_CONFIG_DIR: "/Users/r/.cfg/gh",
      HTTPS_PROXY: "http://proxy:3128",
      no_proxy: "localhost",
      SSL_CERT_FILE: "/etc/corp.pem",
      ...SWITCHES,
    });
  });

  it("never carries a token, a host, debug output, colour forcing or an agent marker", () => {
    const planted = {
      HOME: "/Users/r",
      GH_TOKEN: "gho_planted",
      GITHUB_TOKEN: "ghp_planted",
      GH_ENTERPRISE_TOKEN: "x",
      GITHUB_ENTERPRISE_TOKEN: "x",
      GH_HOST: "ghe.example.com",
      GH_REPO: "o/r",
      GH_DEBUG: "api",
      DEBUG: "1",
      GH_FORCE_TTY: "1",
      CLICOLOR_FORCE: "1",
      GH_PATH: "/tmp/evil",
      GH_TELEMETRY: "1",
      GH_PAGER: "less",
      CLAUDECODE: "1",
      AI_AGENT: "x",
      CI: "true",
    };
    expect(ghEnv(planted)).toEqual({
      PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
      HOME: "/Users/r",
      ...SWITCHES,
    });
  });

  it("gives gh launchd's PATH when the shell named none, and skips empty values", () => {
    expect(ghEnv({ PATH: "", HOME: "" })).toEqual({
      PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
      ...SWITCHES,
    });
  });
});
