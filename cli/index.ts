#!/usr/bin/env node
import { run } from "@stricli/core";
import { writeAgentHeader } from "./agent-header";
import { app } from "./app";
import { buildContext, normalizeExitCode, outputErrorExitCode, EXIT_CANNOT_RUN } from "./context";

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
    process.exitCode = lostOutput ?? normalizeExitCode(context.process.exitCode);
  })
  .catch(() => {
    process.exitCode = EXIT_CANNOT_RUN;
  });
