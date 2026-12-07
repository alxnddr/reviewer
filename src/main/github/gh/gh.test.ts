import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createGitHubClient, type GitHubAuth } from "../client";
import { createStandIn, isAlive, signedInAs, type StandIn, type StandInTable } from "../gh-fixture";
import { addPendingThread } from "../graphql";
import { ApiPath, ghArgv } from "./call";
import { createGh, type Gh, type GhDeps, type GhRun } from "./gh";
import { ghTransport } from "./transport";

// The real spawn path — `createGh` running a `gh` with argv, an environment, a process group and a
// stdin — against `gh-fixture.ts`'s stand-in, which answers like gh 2.106.1. A proxy for the real
// binary: what it proves is what Reviewer asks and how it reads the answer, not gh itself.
//
// Each test writes and starts a fresh executable, and macOS scans a newly written executable the
// first time it runs — measured at up to 38s under load (`cli/fixtures.ts`'s
// `SPAWN_SUITE_TIMEOUT_MS` holds the measurements). This file sets the same budget for itself,
// rather than raising the global default, so a hang in an in-process suite still fails in 5s.
vi.setConfig({ testTimeout: 120_000 });

const HOME = realpathSync(tmpdir());
const GH: GitHubAuth = { kind: "gh", login: "octocat" };

/** A token, host and debug switch the reader's shell exports, and the app's launch too. */
const PLANTED = {
  GH_TOKEN: "ghp_PLANTEDfromTheShell",
  GITHUB_TOKEN: "ghp_PLANTEDfromTheShellToo",
  GH_ENTERPRISE_TOKEN: "ghp_PLANTEDenterprise",
  GH_HOST: "evil.example",
  GH_DEBUG: "api",
  GH_FORCE_TTY: "1",
  CLAUDECODE: "1",
};

const standIns: StandIn[] = [];
afterEach(() => {
  for (const made of standIns.splice(0)) {
    made.remove();
  }
});

function standIn(table?: StandInTable): StandIn {
  const made = createStandIn(table);
  standIns.push(made);
  return made;
}

function ghFor(made: StandIn, overrides: Partial<GhDeps> = {}): Gh {
  return createGh({
    shellEnv: () =>
      Promise.resolve({
        env: { GH_CONFIG_DIR: made.dir, HTTPS_PROXY: "http://proxy.example:3128", ...PLANTED },
        gh: null,
      }),
    settings: () => ({ useGh: true, ghPath: made.path }),
    base: { HOME, USER: "reader", LOGNAME: "reader", TMPDIR: HOME, ...PLANTED },
    home: HOME,
    user: "reader",
    cwd: made.dir,
    ...overrides,
  });
}

const ghPathOf = (text: string): ApiPath => ApiPath.parse(text);
const signal = (): AbortSignal => new AbortController().signal;

async function drain(run: GhRun): Promise<{ text: string; error: boolean }> {
  const chunks: Uint8Array[] = [];
  const reader = run.stdout.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        return { text: Buffer.concat(chunks).toString("utf8"), error: false };
      }
      chunks.push(value);
    }
  } catch {
    return { text: Buffer.concat(chunks).toString("utf8"), error: true };
  }
}

/** Polls until `check` holds or `ms` pass: a killed process takes a moment to be reaped. */
async function eventually(check: () => boolean, ms = 5_000): Promise<boolean> {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (check()) {
      return true;
    }
    await delay(50);
  }
  return check();
}

describe("detection", () => {
  it("is ready as the login auth status names, asking --version then auth status, once", async () => {
    const made = standIn();
    const gh = ghFor(made);
    expect(await gh.state()).toEqual({
      kind: "ready",
      login: "octocat",
      version: { major: 2, minor: 106, patch: 1 },
    });
    expect(await gh.state()).toEqual(await gh.state());
    expect(made.calls().map((call) => call.argv)).toEqual([
      ghArgv({ kind: "version" }),
      ghArgv({ kind: "authStatus" }),
    ]);
    expect(made.calls().every((call) => realpathSync(call.cwd) === realpathSync(made.dir))).toBe(
      true,
    );
  });

  it("detects again after forget, and asks the shell again only on recheck", async () => {
    const made = standIn();
    const shellEnv = vi.fn(() => Promise.resolve({ env: { GH_CONFIG_DIR: made.dir }, gh: null }));
    const gh = ghFor(made, { shellEnv });
    await gh.state();
    gh.forget();
    await gh.state();
    expect(shellEnv).toHaveBeenCalledTimes(1);
    made.setTable({ version: "2.106.1", auth: { hosts: {} } });
    expect(await gh.recheck()).toEqual({ kind: "signedOut", why: "none" });
    expect(shellEnv).toHaveBeenCalledTimes(2);
    expect(made.calls()).toHaveLength(6);
  });

  it("is off when the setting is, and runs nothing", async () => {
    const made = standIn();
    const gh = ghFor(made, { settings: () => ({ useGh: false, ghPath: made.path }) });
    expect(await gh.state()).toEqual({ kind: "off" });
    expect(made.calls()).toEqual([]);
  });

  it("is missing when the named path is not an executable, and when nothing is found", async () => {
    const made = standIn();
    expect(
      await ghFor(made, {
        settings: () => ({ useGh: true, ghPath: `${made.dir}/nothing-here` }),
      }).state(),
    ).toEqual({ kind: "missing" });
    expect(
      await ghFor(made, {
        settings: () => ({ useGh: true, ghPath: "" }),
        isExecutable: () => Promise.resolve(false),
      }).state(),
    ).toEqual({ kind: "missing" });
    expect(made.calls()).toEqual([]);
  });

  it("is too old below 2.81.0, or with a --version that does not answer, and asks no more", async () => {
    for (const version of ["2.80.9", null]) {
      const made = standIn({ version, auth: signedInAs("octocat") });
      expect(await ghFor(made).state()).toEqual({ kind: "tooOld" });
      expect(made.calls().map((call) => call.argv)).toEqual([ghArgv({ kind: "version" })]);
    }
  });

  it("reads auth status's state, never its exit code", async () => {
    const cases: [unknown, unknown][] = [
      [{ hosts: {} }, { kind: "signedOut", why: "none" }],
      [{ hosts: { "github.com": [] } }, { kind: "signedOut", why: "none" }],
      [
        {
          hosts: {
            "github.com": [{ state: "error", active: true, host: "github.com", login: "octocat" }],
          },
        },
        { kind: "signedOut", why: "error" },
      ],
      [
        {
          hosts: {
            "github.com": [
              { state: "timeout", active: true, host: "github.com", login: "octocat" },
            ],
          },
        },
        { kind: "signedOut", why: "timeout" },
      ],
      [
        { hosts: { "github.com": [{ state: "refresh_expired", active: true, login: "octocat" }] } },
        { kind: "signedOut", why: "refreshExpired" },
      ],
      [
        {
          hosts: {
            "github.com": [
              { state: "success", active: false, login: "work" },
              { state: "success", active: true, login: "octocat" },
            ],
          },
        },
        { kind: "ready", login: "octocat", version: { major: 2, minor: 106, patch: 1 } },
      ],
      [
        { hosts: { "github.com": [{ state: "success", active: true, login: "-bad-" }] } },
        { kind: "signedOut", why: "error" },
      ],
      ["not json", { kind: "signedOut", why: "error" }],
    ];
    for (const [auth, state] of cases) {
      const made = standIn({ version: "2.106.1", auth });
      expect(await ghFor(made).state(), JSON.stringify(auth)).toEqual(state);
    }
  });

  it("reads exit 4 with no answer as no sign-in", async () => {
    const made = standIn({ version: "2.106.1", auth: null, authExit: 4 });
    expect(await ghFor(made).state()).toEqual({ kind: "signedOut", why: "none" });
  });

  it("gives up on an auth status that never answers, and kills its whole process group", async () => {
    const made = standIn({ version: "2.106.1", auth: null, authHang: true });
    const gh = ghFor(made, { detectTimeoutMs: 1_500, killGraceMs: 200 });
    expect(await gh.state()).toEqual({ kind: "signedOut", why: "timeout" });
    const [hung] = made.hanging();
    expect(hung).toBeDefined();
    expect(
      await eventually(() => !isAlive(hung?.hanging ?? 0) && !isAlive(hung?.sleeper ?? 0)),
    ).toBe(true);
  });
});

describe("the environment gh runs with", () => {
  it("carries no token, host or debug switch from the shell or the app, and sets its own", async () => {
    const made = standIn();
    await ghFor(made).state();
    for (const call of made.calls()) {
      for (const name of Object.keys(PLANTED)) {
        expect(call.env[name], name).toBeUndefined();
      }
      expect(JSON.stringify(call.env)).not.toContain("PLANTED");
      expect(call.env).toMatchObject({
        GH_CONFIG_DIR: made.dir,
        HTTPS_PROXY: "http://proxy.example:3128",
        HOME,
        GH_TELEMETRY: "0",
        GH_PROMPT_DISABLED: "1",
        GH_PAGER: "cat",
        NO_COLOR: "1",
      });
      // What /bin/sh adds on its own as it execs the stand-in, and nothing else.
      const extra = Object.keys(call.env).filter(
        (name) =>
          ![
            "PATH",
            "HOME",
            "USER",
            "LOGNAME",
            "TMPDIR",
            "GH_CONFIG_DIR",
            "HTTPS_PROXY",
            "GH_PROMPT_DISABLED",
            "GH_NO_UPDATE_NOTIFIER",
            "GH_NO_EXTENSION_UPDATE_NOTIFIER",
            "GH_PAGER",
            "GH_SPINNER_DISABLED",
            "GH_TELEMETRY",
            "NO_COLOR",
            "CLICOLOR",
            "TERM",
          ].includes(name),
      );
      expect(
        extra.every((name) =>
          ["PWD", "SHLVL", "_", "OLDPWD", "__CF_USER_TEXT_ENCODING"].includes(name),
        ),
        extra.join(),
      ).toBe(true);
    }
  });
});

describe("running gh", () => {
  it("stops a gh that does not answer in time: SIGTERM, then SIGKILL, to its whole group", async () => {
    const made = standIn({
      version: "2.106.1",
      auth: signedInAs("octocat"),
      api: { "GET /user": [{ hang: true }] },
    });
    const gh = ghFor(made, { killGraceMs: 200 });
    await gh.state();
    const run = gh.run(
      { kind: "get", path: ghPathOf("/user"), accept: "json", etag: null, allowEscapes: false },
      { signal: signal(), timeoutMs: 1_500 },
    );
    const read = await drain(run);
    expect(read.error).toBe(true);
    expect(await run.exit).toEqual({ kind: "stopped", why: "timeout" });
    const [hung] = made.hanging();
    expect(
      await eventually(() => !isAlive(hung?.hanging ?? 0) && !isAlive(hung?.sleeper ?? 0)),
    ).toBe(true);
  });

  it("stops a gh that writes more than the cap, and errors its stream rather than ending it", async () => {
    const made = standIn({
      version: "2.106.1",
      auth: signedInAs("octocat"),
      api: { "GET /user": [{ bytes: 4 * 1024 * 1024 }] },
    });
    const gh = ghFor(made, { maxOutputBytes: 1024 * 1024 });
    await gh.state();
    const run = gh.run(
      { kind: "get", path: ghPathOf("/user"), accept: "json", etag: null, allowEscapes: false },
      { signal: signal() },
    );
    const read = await drain(run);
    expect(read.error).toBe(true);
    expect(read.text.length).toBeLessThanOrEqual(1024 * 1024);
    expect(await run.exit).toEqual({ kind: "stopped", why: "overflow" });
  });

  it("runs at most the cap at once, and terminateAll stops every one in flight", async () => {
    const made = standIn({
      version: "2.106.1",
      auth: signedInAs("octocat"),
      api: { "GET /user": [{ hang: true }] },
    });
    const gh = ghFor(made, { maxConcurrent: 2, killGraceMs: 200 });
    await gh.state();
    const call = {
      kind: "get",
      path: ghPathOf("/user"),
      accept: "json",
      etag: null,
      allowEscapes: false,
    } as const;
    const runs = [1, 2, 3].map(() => gh.run(call, { signal: signal() }));
    expect(await eventually(() => made.hanging().length === 2)).toBe(true);
    // The third is waiting for a slot, not running.
    await delay(500);
    expect(made.hanging()).toHaveLength(2);
    gh.terminateAll();
    expect(await Promise.all(runs.map((run) => run.exit))).toEqual([
      { kind: "stopped", why: "cancelled" },
      { kind: "stopped", why: "cancelled" },
      { kind: "stopped", why: "cancelled" },
    ]);
    for (const hung of made.hanging()) {
      expect(await eventually(() => !isAlive(hung.hanging) && !isAlive(hung.sleeper))).toBe(true);
    }
    expect(made.hanging()).toHaveLength(2);
  });
});

describe("the client through the gh transport", () => {
  function clientFor(made: StandIn, overrides: Partial<GhDeps> = {}) {
    const gh = ghFor(made, overrides);
    const unused = () => Promise.reject(new Error("the HTTP transport is not for gh calls"));
    return {
      gh,
      client: createGitHubClient({ transport: unused, gh: ghTransport(gh), userAgent: "t" }),
    };
  }

  it("makes a GET, keeps its ETag, and serves a 304 from what it kept", async () => {
    const made = standIn({
      version: "2.106.1",
      auth: signedInAs("octocat"),
      api: {
        "GET /user": [
          {
            headers: { "content-type": "application/json; charset=utf-8", etag: 'W/"abc"' },
            body: '{"login":"octocat"}',
          },
          { status: 304, headers: { etag: 'W/"abc"' } },
        ],
      },
    });
    const { client } = clientFor(made);
    const call = {
      path: "/user",
      media: "json",
      auth: GH,
      resource: "core",
      maxBytes: 1024,
    } as const;
    expect(await client.send(call)).toEqual({ ok: true, value: '{"login":"octocat"}' });
    expect(await client.send(call)).toEqual({ ok: true, value: '{"login":"octocat"}' });
    const apis = made.calls().filter((recorded) => recorded.argv[0] === "api");
    expect(apis.map((recorded) => recorded.argv)).toEqual([
      ghArgv({
        kind: "get",
        path: ghPathOf("/user"),
        accept: "json",
        etag: null,
        allowEscapes: false,
      }),
      ghArgv({
        kind: "get",
        path: ghPathOf("/user"),
        accept: "json",
        etag: 'W/"abc"',
        allowEscapes: false,
      }),
    ]);
  });

  it("posts a GraphQL document on stdin, and reads an answer with errors by type though gh exits 1", async () => {
    const made = standIn({
      version: "2.106.1",
      auth: signedInAs("octocat"),
      api: {
        "POST graphql AddPendingThread": [
          {
            body: JSON.stringify({
              data: { addPullRequestReviewThread: null },
              errors: [{ type: "FORBIDDEN", message: "Resource not accessible by integration" }],
            }),
          },
        ],
      },
    });
    const { client } = clientFor(made);
    const input = {
      reviewId: "PRR_1",
      path: "README",
      side: "RIGHT",
      startLine: 1,
      endLine: 1,
      body: "b",
    } as const;
    const answer = await addPendingThread(client, GH, input, 0);
    expect(answer).toEqual({ ok: false, failure: { code: "forbidden" } });
    const [posted] = made.calls().filter((recorded) => recorded.argv[0] === "api");
    expect(posted?.argv).toEqual(ghArgv({ kind: "graphql", body: "" }));
    expect(JSON.parse(posted?.stdin ?? "null")).toMatchObject({
      variables: { reviewId: "PRR_1", path: "README", line: 1, side: "RIGHT", body: "b" },
    });
  });

  it("reads a 401 as unauthorized and detects again on the next call", async () => {
    const made = standIn({
      version: "2.106.1",
      auth: signedInAs("octocat"),
      api: { "GET /user": [{ status: 401, body: '{"message":"Bad credentials"}' }] },
    });
    const { gh, client } = clientFor(made);
    const call = {
      path: "/user",
      media: "json",
      auth: GH,
      resource: "core",
      maxBytes: 1024,
    } as const;
    expect(await client.send(call)).toEqual({ ok: false, failure: { code: "unauthorized" } });
    made.setTable({ version: "2.106.1", auth: { hosts: {} } });
    expect(await gh.state()).toEqual({ kind: "signedOut", why: "none" });
  });

  it("reads exit 4 with nothing written as a network failure, and detects again", async () => {
    const made = standIn({
      version: "2.106.1",
      auth: signedInAs("octocat"),
      api: {
        "GET /user": [
          { exitOnly: 4, stderr: "To get started with GitHub CLI, please run:  gh auth login" },
        ],
      },
    });
    const { gh, client } = clientFor(made);
    const call = {
      path: "/user",
      media: "json",
      auth: GH,
      resource: "core",
      maxBytes: 1024,
    } as const;
    expect(await client.send(call)).toEqual({ ok: false, failure: { code: "network" } });
    made.setTable({ version: "2.106.1", auth: { hosts: {} } });
    expect(await gh.state()).toEqual({ kind: "signedOut", why: "none" });
  });

  it("refuses a body larger than the call allows, and stops the gh writing it", async () => {
    const made = standIn({
      version: "2.106.1",
      auth: signedInAs("octocat"),
      api: { "GET /user": [{ bytes: 4 * 1024 * 1024 }] },
    });
    const { client } = clientFor(made);
    const call = {
      path: "/user",
      media: "json",
      auth: GH,
      resource: "core",
      maxBytes: 64 * 1024,
    } as const;
    expect(await client.send(call)).toEqual({ ok: false, failure: { code: "tooLarge" } });
  });

  it("answers network when gh is not ready, and runs no api call", async () => {
    const made = standIn({ version: "2.106.1", auth: { hosts: {} } });
    const { client } = clientFor(made);
    expect(
      await client.send({ path: "/user", media: "json", auth: GH, resource: "core", maxBytes: 64 }),
    ).toEqual({ ok: false, failure: { code: "network" } });
    expect(made.calls().filter((recorded) => recorded.argv[0] === "api")).toEqual([]);
  });
});
