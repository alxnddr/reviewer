import { realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as z from "zod";
import { createGitHubClient, type GitHubAuth } from "../client";
import {
  createStandIn,
  ghOf,
  isAlive,
  signedInAs,
  type StandIn,
  type StandInTable,
} from "../gh-fixture";
import { addPendingThread } from "../graphql";
import { GRAPHQL } from "../graphql-documents";
import { ghStatusOf } from "../connection";
import type { GhVersion } from "../../../shared/github-posting";
import { GH_AUTH_STATUS, GH_VERSION, ghArgv, ghCallFor } from "./call";
import { REVERIFY_MS, stateFromAuthStatus, type Gh, type GhDeps } from "./gh";

// The real spawn path — `createGh` running a `gh` with argv, an environment, a process group and a
// stdin — against `gh-fixture.ts`'s stand-in, which answers like gh 2.106.1. A proxy for the real
// binary: what it proves is what Reviewer asks and how it reads the answer, not gh itself. Runs
// are made the only way the app can make them, through `Gh.transport`.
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

/** `ghOf`, with the planted variables in both the shell's answer and the process basics. */
function ghFor(made: StandIn, overrides: Partial<GhDeps> = {}): Gh {
  return ghOf(made, {
    shellEnv: () =>
      Promise.resolve({
        env: { GH_CONFIG_DIR: made.dir, HTTPS_PROXY: "http://proxy.example:3128", ...PLANTED },
        gh: null,
      }),
    base: { HOME, USER: "reader", LOGNAME: "reader", TMPDIR: HOME, ...PLANTED },
    ...overrides,
  });
}

const V2_106: GhVersion = { major: 2, minor: 106, patch: 1 };
const JSON_ACCEPT = "application/vnd.github+json";

/** `GET /user` as `client.ts` would hand it to the transport. */
const getUser = (gh: Gh): Promise<Response> =>
  gh.transport("https://api.github.com/user", { method: "GET", headers: { Accept: JSON_ACCEPT } });

/** The argv a GET of `path` is run with — made by `ghCallFor`, the one way to make a call. */
function getArgv(path: string, etag: string | null = null): readonly string[] {
  const made = ghCallFor(
    `https://api.github.com${path}`,
    {
      method: "GET",
      headers: { Accept: JSON_ACCEPT, ...(etag === null ? {} : { "If-None-Match": etag }) },
    },
    V2_106,
  );
  if (!made.ok) {
    throw new Error(made.refused);
  }
  return ghArgv(made.call);
}

/** The argv every GraphQL call is run with. */
function graphqlArgv(): readonly string[] {
  const made = ghCallFor(
    "https://api.github.com/graphql",
    { method: "POST", body: JSON.stringify({ query: GRAPHQL.COMMENT_STATE, variables: {} }) },
    V2_106,
  );
  if (!made.ok) {
    throw new Error(made.refused);
  }
  return ghArgv(made.call);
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
      ghArgv(GH_VERSION),
      ghArgv(GH_AUTH_STATUS),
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
    const gh = ghFor(made, { useGh: () => false });
    expect(await gh.state()).toEqual({ kind: "off" });
    expect(made.calls()).toEqual([]);
  });

  it("is missing when the chosen file is not there, and when nothing is found", async () => {
    const made = standIn();
    expect(
      await ghFor(made, {
        chosenGh: () => Promise.resolve(`${made.dir}/nothing-here`),
      }).state(),
    ).toEqual({ kind: "missing" });
    expect(
      await ghFor(made, {
        chosenGh: () => Promise.resolve(null),
        isExecutable: () => Promise.resolve(false),
      }).state(),
    ).toEqual({ kind: "missing" });
    expect(made.calls()).toEqual([]);
  });

  it("is too old below 2.81.0, or with a --version that does not answer, and asks no more", async () => {
    for (const version of ["2.80.9", null]) {
      const made = standIn({ version, auth: signedInAs("octocat") });
      expect(await ghFor(made).state()).toEqual({ kind: "tooOld" });
      expect(made.calls().map((call) => call.argv)).toEqual([ghArgv(GH_VERSION)]);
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
    const gh = ghFor(made, { killGraceMs: 200, runTimeoutMs: 1_500 });
    await gh.state();
    await expect(getUser(gh)).rejects.toThrow();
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
    const response = await getUser(gh);
    await expect(response.arrayBuffer()).rejects.toThrow();
  });

  it("runs at most the cap at once, and terminateAll stops every one in flight", async () => {
    const made = standIn({
      version: "2.106.1",
      auth: signedInAs("octocat"),
      api: { "GET /user": [{ hang: true }] },
    });
    const gh = ghFor(made, { maxConcurrent: 2, killGraceMs: 200 });
    await gh.state();
    const runs = [1, 2, 3].map(() =>
      getUser(gh).then(
        () => "answered",
        () => "stopped",
      ),
    );
    expect(await eventually(() => made.hanging().length === 2)).toBe(true);
    // The third is waiting for a slot, not running.
    await delay(500);
    expect(made.hanging()).toHaveLength(2);
    gh.terminateAll();
    expect(await Promise.all(runs)).toEqual(["stopped", "stopped", "stopped"]);
    for (const hung of made.hanging()) {
      expect(await eventually(() => !isAlive(hung.hanging) && !isAlive(hung.sleeper))).toBe(true);
    }
    expect(made.hanging()).toHaveLength(2);
  });

  // The app runs gh concurrently: a focus refresh asks a pull request and its activity together,
  // then the compare while the activity is still out. The stand-in once kept each key's place in
  // its answer list in one JSON file it read and rewrote, so a run that read it mid-rewrite died
  // with nothing on stdout, which the client reads as a network failure (`focus-refresh` drew the
  // failed-compare sentence one run in three), and two runs could be handed the same answer.
  it("hands each of many runs at once an answer of its own, each key's list in order, and fails none", async () => {
    const perKey = 16;
    const list = (key: string) =>
      Array.from({ length: perKey }, (_, use) => ({ body: JSON.stringify({ key, use }) }));
    const made = standIn({
      version: "2.106.1",
      auth: signedInAs("octocat"),
      api: { "GET /user": list("user"), "GET /repos/acme/widget/pulls/42": list("pull") },
    });
    const gh = ghFor(made, { maxConcurrent: 2 * perKey });
    await gh.state();
    const Served = z.object({ key: z.string(), use: z.number() });
    const get = async (path: string): Promise<z.infer<typeof Served>> => {
      const response = await gh.transport(`https://api.github.com${path}`, {
        method: "GET",
        headers: { Accept: JSON_ACCEPT },
      });
      return Served.parse(await response.json());
    };
    const served = await Promise.all(
      Array.from({ length: perKey }, () => [
        get("/user"),
        get("/repos/acme/widget/pulls/42"),
      ]).flat(),
    );
    const uses = (key: string) =>
      served
        .filter((answer) => answer.key === key)
        .map((answer) => answer.use)
        .toSorted((a, b) => a - b);
    const every = Array.from({ length: perKey }, (_, use) => use);
    expect(uses("user")).toEqual(every);
    expect(uses("pull")).toEqual(every);
  });

  it("sends a GraphQL call's own document and variables on stdin, and nothing else", async () => {
    const made = standIn({
      version: "2.106.1",
      auth: signedInAs("octocat"),
      api: { "POST graphql CommentState": [{ body: '{"data":{"node":null}}' }] },
    });
    const gh = ghFor(made);
    await gh.state();
    const variables = { id: "PRRC_1" };
    await gh.transport("https://api.github.com/graphql", {
      method: "POST",
      headers: { Accept: JSON_ACCEPT, "Content-Type": "application/json" },
      body: JSON.stringify({ query: GRAPHQL.COMMENT_STATE, variables }),
    });
    const [posted] = made.calls().filter((recorded) => recorded.argv[0] === "api");
    expect(posted?.argv).toEqual(graphqlArgv());
    expect(posted?.stdin).toBe(JSON.stringify({ query: GRAPHQL.COMMENT_STATE, variables }));
  });
});

describe("keeping the state true", () => {
  it("reads the sign-in again once a ready answer is REVERIFY_MS old: one auth status, not a detection", async () => {
    const made = standIn();
    let clock = 1_000_000;
    const gh = ghFor(made, { now: () => clock });
    expect(await gh.state()).toMatchObject({ kind: "ready", login: "octocat" });
    made.setTable({ version: "2.106.1", auth: signedInAs("hubot") });
    clock += REVERIFY_MS - 1;
    expect(await gh.state()).toMatchObject({ kind: "ready", login: "octocat" });
    expect(made.calls()).toHaveLength(2);
    clock += 1;
    expect(await gh.state()).toMatchObject({ kind: "ready", login: "hubot" });
    expect(await gh.state()).toMatchObject({ kind: "ready", login: "hubot" });
    expect(
      made
        .calls()
        .slice(2)
        .map((call) => call.argv),
    ).toEqual([ghArgv(GH_AUTH_STATUS)]);
  });

  it("forgets a gh whose binary is gone, so the next ask finds out", async () => {
    const made = standIn();
    const gh = ghFor(made);
    const told = vi.fn();
    gh.onStale(told);
    expect(await gh.state()).toMatchObject({ kind: "ready" });
    rmSync(made.path);
    await expect(getUser(gh)).rejects.toThrow();
    expect(told).toHaveBeenCalledTimes(1);
    expect(await gh.state()).toEqual({ kind: "missing" });
  });

  it("runs the gh the latest detection found, though an earlier one finishes after it", async () => {
    const slow = standIn({ version: "2.106.1", auth: null, authHang: true });
    const fast = standIn({
      version: "2.106.1",
      auth: signedInAs("hubot"),
      api: { "GET /user": [{ body: "{}" }] },
    });
    let chosen = slow.path;
    const gh = ghFor(slow, {
      // No GH_CONFIG_DIR from the shell: each stand-in keeps its table beside itself, so which
      // one ran is which one answered.
      shellEnv: () => Promise.resolve({ env: {}, gh: null }),
      chosenGh: () => Promise.resolve(chosen),
      detectTimeoutMs: 2_000,
      killGraceMs: 200,
    });
    const first = gh.state();
    await eventually(() => slow.hanging().length === 1);
    chosen = fast.path;
    gh.forget();
    expect(await gh.state()).toMatchObject({ kind: "ready", login: "hubot" });
    expect(await first).toEqual({ kind: "signedOut", why: "timeout" });
    expect(await gh.state()).toMatchObject({ kind: "ready", login: "hubot" });
    await getUser(gh);
    expect(fast.calls().filter((call) => call.argv[0] === "api")).toHaveLength(1);
    expect(slow.calls().filter((call) => call.argv[0] === "api")).toEqual([]);
  });

  it("keeps nothing of auth status but the state and the login: a token field goes nowhere", () => {
    const SECRET = "gho_PLANTEDtokenInAuthStatus";
    const answer = JSON.stringify({
      hosts: {
        "github.com": [{ state: "success", active: true, login: "octocat", token: SECRET }],
      },
    });
    const state = stateFromAuthStatus(answer, V2_106);
    expect(state).toEqual({ kind: "ready", login: "octocat", version: V2_106 });
    expect(JSON.stringify(ghStatusOf(state))).not.toContain(SECRET);
    for (const broken of [answer.replace('"success"', '"error"'), `${answer}x`]) {
      expect(JSON.stringify(stateFromAuthStatus(broken, V2_106))).not.toContain(SECRET);
    }
  });

  it("puts no part of auth status's answer into a state, a status or an error", async () => {
    const SECRET = "gho_PLANTEDtokenInAuthStatus";
    const made = standIn({
      version: "2.106.1",
      auth: {
        hosts: {
          "github.com": [{ state: "success", active: true, login: "octocat", token: SECRET }],
        },
      },
      api: { "GET /user": [{ hang: true }] },
    });
    const gh = ghFor(made, { runTimeoutMs: 500, killGraceMs: 100 });
    const state = await gh.state();
    expect(JSON.stringify(state)).not.toContain(SECRET);
    expect(JSON.stringify(ghStatusOf(state))).not.toContain(SECRET);
    const error = await getUser(gh).then(
      () => null,
      (thrown: unknown) => thrown,
    );
    expect(String(error)).not.toContain(SECRET);
  });
});

describe("the client through the gh transport", () => {
  function clientFor(made: StandIn, overrides: Partial<GhDeps> = {}) {
    const gh = ghFor(made, overrides);
    const unused = () => Promise.reject(new Error("the HTTP transport is not for gh calls"));
    return {
      gh,
      client: createGitHubClient({ transport: unused, gh: gh.transport, userAgent: "t" }),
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
      getArgv("/user"),
      getArgv("/user", 'W/"abc"'),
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
    expect(posted?.argv).toEqual(graphqlArgv());
    expect(JSON.parse(posted?.stdin ?? "null")).toMatchObject({
      variables: { reviewId: "PRR_1", path: "README", line: 1, side: "RIGHT", body: "b" },
    });
  });

  it("reads a 401 as unauthorized, and reads the sign-in again — one auth status — on the next ask", async () => {
    const made = standIn({
      version: "2.106.1",
      auth: signedInAs("octocat"),
      api: { "GET /user": [{ status: 401, body: '{"message":"Bad credentials"}' }] },
    });
    const { gh, client } = clientFor(made);
    const told = vi.fn();
    gh.onStale(told);
    const call = {
      path: "/user",
      media: "json",
      auth: GH,
      resource: "core",
      maxBytes: 1024,
    } as const;
    expect(await client.send(call)).toEqual({ ok: false, failure: { code: "unauthorized" } });
    expect(told).toHaveBeenCalledTimes(1);
    made.setTable({ version: "2.106.1", auth: { hosts: {} } });
    const before = made.calls().length;
    expect(await gh.state()).toEqual({ kind: "signedOut", why: "none" });
    expect(
      made
        .calls()
        .slice(before)
        .map((recorded) => recorded.argv),
    ).toEqual([ghArgv(GH_AUTH_STATUS)]);
  });

  it("reads exit 4 with nothing written as a network failure, and reads the sign-in again", async () => {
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
    const told = vi.fn();
    gh.onStale(told);
    const call = {
      path: "/user",
      media: "json",
      auth: GH,
      resource: "core",
      maxBytes: 1024,
    } as const;
    expect(await client.send(call)).toEqual({ ok: false, failure: { code: "network" } });
    expect(told).toHaveBeenCalledTimes(1);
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
