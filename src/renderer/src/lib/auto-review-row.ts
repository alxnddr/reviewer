import type { AgentCommandStatus } from "../../../shared/agent-command-ipc";
import {
  autoReviewAllowed,
  limitsOf,
  looser,
  type AutoReviewSkip,
  type AutoReviewSkipped,
  type AutoStart,
} from "../../../shared/auto-review";
import type { AutoReviewStatus } from "../../../shared/queue-watch-ipc";
import {
  AUTO_REVIEW_SENDERS_MAX,
  AutoReviewSender,
  StoredAutoReview,
  type AutoReviewSettings,
  type QueueWatchEvery,
} from "../../../shared/settings";
import { pullRequestName } from "./pull-request-names";
import { shortAge } from "./relative-time";

// Settings ▸ GitHub's "Review automatically": which state the row is in, and its words. Main is the
// one that runs a review (`main/queue-watch/auto-review.ts`) and refuses one it cannot run; this
// only says so beforehand, from the same facts: the background check is on, "When you press
// Review" runs a command this run of the app runs, and the reader confirmed that command and these
// limits in main's own dialog.

/** Why Review automatically cannot run now. */
export type AutoReviewBlocked = "watchOff" | "noCommand" | "exposed";

export type AutoReviewRowState =
  | { kind: "off" }
  /** Cannot run; the toggle shows the stored choice, and the line says what to change. */
  | { kind: "blocked"; why: AutoReviewBlocked; on: boolean }
  /** On, but main has no confirmation of this command with these limits, so it starts nothing. */
  | { kind: "unconfirmed" }
  | { kind: "on"; status: AutoReviewStatus | null };

export function autoReviewRowState(input: {
  settings: AutoReviewSettings;
  watch: QueueWatchEvery;
  command: AgentCommandStatus | null;
  status: AutoReviewStatus | null;
}): AutoReviewRowState {
  const blocked = blockedBy(input.watch, input.command);
  if (blocked !== null) {
    return { kind: "blocked", why: blocked, on: input.settings.on };
  }
  if (!input.settings.on) {
    return { kind: "off" };
  }
  const { status, command } = input;
  return status !== null &&
    !autoReviewAllowed(input.settings, status.consent, command?.command ?? null)
    ? { kind: "unconfirmed" }
    : { kind: "on", status };
}

/** Whether going from `current` to `next` needs main's dialog: turning it on, or any limit
 * loosened. Main answers at once when what the reader confirmed already covers `next`. */
export function asksMain(current: AutoReviewSettings, next: AutoReviewSettings): boolean {
  return next.on && (!current.on || looser(limitsOf(next), limitsOf(current)));
}

export const UNCONFIRMED_SENTENCE =
  "Reviewer won't review on its own until you confirm your command and these limits.";

function blockedBy(
  watch: QueueWatchEvery,
  command: AgentCommandStatus | null,
): AutoReviewBlocked | null {
  if (command?.off?.kind === "exposed") {
    return "exposed";
  }
  if (watch === "off") {
    return "watchOff";
  }
  return command === null || command.command === null || command.off !== null ? "noCommand" : null;
}

export function blockedSentence(why: AutoReviewBlocked): string {
  switch (why) {
    case "watchOff":
      return "Turn on Tell me when a review is requested first: Reviewer reviews what that check finds.";
    case "noCommand":
      return "Set a command under When you press Review first: Reviewer runs it for you.";
    case "exposed":
      return "Off for this run of Reviewer, which another program could drive.";
  }
}

/** `2 of 3 today`. */
export function todaySentence(today: number, perDay: number): string {
  return `${Math.min(today, perDay)} of ${perDay} today`;
}

/** The last review started automatically, and how long ago. */
export function lastStartSentence(last: AutoStart, now: Date): string {
  const age = shortAge(last.at, now);
  return `Last: ${pullRequestName(last.pullRequest)}, ${age === "now" ? "just now" : `${age} ago`}`;
}

const LINES = new Intl.NumberFormat("en");

/** Why a pull request was skipped, after its name. */
function skipReason(skip: AutoReviewSkip): string {
  switch (skip.kind) {
    case "draft":
      return "a draft";
    case "notFrom":
      return skip.author === null
        ? "its author isn't on your list"
        : `from ${skip.author}, who isn't on your list`;
    case "tooLarge":
      return `${LINES.format(skip.lines)} lines, over your ${LINES.format(skip.max)}`;
    case "sizeUnknown":
      return "GitHub didn't say how big it is";
    case "noBase":
      return "GitHub named no base branch";
    case "dailyCap":
      return `your ${skip.perDay} for today were used`;
    case "oneAtATime":
      return "another review was still running";
    case "noCheckout":
      return `no copy of ${skip.pullRequest.owner}/${skip.pullRequest.repo} on this Mac`;
    case "fetchFailed":
      return "fetching it failed";
    case "commandRefused":
      return "your command didn't start";
  }
}

/** Whether `skip` is a start main tried and could not finish. */
function triedToStart(skip: AutoReviewSkip): boolean {
  switch (skip.kind) {
    case "noCheckout":
    case "fetchFailed":
    case "commandRefused":
      return true;
    case "draft":
    case "notFrom":
    case "tooLarge":
    case "sizeUnknown":
    case "noBase":
    case "dailyCap":
    case "oneAtATime":
      return false;
  }
}

/** `Skipped acme/api #41: 1,240 lines, over your 800, and 2 more.` */
export function skipSentence({ skip, more }: AutoReviewSkipped): string {
  const verb = triedToStart(skip) ? "Couldn't start" : "Skipped";
  const rest = more === 0 ? "" : `, and ${more} more`;
  return `${verb} ${pullRequestName(skip.pullRequest)}: ${skipReason(skip)}${rest}.`;
}

/** `stored` with `change` applied: a knob set to `undefined` goes back to its default, and a record
 * with no choice left is no key at all, as every other setting's reset is. */
export function autoReviewPatch(
  stored: StoredAutoReview | undefined,
  change: Partial<StoredAutoReview>,
): StoredAutoReview | undefined {
  const next: StoredAutoReview = { ...stored, ...change };
  const kept = Object.fromEntries(Object.entries(next).filter(([, value]) => value !== undefined));
  const read = StoredAutoReview.safeParse(kept);
  return read.success && Object.keys(read.data).length > 0 ? read.data : undefined;
}

/** The names "Only these people" holds, read from what the reader typed: logins and `org/team`
 * slugs separated by commas or spaces, each once; `left` is what is neither. */
export function readSenders(text: string): { senders: AutoReviewSender[]; left: string[] } {
  const senders: AutoReviewSender[] = [];
  const left: string[] = [];
  for (const word of text.split(/[\s,]+/u).filter((each) => each !== "")) {
    // A team's slug is lowercase on GitHub, whatever its display name.
    const typed = word.replace(/^@/u, "");
    const slash = typed.indexOf("/");
    const name = slash === -1 ? typed : typed.slice(0, slash) + typed.slice(slash).toLowerCase();
    const read = AutoReviewSender.safeParse(name);
    if (!read.success) {
      left.push(word);
    } else if (!senders.some((sender) => sender.toLowerCase() === name.toLowerCase())) {
      senders.push(read.data);
    }
  }
  return { senders: senders.slice(0, AUTO_REVIEW_SENDERS_MAX), left };
}
