import type { ExposingSwitch, GhStatus, GitHubStatus } from "../../shared/github-posting";
import type { GitHubAuth } from "./client";
import type { CredentialVault } from "./credentials";
import type { Gh, GhState } from "./gh/gh";
import { QueueLogin, type QueueAsk } from "./queue";

// Who a GitHub call is made as — the one place that decides, so the handlers and the poster ask
// here and none of them reads the vault or gh on its own.
//
// **The order** (`authFor(owner)`): a token the reader pasted for that owner, then the reader's
// `gh`, then a classic token, then none. A pasted owner token comes first because it is the
// reader's explicit choice for that owner — narrower than gh's, and what they set up for a
// repository gh's account cannot see (another account's organisation, SSO). gh comes before a
// classic token because it signs in as the reader with whatever reach they gave it, where a
// classic token here is `public_repo` only. None is anonymous for a read and `noToken` for a post.
//
// **The inbox** (`inboxAsk`) asks as the reader when gh is ready: `review-requested:@me`, signed
// in, so it lists private repositories too, and needs no username typed into Settings. Without gh
// it is the anonymous search by the login in Settings, public repositories only, as before; with
// neither there is nobody to ask about, and the inbox answers `noLogin` without a request. The
// pasted tokens stay out of it: a fine-grained token covers one owner and would quietly narrow
// the inbox to it (`handlers.ts`).
//
// **The review queue** (`queueAsk`) is asked only as the reader's `gh`, under the login it is
// signed in as: it is one GraphQL search, which GitHub answers nobody anonymously, and a pasted
// token stays out of it for the inbox's reason. Without a ready gh there is nobody, and the queue
// answers `noToken` without a request (`queue.ts`).
//
// **gh's state is kept** (`gh.ts`), read again when GitHub refuses gh's sign-in or gh says it has
// none (`gh/transport.ts`), and dropped when the setting that decides it changes — `useGh`, read
// here at each ask, so turning it off in Settings takes effect on the next call without a
// restart — and when the reader chooses another gh or resets the choice (`handlers.ts`).
//
// **An exposed run does not use gh at all** (`exposure.ts`): not for posting, which is refused
// for every credential, and not for reads either. gh's token never enters this process, but what
// a debugging switch hands another program is the window, and through it everything the reader's
// gh can read — private repositories included, for a process another user on this Mac runs. So
// on such a run `authFor` and the inbox never ask gh, nothing spawns it, not even to detect it,
// and the status says `off`; Settings leads with the exposed sentence whatever gh says.
//
// **The window is told when the status it holds is out of date** (`changed`, which `handlers.ts`
// sends as `IpcEvent.githubConnectionChanged`, carrying nothing). The window learns the status
// only by asking, and it asks at launch, when Settings opens, after Check again and on focus — so
// a post GitHub refused because gh's sign-in is gone would otherwise leave Post on every card
// and "Connected through gh" in Settings until one of those. A run that finds gh's state stale
// (`Gh.onStale`) has the status computed again at once, and every call that reads gh's state
// (`authFor`, `inboxAsk`, which read it again after `REVERIFY_MS`) holds what it read up to what
// the window was last answered or told (`told`); when the description differs
// (`connectionChanged`), the window is told once, within `TELL_COALESCE_MS`, however many calls
// found it. Telling counts as the window knowing, and the window's re-ask through `status` is an
// answer that resets `told` to what it already knows, so nothing it does can tell it again. A
// window that has never asked is not told anything: it asks at launch.

/** The inbox's question: the signed-in reader's requests, asked with their sign-in; the login's,
 * asked anonymously; or nobody's — no `gh` and no username in Settings. */
export type InboxAsk =
  | { kind: "me"; auth: GitHubAuth }
  | { kind: "login"; login: string }
  | { kind: "nobody" };

export type GitHubConnection = {
  /** The credential a call about `owner`'s repository is made with, or null for none. */
  authFor: (owner: string) => Promise<GitHubAuth | null>;
  /** Whom the inbox asks about, and as whom. `login` is the username in Settings, if any. */
  inboxAsk: (login: string | undefined) => Promise<InboxAsk>;
  /** Whom the review queue asks about, and as whom: the reader's `gh` and its login, or nobody. */
  queueAsk: () => Promise<QueueAsk>;
  /** What `github:status` answers. */
  status: () => Promise<GitHubStatus>;
  /** Detect gh from scratch (`github:check-gh`), then answer the status. */
  recheck: () => Promise<GitHubStatus>;
};

export type ConnectionDeps = {
  vault: CredentialVault;
  gh: Pick<Gh, "state" | "recheck" | "forget" | "onStale">;
  useGh: () => boolean;
  /** The gh the reader chose in Settings, as stored, for the status; null for none. */
  chosenGh: () => string | null;
  exposedBy: () => readonly ExposingSwitch[];
  /** Tells the window the status it holds is out of date. Carries nothing. */
  changed: () => void;
};

/** How long a found change waits before the window is told, so the calls one action makes (Post
 * all's reads, the inbox beside the activity) tell it once. */
export const TELL_COALESCE_MS = 50;

/** The part of a status the window draws from, as one comparable string: gh's state (a login
 * without case, as GitHub compares them), the tokens as a set, the chosen gh and the switches. */
function describe(status: GitHubStatus): string {
  const { gh } = status;
  const ghPart = ((): string => {
    switch (gh.kind) {
      case "off":
      case "missing":
      case "tooOld":
        return gh.kind;
      case "signedOut":
        return `signedOut:${gh.why}`;
      case "ready":
        return `ready:${gh.login.toLowerCase()}`;
    }
  })();
  const tokens = status.tokens
    .map((token) =>
      [token.kind, token.owner?.toLowerCase() ?? "", token.login.toLowerCase()].join(":"),
    )
    .toSorted();
  return JSON.stringify([ghPart, tokens, status.chosenGh ?? null, status.exposedBy]);
}

/** Whether `after` describes another connection than `before`: another gh state or login, another
 * set of tokens, another chosen gh, other switches. */
export function connectionChanged(before: GitHubStatus, after: GitHubStatus): boolean {
  return describe(before) !== describe(after);
}

/** gh's state as the window may know it: no version, no path. */
export function ghStatusOf(state: GhState): GhStatus {
  switch (state.kind) {
    case "off":
    case "missing":
    case "tooOld":
      return { kind: state.kind };
    case "signedOut":
      return { kind: "signedOut", why: state.why };
    case "ready":
      return { kind: "ready", login: state.login };
  }
}

export function createGitHubConnection(deps: ConnectionDeps): GitHubConnection {
  let seen: boolean | null = null;
  /** The status the window was last answered or told; null until it first asks. */
  let told: GitHubStatus | null = null;
  /** The status the latest read of gh's state came to. */
  let latest: GitHubStatus | null = null;
  let telling = false;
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
  const exposed = (): boolean => deps.exposedBy().length > 0;
  /** gh's state, detected again when the setting that decides it changed since it was kept —
   * and `off`, asking gh nothing, on an exposed run. */
  const ghState = (): Promise<GhState> => {
    if (exposed()) {
      return Promise.resolve({ kind: "off" });
    }
    const useGh = deps.useGh();
    if (seen !== null && seen !== useGh) {
      deps.gh.forget();
    }
    seen = useGh;
    return deps.gh.state();
  };
  const statusWith = (state: GhState): GitHubStatus => {
    const chosen = deps.chosenGh();
    return {
      tokens: deps.vault.status(),
      gh: ghStatusOf(state),
      ...(chosen === null ? {} : { chosenGh: chosen }),
      exposedBy: [...deps.exposedBy()],
    };
  };
  const ghAuth = async (): Promise<GitHubAuth | null> => {
    const state = await ghState();
    found(statusWith(state));
    return state.kind === "ready" ? { kind: "gh", login: state.login } : null;
  };
  deps.gh.onStale(() => {
    ghState().then(
      (state) => found(statusWith(state)),
      (error: unknown) => console.error("Reading gh's sign-in again failed:", error),
    );
  });

  return {
    authFor: async (owner) =>
      deps.vault.ownerAuth(owner) ?? (await ghAuth()) ?? deps.vault.classicAuth(),
    inboxAsk: async (login) => {
      const auth = await ghAuth();
      if (auth !== null) {
        return { kind: "me", auth };
      }
      return login === undefined ? { kind: "nobody" } : { kind: "login", login };
    },
    queueAsk: async () => {
      const auth = await ghAuth();
      // gh's login was held to this alphabet when its sign-in was read (`gh.ts`); parsed again
      // here because the search takes only a `QueueLogin`.
      const login = QueueLogin.safeParse(auth?.kind === "gh" ? auth.login : undefined);
      return auth !== null && login.success
        ? { kind: "me", auth, login: login.data }
        : { kind: "nobody" };
    },
    status: async () => answered(statusWith(await ghState())),
    recheck: async () => {
      if (exposed()) {
        return answered(statusWith(await ghState()));
      }
      seen = null;
      return answered(statusWith(await deps.gh.recheck()));
    },
  };
}
