#!/usr/bin/env node
// node, not bun: bun build makes a "#!/usr/bin/env bun" entry a bun-only bundle that throws under node.
import { run } from "@stricli/core";
import { writeAgentHeader } from "./agent-header";
import { app } from "./app";
import { buildContext, normalizeExitCode, outputErrorExitCode, EXIT_CANNOT_RUN } from "./context";

// On macOS stdout to a pipe is async, so a closed pipe arrives as an 'error' event after the command returned.
let lostOutput: number | null = null;
function onOutputError(error: unknown): void {
  const code = outputErrorExitCode(error);
  if (code !== null) {
    lostOutput = code;
    process.exitCode = code;
  }
}
process.stdout.on("error", onOutputError);
process.stderr.on("error", onOutputError);

const context = buildContext(process);
const inputs = process.argv.slice(2);

writeAgentHeader(context, inputs);

run(app, inputs, context)
  .then(() => {
    // process.exitCode, never process.exit(): exit() drops output still buffered for an async pipe.
    process.exitCode = lostOutput ?? normalizeExitCode(context.process.exitCode);
  })
  .catch(() => {
    process.exitCode = EXIT_CANNOT_RUN;
  });
