// A stand-in for GitHub's `gh`, for the tests and for driving the dev app with no gh installed.
// It is not gh: it answers the three things Reviewer asks (`--version`, `auth status --json
// hosts`, `api … --include`) the way gh 2.106.1 does — the `--include` head with its mixed line
// endings, exit 1 for any status above 299, the GraphQL body on stdin — from a table, and refuses
// any flag or subcommand Reviewer must never use, the way gh refuses an unknown one. It records
// every run: the argv, the environment and the stdin it was given.
//
// Run through a launcher `gh-fixture.ts` writes (`#!/bin/sh` exec of this file under node). Its
// state lives in `GH_CONFIG_DIR` — where gh keeps its own sign-in, and a variable Reviewer passes
// through from the reader's shell — or beside the launcher when that is unset:
//
//   - `rvw-stand-in.json`: the table (`gh-fixture.ts`'s `StandInTable`). Absent, gh 2.106.1
//     signed in nowhere.
//   - `rvw-stand-in-calls.jsonl`: one record per run, appended.
//
// An `api` answer is looked up by `METHOD endpoint` (a GET's path with its query) or by `POST
// graphql <OperationName>`, and each key's answers are used in order, the last one repeating.

import { spawn } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const here = process.env["RVW_STAND_IN_HOME"] ?? dirname(process.argv[1] ?? ".");
const dir = process.env["GH_CONFIG_DIR"] ?? here;
const tablePath = join(dir, "rvw-stand-in.json");
const callsPath = join(dir, "rvw-stand-in-calls.jsonl");
const argv = process.argv.slice(2);

const table = existsSync(tablePath)
  ? JSON.parse(readFileSync(tablePath, "utf8"))
  : { version: "2.106.1", auth: { hosts: {} } };

function readStdin() {
  try {
    return readFileSync(0, "utf8");
  } catch {
    return null;
  }
}

function record(extra) {
  const env = { ...process.env };
  delete env["RVW_STAND_IN_HOME"];
  appendFileSync(
    callsPath,
    `${JSON.stringify({ argv, env, cwd: process.cwd(), pid: process.pid, ...extra })}\n`,
  );
}

function fail(message, code = 1) {
  process.stderr.write(`${message}\n`);
  process.exit(code);
}

/** Never returns: a gh stuck on the network, with a child of its own in its process group. */
function hang() {
  const sleeper = spawn("/bin/sleep", ["600"], { stdio: "ignore" });
  appendFileSync(callsPath, `${JSON.stringify({ hanging: process.pid, sleeper: sleeper.pid })}\n`);
  setInterval(() => {}, 1000);
}

const REASONS = {
  200: "OK",
  201: "Created",
  304: "Not Modified",
  401: "Unauthorized",
  403: "Forbidden",
  404: "Not Found",
  422: "Unprocessable Entity",
  502: "Bad Gateway",
};

/** Go's canonical header name: `x-ratelimit-remaining` → `X-Ratelimit-Remaining`. */
function canonical(name) {
  return name
    .split("-")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1).toLowerCase())
    .join("-");
}

function writeAnswer(answer) {
  const status = answer.status ?? 200;
  const headers = Object.entries(
    answer.headers ?? { "content-type": "application/json; charset=utf-8" },
  )
    .map(([name, value]) => [canonical(name), value])
    .toSorted(([a], [b]) => a.localeCompare(b));
  let head = `${answer.proto ?? "HTTP/2.0"} ${status} ${REASONS[status] ?? "Status"}\n`;
  for (const [name, value] of headers) {
    head += `${name}: ${value}\r\n`;
  }
  head += "\r\n";
  process.stdout.write(head);
  if (answer.bytes !== undefined) {
    const chunk = "a".repeat(64 * 1024);
    let left = answer.bytes;
    const pump = () => {
      while (left > 0) {
        const piece = chunk.slice(0, Math.min(left, chunk.length));
        left -= piece.length;
        if (!process.stdout.write(piece)) {
          process.stdout.once("drain", pump);
          return;
        }
      }
      process.exitCode = 0;
    };
    pump();
    return;
  }
  const body = answer.body ?? "";
  const graphqlErrors = typeof body === "string" && body.includes('"errors"');
  process.stdout.write(body, () => {
    process.exit(answer.exit ?? (status > 299 || graphqlErrors ? 1 : 0));
  });
}

/** `api`'s flags, as gh 2.106.1 reads the ones Reviewer uses. Anything else is refused. */
function parseApi(args) {
  const parsed = {
    headers: [],
    method: "GET",
    include: false,
    input: null,
    escapes: false,
    hostname: null,
    endpoint: null,
  };
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === "--") {
      parsed.endpoint = args[index + 1] ?? null;
      if (args.length > index + 2) {
        fail("accepts 1 arg(s)");
      }
      break;
    }
    switch (arg) {
      case "--hostname":
        parsed.hostname = args[++index];
        break;
      case "--method":
        parsed.method = args[++index];
        break;
      case "--include":
        parsed.include = true;
        break;
      case "-H":
        parsed.headers.push(args[++index]);
        break;
      case "--input":
        parsed.input = args[++index];
        break;
      case "--allow-escape-sequences":
        parsed.escapes = true;
        break;
      default:
        if (arg.startsWith("-")) {
          fail(`unknown flag: ${arg}`);
        }
        if (parsed.endpoint !== null) {
          fail("accepts 1 arg(s)");
        }
        parsed.endpoint = arg;
    }
  }
  return parsed;
}

function answerFor(key) {
  const answers = table.api?.[key];
  if (!Array.isArray(answers) || answers.length === 0) {
    return { status: 404, body: '{"message":"Not Found","status":"404"}' };
  }
  const usedPath = join(dir, "rvw-stand-in-used.json");
  const used = existsSync(usedPath) ? JSON.parse(readFileSync(usedPath, "utf8")) : {};
  const index = Math.min(used[key] ?? 0, answers.length - 1);
  used[key] = (used[key] ?? 0) + 1;
  writeFileSync(usedPath, JSON.stringify(used));
  return answers[index];
}

if (argv[0] === "--version") {
  record({ stdin: null });
  if (table.version === null) {
    fail("gh: command not found", 127);
  }
  process.stdout.write(
    `gh version ${table.version} (2026-12-03)\nhttps://github.com/cli/cli/releases/tag/v${table.version}\n`,
  );
} else if (argv[0] === "auth" && argv[1] === "status") {
  record({ stdin: null });
  const expected = ["auth", "status", "--json", "hosts", "--hostname", "github.com", "--active"];
  if (argv.join(" ") !== expected.join(" ")) {
    fail(`unknown flag or argument in: ${argv.join(" ")}`);
  }
  if (table.authHang === true) {
    hang();
  } else if (table.authExit === undefined) {
    process.stdout.write(`${JSON.stringify(table.auth)}\n`);
  } else {
    fail("To get started with GitHub CLI, please run:  gh auth login", table.authExit);
  }
} else if (argv[0] === "api") {
  const api = parseApi(argv.slice(1));
  const stdin = api.input === "-" ? readStdin() : null;
  record({ stdin });
  if (api.hostname !== "github.com" || !api.include || api.endpoint === null) {
    fail("the stand-in answers only --hostname github.com --include with an endpoint");
  }
  let key = `${api.method} ${api.endpoint}`;
  if (api.endpoint === "graphql") {
    const query = JSON.parse(stdin ?? "{}").query ?? "";
    key = `${api.method} graphql ${/^\s*\w+\s+(\w+)/u.exec(query)?.[1] ?? ""}`;
  }
  const answer = answerFor(key);
  if (answer.hang === true) {
    hang();
  } else if (answer.exitOnly === undefined) {
    writeAnswer(answer);
  } else {
    fail(answer.stderr ?? "error connecting to api.github.com", answer.exitOnly);
  }
} else {
  record({ stdin: null });
  fail(`unknown command "${argv[0] ?? ""}" for "gh"`);
}
