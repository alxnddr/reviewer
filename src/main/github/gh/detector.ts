import type { GhVersion } from "../../../shared/github-posting";
import type { GhState } from "./auth-status";
import type { ShellEnv } from "./shell-env";

export const REVERIFY_MS = 5 * 60 * 1000;

export type Target = { path: string; env: Record<string, string> };

export type Detection = { state: GhState; target: Target | null; verifiedAt: number };

export type DetectorProbe = {
  shellEnv: (signal: AbortSignal) => Promise<ShellEnv>;
  detect: (shell: Promise<ShellEnv>) => Promise<Detection>;
  verify: (target: Target, version: GhVersion) => Promise<Detection>;
  now: () => number;
};

export type Detector = {
  detection: () => Promise<Detection>;
  forget: () => void;
  markStale: () => void;
  stopProbe: () => void;
};

export function createDetector(probe: DetectorProbe): Detector {
  let shell: Promise<ShellEnv> | null = null;
  let shellAsking: AbortController | null = null;
  let current: Promise<Detection> | null = null;
  let settled: Detection | null = null;
  let stale = false;
  const shellOnce = (): Promise<ShellEnv> => {
    if (shell === null) {
      // A probe's signal is kept until quit: a shell it timed out may still be inside its grace.
      shellAsking?.abort();
      const controller = new AbortController();
      shellAsking = controller;
      shell = probe.shellEnv(controller.signal);
    }
    return shell;
  };
  const adopt = (next: Promise<Detection>): Promise<Detection> => {
    current = next;
    settled = null;
    void next.then((detection) => {
      if (current === next) {
        settled = detection;
      }
    });
    return next;
  };
  return {
    detection: () => {
      if (current === null) {
        return adopt(probe.detect(shellOnce()));
      }
      const kept = settled;
      if (
        kept?.target != null &&
        kept.state.kind === "ready" &&
        (stale || probe.now() - kept.verifiedAt >= REVERIFY_MS)
      ) {
        stale = false;
        return adopt(probe.verify(kept.target, kept.state.version));
      }
      return current;
    },
    forget: () => {
      current = null;
      settled = null;
      stale = false;
    },
    markStale: () => {
      stale = true;
    },
    stopProbe: () => shellAsking?.abort(),
  };
}
