import {
  limitsOf,
  looser,
  type AutoReviewConsent,
  type AutoReviewLimits,
} from "../../shared/auto-review";
import type { AutoReviewConfirmResponse } from "../../shared/queue-watch-ipc";
import type { AutoReviewFrom, AutoReviewMaxLines, AutoReviewSettings } from "../../shared/settings";
import type { ConfirmationDialog } from "../agent-command/handlers";

// Review automatically runs the reader's command with no press, so turning it on is confirmed in
// main's own dialog, as the command itself is: `autoReview` is a `Settings` key the window writes,
// and script in the window could otherwise turn it on with any limits. Main keeps what the reader
// confirmed (the line and the limits) in its own key, and reviews on its own only within it
// (`shared/auto-review.ts`'s `autoReviewAllowed`). Electron-free, the store and the dialog handed
// in.

export type ConsentStore = {
  read: () => AutoReviewConsent | null;
  write: (consent: AutoReviewConsent | null) => void;
};

export type AutoReviewConsentDeps = {
  store: ConsentStore;
  /** The line main would run, or null for none this run of the app runs. */
  line: () => string | null;
  exposed: () => boolean;
  confirm: (dialog: ConfirmationDialog) => Promise<boolean>;
};

export type AutoReviewConsentHandlers = {
  current: () => AutoReviewConsent | null;
  /** Main's dialog for `limits`, unless what the reader confirmed already covers them. */
  confirm: (limits: AutoReviewLimits) => Promise<AutoReviewConfirmResponse>;
  /** After the window wrote its settings: off forgets the consent, and a tighter setting narrows
   * it, so loosening again asks again. */
  followSettings: (settings: AutoReviewSettings) => void;
};

const NAMES_IN_QUESTION = 3;
const LINES = new Intl.NumberFormat("en");

function fromWords(from: AutoReviewFrom): string {
  switch (from.kind) {
    case "anyone":
      return "from anyone";
    case "only": {
      const { senders } = from;
      if (senders.length === 0) {
        return "from no one yet";
      }
      if (senders.length > NAMES_IN_QUESTION) {
        return `from the ${senders.length} people and teams you named`;
      }
      return senders.length === 1
        ? `from ${senders[0]}`
        : `from ${senders.slice(0, -1).join(", ")} or ${senders.at(-1)}`;
    }
  }
}

function linesWords(maxLines: AutoReviewMaxLines): string {
  return maxLines === "off" ? "of any size" : `up to ${LINES.format(maxLines)} changed lines`;
}

/** The dialog for `limits`: the question with the limits in it, then the line, verbatim. */
export function autoReviewDialog(line: string, limits: AutoReviewLimits): ConfirmationDialog {
  const again = limits.newCommits ? ", and again when new commits are pushed" : "";
  const named =
    limits.from.kind === "only" && limits.from.senders.length > NAMES_IN_QUESTION
      ? [`Named: ${limits.from.senders.join(", ")}.`]
      : [];
  return {
    message: `Run this command on its own for new review requests ${fromWords(limits.from)}, ${linesWords(limits.maxLines)}, at most ${limits.perDay} a day${again}?`,
    detail: [
      line,
      ...named,
      "Reviewer runs it without a press, when its background check finds a new request, in that pull request's worktree. One review at a time.",
      "Reviewer asks in this separate window so that only you can let it run a command on its own.",
    ].join("\n\n"),
    buttons: ["Review Automatically", "Cancel"],
  };
}

export function createAutoReviewConsent(deps: AutoReviewConsentDeps): AutoReviewConsentHandlers {
  return {
    current: () => deps.store.read(),
    confirm: async (limits) => {
      if (deps.exposed()) {
        return { ok: false, code: "exposed" };
      }
      const line = deps.line();
      if (line === null) {
        return { ok: false, code: "noCommand" };
      }
      const kept = deps.store.read();
      if (kept !== null && kept.line === line && !looser(limits, kept.limits)) {
        return { ok: true, consent: kept };
      }
      if (!(await deps.confirm(autoReviewDialog(line, limits)))) {
        return { ok: false, code: "cancelled" };
      }
      const consent = { line, limits };
      deps.store.write(consent);
      return { ok: true, consent };
    },
    followSettings: (settings) => {
      const kept = deps.store.read();
      if (kept === null) {
        return;
      }
      if (!settings.on) {
        deps.store.write(null);
        return;
      }
      const limits = limitsOf(settings);
      if (!looser(limits, kept.limits) && looser(kept.limits, limits)) {
        deps.store.write({ ...kept, limits });
      }
    },
  };
}
