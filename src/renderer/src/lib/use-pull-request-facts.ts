import { useEffect } from "react";
import type { PullRequest } from "../../../shared/pull-request";
import {
  factsKey,
  usePullRequestFactsStore,
  type PullRequestFacts,
} from "../stores/pull-request-facts";

/** What GitHub said about `pr`, asking it the first time a surface that shows it is drawn —
 * which is when the review's session derives. The store asks once per pull request per launch,
 * however many surfaces and tabs call this (`stores/pull-request-facts.ts`). Null for no pull
 * request, and until anything has been asked. */
export function usePullRequestFacts(pr: PullRequest | null): PullRequestFacts | null {
  const facts = usePullRequestFactsStore((state) =>
    pr === null ? null : (state.facts[factsKey(pr)] ?? null),
  );
  const load = usePullRequestFactsStore((state) => state.load);
  useEffect(() => {
    if (pr !== null) {
      void load(pr);
    }
  }, [pr, load]);
  return facts;
}
