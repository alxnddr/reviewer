import type { GhStatus } from "../../../shared/github-posting";

/** What the start tab draws in its Pull requests column, from the reader's gh as main reports it:
 * the queue, the connect panel at one of its two steps, or a sentence alone for a run that may
 * not use gh. The one place a gh state becomes a layout. */
export type StartConnection =
  | { kind: "unknown" }
  | { kind: "connected"; login: string }
  | { kind: "notInstalled"; tooOld: boolean }
  | { kind: "notSignedIn" }
  | { kind: "unavailable" };

export function startConnection(gh: GhStatus | null): StartConnection {
  if (gh === null) {
    return { kind: "unknown" };
  }
  switch (gh.kind) {
    case "ready":
      return { kind: "connected", login: gh.login };
    case "missing":
      return { kind: "notInstalled", tooOld: false };
    case "tooOld":
      return { kind: "notInstalled", tooOld: true };
    case "signedOut":
      return { kind: "notSignedIn" };
    case "off":
      return { kind: "unavailable" };
  }
}
