import * as z from "zod";
import {
  DISPLAY_NAME_MAX,
  GitHubCheck,
  GitHubChecks,
  isGitHubWebUrl,
  type CheckOutcome,
  type GitHubCheckCounts,
} from "../../shared/github-ipc";
import type { GraphqlError } from "./graphql-run";

const CheckStatusState = z.enum([
  "COMPLETED",
  "IN_PROGRESS",
  "PENDING",
  "QUEUED",
  "REQUESTED",
  "WAITING",
]);
const CheckConclusionState = z.enum([
  "ACTION_REQUIRED",
  "CANCELLED",
  "FAILURE",
  "NEUTRAL",
  "SKIPPED",
  "STALE",
  "STARTUP_FAILURE",
  "SUCCESS",
  "TIMED_OUT",
]);
const CheckRunState = z.enum([
  ...CheckConclusionState.options,
  "COMPLETED",
  "IN_PROGRESS",
  "PENDING",
  "QUEUED",
  "WAITING",
]);
const StatusState = z.enum(["ERROR", "EXPECTED", "FAILURE", "PENDING", "SUCCESS"]);

const RawCheckRun = z.object({
  kind: z.literal("CheckRun"),
  name: z.string(),
  status: CheckStatusState,
  conclusion: CheckConclusionState.nullable(),
  url: z.string(),
});
const RawStatusContext = z.object({
  kind: z.literal("StatusContext"),
  context: z.string(),
  state: StatusState,
});
const RawContext = z.discriminatedUnion("kind", [RawCheckRun, RawStatusContext]);

const RawStateCount = z.object({ state: z.string(), count: z.int().nonnegative() });

const RawCommits = z.object({
  nodes: z.array(
    z
      .object({
        commit: z.object({
          statusCheckRollup: z
            .object({
              state: StatusState,
              contexts: z.object({
                checkRunCountsByState: z.array(RawStateCount).nullable(),
                statusContextCountsByState: z.array(RawStateCount).nullable(),
                nodes: z.array(z.unknown()).nullable(),
              }),
            })
            .nullable(),
        }),
      })
      .nullable(),
  ),
});

function errorUnder(errors: readonly GraphqlError[], prefix: readonly string[]): boolean {
  return errors.some(
    (error) =>
      error.path.length >= prefix.length &&
      prefix.every((part, index) => error.path[index] === part),
  );
}

const COMMITS_PATH = ["repository", "pullRequest", "commits"] as const;

function checkRunOutcome(
  status: z.infer<typeof CheckStatusState>,
  conclusion: z.infer<typeof CheckConclusionState> | null,
): CheckOutcome {
  return status === "COMPLETED" ? conclusionOutcome(conclusion ?? "NEUTRAL") : "running";
}

function conclusionOutcome(conclusion: z.infer<typeof CheckConclusionState>): CheckOutcome {
  switch (conclusion) {
    case "SUCCESS":
      return "passing";
    case "ACTION_REQUIRED":
    case "CANCELLED":
    case "FAILURE":
    case "STARTUP_FAILURE":
    case "TIMED_OUT":
      return "failing";
    case "NEUTRAL":
    case "SKIPPED":
    case "STALE":
      return "skipped";
  }
}

function checkRunStateOutcome(state: z.infer<typeof CheckRunState>): CheckOutcome {
  switch (state) {
    case "IN_PROGRESS":
    case "PENDING":
    case "QUEUED":
    case "WAITING":
      return "running";
    // Completed with no conclusion: neither passed nor failed.
    case "COMPLETED":
      return "skipped";
    case "ACTION_REQUIRED":
    case "CANCELLED":
    case "FAILURE":
    case "NEUTRAL":
    case "SKIPPED":
    case "STALE":
    case "STARTUP_FAILURE":
    case "SUCCESS":
    case "TIMED_OUT":
      return conclusionOutcome(state);
  }
}

function statusOutcome(state: z.infer<typeof StatusState>): Exclude<CheckOutcome, "skipped"> {
  switch (state) {
    case "SUCCESS":
      return "passing";
    case "ERROR":
    case "FAILURE":
      return "failing";
    case "EXPECTED":
    case "PENDING":
      return "running";
  }
}

function checkOf(raw: unknown): GitHubCheck | null {
  const context = RawContext.safeParse(raw);
  if (!context.success) {
    return null;
  }
  const value = context.data;
  const check =
    value.kind === "CheckRun"
      ? {
          name: value.name.slice(0, DISPLAY_NAME_MAX),
          outcome: checkRunOutcome(value.status, value.conclusion),
          url: isGitHubWebUrl(value.url) ? value.url : null,
        }
      : {
          name: value.context.slice(0, DISPLAY_NAME_MAX),
          outcome: statusOutcome(value.state),
          url: null,
        };
  const parsed = GitHubCheck.safeParse(check);
  return parsed.success ? parsed.data : null;
}

function countsOf(
  runCounts: readonly z.infer<typeof RawStateCount>[] | null,
  statusCounts: readonly z.infer<typeof RawStateCount>[] | null,
  checks: readonly GitHubCheck[],
): GitHubCheckCounts {
  const counts: GitHubCheckCounts = { passing: 0, failing: 0, running: 0, skipped: 0 };
  if (runCounts === null && statusCounts === null) {
    for (const check of checks) {
      counts[check.outcome] += 1;
    }
    return counts;
  }
  for (const entry of runCounts ?? []) {
    const state = CheckRunState.safeParse(entry.state);
    if (state.success) {
      counts[checkRunStateOutcome(state.data)] += entry.count;
    }
  }
  for (const entry of statusCounts ?? []) {
    const state = StatusState.safeParse(entry.state);
    if (state.success) {
      counts[statusOutcome(state.data)] += entry.count;
    }
  }
  return counts;
}

export function checksOf(raw: unknown, errors: readonly GraphqlError[]): GitHubChecks | null {
  if (errorUnder(errors, COMMITS_PATH)) {
    return null;
  }
  const commits = RawCommits.safeParse(raw);
  const head = commits.success ? (commits.data.nodes[0] ?? null) : null;
  if (head === null) {
    return null;
  }
  const rollup = head.commit.statusCheckRollup;
  if (rollup === null) {
    return {
      state: "none",
      counts: { passing: 0, failing: 0, running: 0, skipped: 0 },
      checks: [],
    };
  }
  const checks = (rollup.contexts.nodes ?? []).flatMap((node) => checkOf(node) ?? []);
  const parsed = GitHubChecks.safeParse({
    state: statusOutcome(rollup.state),
    counts: countsOf(
      rollup.contexts.checkRunCountsByState,
      rollup.contexts.statusContextCountsByState,
      checks,
    ),
    checks,
  });
  return parsed.success ? parsed.data : null;
}
