import type { GitRunner } from "./git/runner";
import type { SessionStore } from "./sessions";

export function flushSessionsThenTerminateGit(
  sessions: Pick<SessionStore, "flush">,
  git: Pick<GitRunner, "terminateAll">,
): void {
  sessions.flush();
  git.terminateAll();
}
