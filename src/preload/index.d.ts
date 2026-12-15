import type { ReviewerBridge } from "../shared/ipc";

declare global {
  interface Window {
    reviewer?: ReviewerBridge;
  }
}

// oxlint-disable-next-line unicorn/require-module-specifiers -- the empty export is what makes this ambient file a module, without which `declare global` is not legal
export {};
