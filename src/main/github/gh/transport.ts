import type { GitHubTransport } from "../client";
import type { GhVersion } from "../../../shared/github-posting";
import { createIncludeParser, ghCallFor, type GhCall } from "./call";
import type { GhRun } from "./gh";

// The gh transport: `client.ts`'s request, made by the reader's `gh` and handed back as a
// `Response`, so everything the client holds — the one POST, the timeout over the whole exchange,
// the size cap, the status mapping, the ETag cache, the rate-limit gate — holds on this path
// without a line of it repeated here. Built by `gh.ts` over its own runner (`GhRunner`), and
// reached only as `Gh.transport`: nothing else in the app holds a way to run gh.
//
// A request becomes a gh call through `call.ts`'s `ghCallFor`, which refuses anything the client
// should never have sent (another origin, a second POST, a body that is not one of the documents,
// a credential of the app's own); a refusal is a thrown error, which the client reads as a
// network failure. gh's `--include` head is read off the front of its stdout, and the rest of the
// stream becomes the body as it arrives, so the client's cap can stop a diff before gh has
// written it all. gh's exit code is not read once the head is out: it is 1 for any status above
// 299 and for a GraphQL answer with `errors`, both of which the client reads from the answer
// itself.
//
// **Three answers change what gh's kept state is worth.** A 401 (GitHub refused gh's token —
// revoked, signed out or switched in another terminal) and gh's exit 4 with no answer at all (gh
// has no sign-in for github.com) mark it stale, so the next ask reads the sign-in again. A run
// that could not start because the binary is gone (`missing`: uninstalled, or the chosen file
// removed) forgets it whole, so the next call is detected afresh and falls back to a token or to
// anonymous rather than failing on a gh that is not there. That one call still answers `network`:
// no failure code says "the program you chose is gone", and `unauthorized` would blame GitHub.

/** A detection that found gh ready: its version, and a runner bound to the binary it found. */
export type GhReady = { version: GhVersion; run: (call: GhCall, signal: AbortSignal) => GhRun };

/** What the transport needs of `gh.ts`. */
export type GhRunner = {
  /** The ready gh, or null when gh is not ready. */
  ready: () => Promise<GhReady | null>;
  /** gh's sign-in may have changed: read it again before the next answer. */
  stale: () => void;
  /** gh is gone: detect from scratch on the next ask. */
  forget: () => void;
};

/** Statuses whose `Response` may not have a body. */
const NULL_BODY = new Set([204, 205, 304]);

/** Exit 4 is gh's "authentication required". */
const GH_NO_AUTH = 4;

/** The stream after the head: what came with it, then whatever gh writes next. */
function bodyAfter(
  rest: Uint8Array,
  reader: ReadableStreamDefaultReader<Uint8Array>,
): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start: (controller) => {
      if (rest.length > 0) {
        controller.enqueue(rest);
      }
    },
    pull: async (controller) => {
      try {
        const { done, value } = await reader.read();
        if (done) {
          controller.close();
        } else {
          controller.enqueue(value);
        }
      } catch (error) {
        // A stopped gh errors its stream, so a cut-off body never reads as a whole one.
        controller.error(error);
      }
    },
    cancel: (reason) => reader.cancel(reason),
  });
}

/** Reads `run`'s head, or throws when gh wrote none. */
async function responseOf(run: GhRun, runner: GhRunner): Promise<Response> {
  const parser = createIncludeParser();
  const reader = run.stdout.getReader();
  for (;;) {
    let chunk: ReadableStreamReadResult<Uint8Array>;
    try {
      chunk = await reader.read();
    } catch {
      const exit = await run.exit;
      if (exit.kind === "stopped" && exit.why === "missing") {
        runner.forget();
      }
      throw new Error("gh stopped");
    }
    if (chunk.done) {
      const exit = await run.exit;
      if (exit.kind === "exited" && exit.code === GH_NO_AUTH) {
        runner.stale();
      }
      throw new Error("gh answered nothing");
    }
    const read = parser.push(chunk.value);
    switch (read.kind) {
      case "more":
        continue;
      case "malformed":
        await reader.cancel();
        throw new Error("gh's head was not one");
      case "head": {
        const { status, headers, rest } = read.head;
        if (status === 401) {
          runner.stale();
        }
        // A null-body status's (empty) rest is left for gh to finish writing on its own.
        return new Response(NULL_BODY.has(status) ? null : bodyAfter(rest, reader), {
          status,
          headers,
        });
      }
    }
  }
}

export function ghTransport(runner: GhRunner): GitHubTransport {
  return async (url, init) => {
    const ready = await runner.ready();
    if (ready === null) {
      throw new Error("gh is not ready");
    }
    const result = ghCallFor(url, init, ready.version);
    if (!result.ok) {
      throw new Error(`gh call refused: ${result.refused}`);
    }
    return responseOf(ready.run(result.call, init.signal ?? new AbortController().signal), runner);
  };
}
