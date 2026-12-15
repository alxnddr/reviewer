import type { ExposingSwitch, GitHubStatus } from "../../shared/github-posting";
import type { GitHubAuth } from "./client";
import type { GhState } from "./gh/auth-status";
import type { Gh } from "./gh/gh";
import { QueueLogin, type QueueAsk } from "./queue";

export type GitHubConnection = {
  authFor: () => Promise<GitHubAuth | null>;
  queueAsk: () => Promise<QueueAsk>;
  status: () => Promise<GitHubStatus>;
};

export type ConnectionDeps = {
  gh: Pick<Gh, "state" | "forget" | "onStale">;
  exposedBy: () => readonly ExposingSwitch[];
  changed: () => void;
};

export const TELL_COALESCE_MS = 50;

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
  let told: GitHubStatus | null = null;
  let latest: GitHubStatus | null = null;
  let telling = false;
  let detecting: Promise<GhState> | null = null;
  const tell = (): void => {
    telling = false;
    if (told !== null && latest !== null && connectionChanged(told, latest)) {
      told = latest;
      deps.changed();
    }
  };
  const found = (status: GitHubStatus): void => {
    latest = status;
    if (!telling && told !== null && connectionChanged(told, status)) {
      telling = true;
      setTimeout(tell, TELL_COALESCE_MS);
    }
  };
  const answered = (status: GitHubStatus): GitHubStatus => {
    told = status;
    latest = status;
    return status;
  };
  const exposed = (): GitHubStatus | null => {
    const [first, ...rest] = deps.exposedBy();
    return first === undefined ? null : { kind: "exposed", by: [first, ...rest] };
  };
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
