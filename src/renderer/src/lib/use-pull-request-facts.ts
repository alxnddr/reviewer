import { useEffect } from "react";
import { pullRequestKey, type PullRequest } from "../../../shared/pull-request";
import { usePullRequestFactsStore, type PullRequestFacts } from "../stores/pull-request-facts";

export function usePullRequestFacts(
  pr: PullRequest | null,
  activity = false,
): PullRequestFacts | null {
  const facts = usePullRequestFactsStore((state) =>
    pr === null ? null : (state.facts[pullRequestKey(pr)] ?? null),
  );
  const load = usePullRequestFactsStore((state) => state.load);
  const loadActivity = usePullRequestFactsStore((state) => state.loadActivity);
  useEffect(() => {
    if (pr !== null) {
      void load(pr);
    }
  }, [pr, load]);
  useEffect(() => {
    if (pr !== null && activity) {
      void loadActivity(pr);
    }
  }, [pr, activity, loadActivity]);
  return facts;
}
