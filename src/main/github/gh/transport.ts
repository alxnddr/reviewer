import type { GitHubTransport } from "../client";
import { createIncludeParser, ghCallFor } from "./call";
import type { Gh, GhRun } from "./gh";

// The gh transport: `client.ts`'s request, made by the reader's `gh` and handed back as a
// `Response`, so everything the client holds — the one POST, the timeout over the whole exchange,
// the size cap, the status mapping, the ETag cache, the rate-limit gate — holds on this path
// without a line of it repeated here.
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
// **Two answers drop gh's kept state** (`Gh.forget`), so the next call detects again and the
// status the reader sees catches up: a 401 (GitHub refused gh's token — revoked, or signed out in
// another terminal) and gh's exit 4 with no answer at all (gh has no sign-in for github.com).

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
async function responseOf(run: GhRun, gh: Gh): Promise<Response> {
  const parser = createIncludeParser();
  const reader = run.stdout.getReader();
  for (;;) {
    let chunk: ReadableStreamReadResult<Uint8Array>;
    try {
      chunk = await reader.read();
    } catch {
      throw new Error("gh stopped");
    }
    if (chunk.done) {
      const exit = await run.exit;
      if (exit.kind === "exited" && exit.code === GH_NO_AUTH) {
        gh.forget();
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
          gh.forget();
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

export function ghTransport(gh: Gh): GitHubTransport {
  return async (url, init) => {
    const state = await gh.state();
    if (state.kind !== "ready") {
      throw new Error("gh is not ready");
    }
    const result = ghCallFor(url, init, state.version);
    if (!result.ok) {
      throw new Error(`gh call refused: ${result.refused}`);
    }
    const { call } = result;
    const run = gh.run(call, {
      signal: init.signal ?? new AbortController().signal,
      ...(call.kind === "graphql" ? { stdin: call.body } : {}),
    });
    return responseOf(run, gh);
  };
}
