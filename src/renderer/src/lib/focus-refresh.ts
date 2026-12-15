import type { PullRequestFacts } from "../stores/pull-request-facts";
import { queueFor, type QueueEntry } from "../stores/review-queue";
import type { GitHubReader } from "./github-connection";

export const FOCUS_REFRESH_MS = 5 * 60 * 1000;

export function shouldRefreshOnFocus(
  facts: PullRequestFacts | null,
  reader: GitHubReader,
  now: number,
): boolean {
  if (reader.kind === "nobody" || facts?.info.phase !== "loaded") {
    return false;
  }
  const oldest =
    facts.activity.phase === "loaded"
      ? Math.min(facts.info.fetchedAt, facts.activity.fetchedAt)
      : facts.info.fetchedAt;
  return now - oldest >= FOCUS_REFRESH_MS;
}

export function shouldRefreshQueueOnFocus(
  entry: QueueEntry | null,
  login: string | null,
  startShown: boolean,
  now: number,
): boolean {
  if (!startShown || login === null) {
    return false;
  }
  const queue = queueFor(entry, login);
  return queue?.phase === "loaded" && now - queue.fetchedAt >= FOCUS_REFRESH_MS;
}
