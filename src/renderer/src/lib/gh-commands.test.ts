import { describe, expect, it } from "vitest";
import type { GhStatus } from "../../../shared/github-posting";
import { githubStatus } from "../stores/__fixtures__/github";
import {
  GH_REFRESH,
  GH_SHOW_STATUS,
  GH_SIGN_IN,
  GH_UPGRADE,
  ghCommandFor,
  ghDiagnosticFor,
} from "./gh-commands";
import { connectionLine } from "./github-connection";
import { postStoppedMessage } from "./github-failure-message";

// One state, one command. Settings ▸ GitHub's line and the sentence a refused post shows are
// written in two modules, and the reader sees them side by side: the rail says why the post was
// refused while Settings says what gh's state is now. Each names the command it asks for, and this
// suite holds that both name the same one for every state gh can be in, so neither can drift.

type SignedOutWhy = Extract<GhStatus, { kind: "signedOut" }>["why"];

/** Every `why` a signed-out gh carries; a new one is a compile error here until it is listed. */
const SIGNED_OUT: { [Why in SignedOutWhy]: GhStatus } = {
  none: { kind: "signedOut", why: "none" },
  error: { kind: "signedOut", why: "error" },
  timeout: { kind: "signedOut", why: "timeout" },
  refreshExpired: { kind: "signedOut", why: "refreshExpired" },
};

/** Every state main can report for gh, by kind; a new kind is a compile error until it is here. */
const EVERY_STATE: { [Kind in GhStatus["kind"]]: readonly GhStatus[] } = {
  off: [{ kind: "off" }],
  missing: [{ kind: "missing" }],
  tooOld: [{ kind: "tooOld" }],
  signedOut: Object.values(SIGNED_OUT),
  ready: [{ kind: "ready", login: "octocat" }],
};
const STATES = Object.values(EVERY_STATE).flat();

const COMMANDS = [GH_SIGN_IN, GH_REFRESH, GH_UPGRADE, GH_SHOW_STATUS];

/** The commands from `COMMANDS` that `text` names. */
function commandsIn(text: string): string[] {
  return COMMANDS.filter((command) => text.includes(command));
}

/** What the rail says for a post refused because GitHub did not accept gh's sign-in. */
const REFUSED_SIGN_IN = postStoppedMessage(
  { failure: { code: "unauthorized" }, asked: 1, posted: 0, failed: 1, unreached: 0 },
  { kind: "gh", login: "octocat" },
);

describe("the command each gh state asks for", () => {
  // A state names at most one command: its way out, or, when it has none, the one that shows
  // what gh says for itself.
  it.each(STATES)("is the one Settings ▸ GitHub names and offers to copy, for %o", (gh) => {
    const line = connectionLine(githubStatus({ gh }));
    const command = ghCommandFor(gh) ?? ghDiagnosticFor(gh);
    const copied = line.actions.flatMap((action) =>
      action.kind === "copyCommand" ? [action.command] : [],
    );
    expect(commandsIn(line.sentence)).toEqual(command === null ? [] : [command]);
    expect(copied).toEqual(command === null ? [] : [command]);
  });

  // A refused sign-in leaves gh signed out, by whatever why `auth status` then gives: main reads
  // it again after the 401. Every such state that asks for a command asks for the one the refused
  // post named.
  it.each(STATES.filter((gh) => ghCommandFor(gh)?.startsWith("gh auth") === true))(
    "is the one a refused sign-in's sentence names, for %o",
    (gh) => {
      expect(commandsIn(REFUSED_SIGN_IN)).toEqual([ghCommandFor(gh)]);
    },
  );

  it("is gh auth login for every sign-in that is gone, and nothing for a check that timed out", () => {
    expect(Object.values(SIGNED_OUT).map((gh) => ghCommandFor(gh))).toEqual([
      GH_SIGN_IN,
      GH_SIGN_IN,
      null,
      GH_SIGN_IN,
    ]);
  });

  it("shows gh's own status only for a check that timed out", () => {
    expect(STATES.map((gh) => ghDiagnosticFor(gh))).toEqual(
      STATES.map((gh) => (gh.kind === "signedOut" && gh.why === "timeout" ? GH_SHOW_STATUS : null)),
    );
  });
});
