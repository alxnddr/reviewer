import type { ExposingSwitch, GitHubStatus } from "../../shared/github-posting";
import type { GitHubAuth } from "./client";
import type { Gh, GhState } from "./gh/gh";
import { QueueLogin, type QueueAsk } from "./queue";

// Who a GitHub call is made as — the one place that decides, so the handlers and the poster ask
// here and none of them reads gh on its own. The answer is the reader's `gh`, signed in, or
// nobody: without it every call answers `noToken` without a request.
//
// **gh's state is kept** (`gh.ts`), read again when GitHub refuses gh's sign-in or gh says it has
// none (`gh/transport.ts`). `status`, which the window asks at launch, on focus and when Settings
// opens, detects gh again whenever the kept state is not connected, so the reader who installs gh
// or signs in in Terminal sees it on coming back, with no button to press.
//
// **An exposed run does not use gh at all** (`exposure.ts`): not for posting, which is refused,
// and not for reads either. gh's token never enters this process, but what a debugging switch
// hands another program is the window, and through it everything the reader's gh can read. So on
// such a run nothing spawns gh, not even to detect it, and the status is `exposed`.
//
// **The window is told when the status it holds is out of date** (`changed`, which `handlers.ts`
// sends as `IpcEvent.githubConnectionChanged`, carrying nothing). A run that finds gh's state
// stale (`Gh.onStale`) has the status computed again at once, and every call that reads gh's
// state holds what it read up to what the window was last answered or told (`told`); when it
// differs (`connectionChanged`), the window is told once, within `TELL_COALESCE_MS`. A window that
// has never asked is not told anything: it asks at launch.

export type GitHubConnection = {
  /** The credential a call is made with, or null for none. */
  authFor: () => Promise<GitHubAuth | null>;
  /** Whom the review queue asks about, and as whom: the reader's `gh` and its login, or nobody. */
  queueAsk: () => Promise<QueueAsk>;
  /** What `github:status` answers, gh detected again first when it was not connected. */
  status: () => Promise<GitHubStatus>;
};

export type ConnectionDeps = {
  gh: Pick<Gh, "state" | "forget" | "onStale">;
  exposedBy: () => readonly ExposingSwitch[];
  /** Tells the window the status it holds is out of date. Carries nothing. */
  changed: () => void;
};

/** How long a found change waits before the window is told, so the calls one action makes (Post
 * all's reads) tell it once. */
export const TELL_COALESCE_MS = 50;

/** Whether `after` describes another connection than `before`: another state, or another login
 * (without case, as GitHub compares them). */
export function connectionChanged(before: GitHubStatus, after: GitHubStatus): boolean {
  const describe = (status: GitHubStatus): string => {
    switch (status.kind) {
      case "notInstalled":
      case "tooOld":
      case "signedOut":
        return status.kind;
      case "connected":
        return `connected:${status.login.toLowerCase()}`;
      case "exposed":
        return `exposed:${status.by.join(",")}`;
    }
  };
  return describe(before) !== describe(after);
}

/** gh's state as the window may know it: no version, no path. */
export function statusOf(state: GhState): GitHubStatus {
  switch (state.kind) {
    case "missing":
      return { kind: "notInstalled" };
    case "tooOld":
    case "signedOut":
      return { kind: state.kind };
    case "ready":
      return { kind: "connected", login: state.login };
  }
}

export function createGitHubConnection(deps: ConnectionDeps): GitHubConnection {
  /** The status the window was last answered or told; null until it first asks. */
  let told: GitHubStatus | null = null;
  /** The status the latest read of gh's state came to. */
  let latest: GitHubStatus | null = null;
  let telling = false;
  /** The detection `status` started while gh was not connected, until it answers. Asks made
   * meanwhile (focus comes back often) share it rather than each starting another. */
  let detecting: Promise<GhState> | null = null;
  const tell = (): void => {
    telling = false;
    if (told !== null && latest !== null && connectionChanged(told, latest)) {
      told = latest;
      deps.changed();
    }
  };
  /** Keeps `status` as the latest, and tells the window when it is not what the window holds. */
  const found = (status: GitHubStatus): void => {
    latest = status;
    if (!telling && told !== null && connectionChanged(told, status)) {
      telling = true;
      setTimeout(tell, TELL_COALESCE_MS);
    }
  };
  /** `status` is going to the window as an answer. */
  const answered = (status: GitHubStatus): GitHubStatus => {
    told = status;
    latest = status;
    return status;
  };
  /** The exposed status, or null on a run gh may be used on. */
  const exposed = (): GitHubStatus | null => {
    const [first, ...rest] = deps.exposedBy();
    return first === undefined ? null : { kind: "exposed", by: [first, ...rest] };
  };
  /** gh's state, or null on an exposed run, which asks gh nothing. */
  const ghState = (): Promise<GhState | null> =>
    exposed() === null ? deps.gh.state() : Promise.resolve(null);
  const ghAuth = async (): Promise<GitHubAuth | null> => {
    const state = await ghState();
    if (state === null) {
      return null;
    }
    found(statusOf(state));
    return state.kind === "ready" ? { kind: "gh", login: state.login } : null;
  };
  deps.gh.onStale(() => {
    ghState().then(
      (state) => {
        if (state !== null) {
          found(statusOf(state));
        }
      },
      (error: unknown) => console.error("Reading gh's sign-in again failed:", error),
    );
  });

  return {
    authFor: ghAuth,
    queueAsk: async () => {
      const auth = await ghAuth();
      // gh's login was held to this alphabet when its sign-in was read (`gh.ts`); parsed again
      // here because the search takes only a `QueueLogin`.
      const login = QueueLogin.safeParse(auth?.login);
      return auth !== null && login.success
        ? { kind: "me", auth, login: login.data }
        : { kind: "nobody" };
    },
    status: async () => {
      const refused = exposed();
      if (refused !== null) {
        return answered(refused);
      }
      if (latest?.kind === "connected") {
        return answered(statusOf(await deps.gh.state()));
      }
      if (detecting === null) {
        deps.gh.forget();
        detecting = deps.gh.state().finally(() => {
          detecting = null;
        });
      }
      return answered(statusOf(await detecting));
    },
  };
}
