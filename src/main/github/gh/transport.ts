import type { GitHubTransport } from "../client";
import type { GhVersion } from "../../../shared/github-posting";
import { createIncludeParser, ghCallFor, type GhCall } from "./call";
import type { GhRun } from "./gh";

export type GhReady = { version: GhVersion; run: (call: GhCall, signal: AbortSignal) => GhRun };

export type GhRunner = {
  ready: () => Promise<GhReady | null>;
  stale: () => void;
  forget: () => void;
};

const NULL_BODY = new Set([204, 205, 304]);

const GH_NO_AUTH = 4;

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
        controller.error(error);
      }
    },
    cancel: (reason) => reader.cancel(reason),
  });
}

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
