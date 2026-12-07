import type { GhStatus, GitHubStatus } from "../../shared/github-posting";
import type { GitHubAuth } from "./client";
import type { CredentialVault } from "./credentials";
import type { Gh, GhState } from "./gh/gh";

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
  /** What `github:status` answers. */
  status: () => Promise<GitHubStatus>;
  /** Detect gh from scratch (`github:check-gh`), then answer the status. */
  recheck: () => Promise<GitHubStatus>;
};

export type ConnectionDeps = {
  vault: CredentialVault;
  gh: Pick<Gh, "state" | "recheck" | "forget">;
  useGh: () => boolean;
  /** The gh the reader chose in Settings, as stored, for the status; null for none. */
  chosenGh: () => string | null;
  exposedBy: () => readonly string[];
};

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
  const ghAuth = async (): Promise<GitHubAuth | null> => {
    const state = await ghState();
    return state.kind === "ready" ? { kind: "gh", login: state.login } : null;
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
    status: async () => statusWith(await ghState()),
    recheck: async () => {
      if (exposed()) {
        return statusWith(await ghState());
      }
      seen = null;
      return statusWith(await deps.gh.recheck());
    },
  };
}
