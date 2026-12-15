import type { LocalContext } from "./context";

export const AGENT_HEADER = [
  "rvw hands a review your agent has already written to the Reviewer app.",
  "It never performs the review.",
  "",
  "AGENTS START HERE → run `rvw skills present-review` and follow the skill at the path it",
  "prints. It carries the draft format, the rules the gate enforces, and the one call that",
  "publishes. Read it before reaching for any verb below.",
  "",
  "",
].join("\n");

export function wantsAgentHeader(inputs: readonly string[]): boolean {
  return inputs.every((input) => input === "-h" || input === "--help" || input === "help");
}

export function writeAgentHeader(context: LocalContext, inputs: readonly string[]): void {
  if (wantsAgentHeader(inputs)) {
    context.process.stdout.write(AGENT_HEADER);
  }
}
