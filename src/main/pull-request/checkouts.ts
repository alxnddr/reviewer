import * as z from "zod";
import { RepoPath } from "../../shared/git";
import type { PullRequest } from "../../shared/pull-request";
import { parsedOr, storedKey } from "../store";

export type CheckoutMemory = {
  get: (pr: PullRequest) => string | null;
  remember: (pr: PullRequest, checkout: string) => void;
  forget: (pr: PullRequest) => void;
};

export function checkoutKey(pr: PullRequest): string {
  switch (pr.host) {
    case "github.com":
      return `${pr.host}/${pr.owner}/${pr.repo}`.toLowerCase();
  }
}

const Checkouts = z.record(z.string(), RepoPath);

const stored = storedKey("pullRequestCheckouts", parsedOr(Checkouts, {}), "Pull request checkouts");

export function storeCheckouts(): CheckoutMemory {
  return {
    get: (pr) => stored.read()[checkoutKey(pr)] ?? null,
    remember: (pr, checkout) => {
      const current = stored.read();
      const key = checkoutKey(pr);
      if (current[key] !== checkout) {
        stored.write({ ...current, [key]: checkout });
      }
    },
    forget: (pr) => {
      const current = stored.read();
      const key = checkoutKey(pr);
      if (current[key] !== undefined) {
        stored.write(Object.fromEntries(Object.entries(current).filter(([k]) => k !== key)));
      }
    },
  };
}
