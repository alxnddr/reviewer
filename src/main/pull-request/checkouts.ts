import * as z from "zod";
import { RepoPath } from "../../shared/git";
import type { PullRequest } from "../../shared/pull-request";
import { appStore } from "../store";

export type CheckoutMemory = {
  get: (pr: PullRequest) => string | null;
  remember: (pr: PullRequest, checkout: string) => void;
  forget: (pr: PullRequest) => void;
};

const STORE_KEY = "pullRequestCheckouts";

export function checkoutKey(pr: PullRequest): string {
  switch (pr.host) {
    case "github.com":
      return `${pr.host}/${pr.owner}/${pr.repo}`.toLowerCase();
  }
}

const Checkouts = z.record(z.string(), RepoPath);
type Checkouts = z.infer<typeof Checkouts>;

function readCheckouts(): Checkouts {
  try {
    const result = Checkouts.safeParse(appStore().get(STORE_KEY));
    return result.success ? result.data : {};
  } catch (error) {
    console.error("Pull request checkouts unreadable, starting from none:", error);
    return {};
  }
}

function writeCheckouts(checkouts: Checkouts): void {
  try {
    appStore().set(STORE_KEY, checkouts);
  } catch (error) {
    console.error("Pull request checkouts could not be persisted:", error);
  }
}

export function storeCheckouts(): CheckoutMemory {
  return {
    get: (pr) => readCheckouts()[checkoutKey(pr)] ?? null,
    remember: (pr, checkout) => {
      const current = readCheckouts();
      const key = checkoutKey(pr);
      if (current[key] !== checkout) {
        writeCheckouts({ ...current, [key]: checkout });
      }
    },
    forget: (pr) => {
      const current = readCheckouts();
      const key = checkoutKey(pr);
      if (current[key] !== undefined) {
        writeCheckouts(Object.fromEntries(Object.entries(current).filter(([k]) => k !== key)));
      }
    },
  };
}
