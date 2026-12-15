import * as z from "zod";
import type { GhVersion } from "../../../shared/github-posting";
import { GitHubOwner } from "../../../shared/pull-request";

export type GhState =
  | { kind: "missing" }
  | { kind: "tooOld" }
  | { kind: "signedOut" }
  | { kind: "ready"; login: string; version: GhVersion };

const AuthEntry = z.object({
  state: z.string(),
  active: z.boolean().optional(),
  login: z.string().optional(),
});
const AuthStatus = z.object({ hosts: z.record(z.string(), z.array(AuthEntry)) });

// With --json, gh exits 0 whatever the sign-in state; read the state, never the exit code.
export function stateFromAuthStatus(stdout: string, version: GhVersion): GhState {
  let raw: unknown;
  try {
    raw = JSON.parse(stdout);
  } catch {
    return { kind: "signedOut" };
  }
  const status = AuthStatus.safeParse(raw);
  if (!status.success) {
    return { kind: "signedOut" };
  }
  const entries = status.data.hosts["github.com"] ?? [];
  const entry = entries.find((candidate) => candidate.active === true) ?? entries[0];
  const login = GitHubOwner.safeParse(entry?.login);
  return entry?.state === "success" && login.success
    ? { kind: "ready", login: login.data, version }
    : { kind: "signedOut" };
}
