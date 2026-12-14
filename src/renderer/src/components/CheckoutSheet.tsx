import { useState, type ReactElement } from "react";
import { LoaderCircle } from "lucide-react";
import type { PullRequest } from "../../../shared/pull-request";
import type { PullRequestLocateResponse } from "../../../shared/pull-request-ipc";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { pullRequestFailureMessage } from "@/lib/pull-request-failure-message";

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
  | { kind: "busy"; doing: "picking" | "cloning" }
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
    settle(pr, await bridge.pickPullRequestCheckout({ pullRequest: pr }));
  };

  const clone = async (): Promise<void> => {
    const bridge = window.reviewer;
    if (!bridge || pr === null) {
      return;
    }
    setState({ kind: "busy", doing: "cloning" });
    settle(
      pr,
      await bridge.clonePullRequestRepo({ pullRequest: pr, operation: crypto.randomUUID() }),
    );
  };

  const busy = state.kind === "busy";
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
        <DialogTitle className="mb-1 text-[13.5px] font-semibold">
          Where is your copy of {name}?
        </DialogTitle>
        <DialogDescription className="mb-3 text-[12.5px] text-text-muted">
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
            disabled={busy}
            onClick={() => {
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
