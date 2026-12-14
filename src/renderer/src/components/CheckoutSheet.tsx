import { useState, type ReactElement } from "react";
import { LoaderCircle } from "lucide-react";
import type { PullRequest } from "../../../shared/pull-request";
import type {
  PullRequestLocateResponse,
  PullRequestOperation,
} from "../../../shared/pull-request-ipc";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { pullRequestFailureMessage } from "@/lib/pull-request-failure-message";
import { answered } from "@/stores/pull-request";

// The one question a row's Review asks the first time for a repository with no known checkout:
// where the reader's copy is, or whether to clone one. Main remembers the answer per repository
// (`main/pull-request/checkouts.ts`), so the press then goes on by itself (`onFound`).

type CheckoutSheetProps = {
  pr: PullRequest | null;
  onFound: (pr: PullRequest) => void;
  onClose: () => void;
};

type SheetState =
  | { kind: "asking" }
  | { kind: "busy"; doing: "picking" }
  | { kind: "busy"; doing: "cloning"; operation: PullRequestOperation; cancelling: boolean }
  | { kind: "said"; sentence: string };

export function CheckoutSheet({ pr, onFound, onClose }: CheckoutSheetProps): ReactElement {
  const [state, setState] = useState<SheetState>({ kind: "asking" });
  const name = pr === null ? "" : `${pr.owner}/${pr.repo}`;

  const settle = (target: PullRequest, response: PullRequestLocateResponse): void => {
    if (!response.ok) {
      setState({ kind: "said", sentence: pullRequestFailureMessage(response.failure) });
      return;
    }
    switch (response.value.kind) {
      case "found":
        setState({ kind: "asking" });
        onFound(target);
        return;
      case "notFound":
        setState({ kind: "said", sentence: `That folder is not a copy of ${name}.` });
        return;
      case "canceled":
        setState({ kind: "asking" });
    }
  };

  const pick = async (): Promise<void> => {
    const bridge = window.reviewer;
    if (!bridge || pr === null) {
      return;
    }
    setState({ kind: "busy", doing: "picking" });
    settle(pr, await answered(() => bridge.pickPullRequestCheckout({ pullRequest: pr })));
  };

  const clone = async (): Promise<void> => {
    const bridge = window.reviewer;
    if (!bridge || pr === null) {
      return;
    }
    const operation = crypto.randomUUID();
    setState({ kind: "busy", doing: "cloning", operation, cancelling: false });
    settle(pr, await answered(() => bridge.clonePullRequestRepo({ pullRequest: pr, operation })));
  };

  // A clone answers `cancelled` once main has stopped it, which settles the sheet.
  const cancelClone = (operation: PullRequestOperation): void => {
    const bridge = window.reviewer;
    if (!bridge) {
      return;
    }
    setState({ kind: "busy", doing: "cloning", operation, cancelling: true });
    bridge.cancelPullRequest({ operation }).catch((error: unknown) => {
      console.error("Cancelling the clone failed:", error);
    });
  };

  const busy = state.kind === "busy";
  const cloning = state.kind === "busy" && state.doing === "cloning" ? state : null;
  return (
    <Dialog
      open={pr !== null}
      onOpenChange={(open) => {
        if (!open && !busy) {
          setState({ kind: "asking" });
          onClose();
        }
      }}
    >
      <DialogContent showCloseButton={false} className="max-w-[520px] gap-0 p-4">
        <DialogTitle className="mb-1 text-base font-semibold">
          Where is your copy of {name}?
        </DialogTitle>
        <DialogDescription className="mb-3 text-sm text-text-muted">
          {state.kind === "said"
            ? state.sentence
            : "Reviewer reviews in a separate worktree beside it. Your branch and your changes are not touched."}
        </DialogDescription>
        <div className="flex items-center gap-2">
          <Button size="sm" disabled={busy} onClick={() => void pick()}>
            {busy && state.doing === "picking" && <LoaderCircle className="animate-spin" />}
            Choose folder…
          </Button>
          <Button size="sm" variant="outline" disabled={busy} onClick={() => void clone()}>
            {busy && state.doing === "cloning" && <LoaderCircle className="animate-spin" />}
            {busy && state.doing === "cloning" ? "Cloning…" : "Clone it for me"}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className="ml-auto text-text-muted"
            disabled={cloning === null ? busy : cloning.cancelling}
            onClick={() => {
              if (cloning !== null) {
                cancelClone(cloning.operation);
                return;
              }
              setState({ kind: "asking" });
              onClose();
            }}
          >
            Cancel
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
