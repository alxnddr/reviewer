import { useEffect, type ReactElement } from "react";
import { LoaderCircle } from "lucide-react";
import type { CliInstallProblem } from "../../../shared/cli";
import { Button } from "@/components/ui/button";
import { GLASS_DIVIDER, GLASS_PRIMARY } from "@/components/Glass";
import { cn } from "@/lib/utils";
import { cliNoticeShowing, useOnboardingStore } from "@/stores/onboarding";

// The standing notice that the app has no way in.
//
// Everything Reviewer shows arrives through `rvw`: without it on the PATH the window is a
// diff viewer that no agent can reach, and the reader has no way to discover that from the
// inside — the app looks like it is working. So the condition is checked at every launch and
// every time the window comes back to the front, and while it holds, it is said.
//
// A glass pill, not a solid bar: this is not an event that happened (the failure bars in the
// shell's banner slot are, and they dock as solid strips because they are gone as soon as they
// are read) — it is a condition that lasts as long as it is true, and a strip with a rule under
// it would draw a permanent line across the top of someone's diff for the duration.
//
// **In the content well's flow, never laid over it.** It used to float, fixed over the top of
// the pane, so that nothing moved for it. But the top of the pane is where every surface puts
// the first thing the reader came for — the overview's pull request line and title, a layer's
// header or the diff's first file, the start screen's heading — and none of them can scroll
// above the top, so a pill there covered each of them for as long as the condition held (seen on
// the overview, whose pull request line sat under the pill whole). So it takes its own height at
// the top of the well (`AppShell`'s `notice` slot), on the surfaces' own colour so no band or
// rule shows, and the surface starts under it. The rail is not pushed down: it is the app's
// index, and the notice is centred on the pane.
//
// It cannot be dismissed, and it used to have a close button that made no sense: waving off
// "this app cannot receive anything" leaves a reader with a window that quietly does nothing,
// and the one control that would make the notice untrue is already on it. So there is no X —
// the notice goes when the launcher is reachable, which is the only thing that should take it
// away. `cliNoticeShowing` in the onboarding store owns that condition.

export function CliBanner(): ReactElement | null {
  const cli = useOnboardingStore((state) => state.cli);
  const installing = useOnboardingStore((state) => state.installing);
  const problem = useOnboardingStore((state) => state.problem);
  const guideOpen = useOnboardingStore((state) => state.open);
  const refreshCli = useOnboardingStore((state) => state.refreshCli);
  const installCli = useOnboardingStore((state) => state.installCli);

  // Every launch, and every return to the window: `rvw` is installed from a terminal at
  // least as often as from this app (`bun run build:cli`, a fresh clone, a reinstall), and
  // the reader should not have to relaunch Reviewer to be believed.
  useEffect(() => {
    void refreshCli();
    const onFocus = (): void => void refreshCli();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [refreshCli]);

  // Two ways to be unreachable — nothing installed, or something else answering to `rvw` —
  // and one button for both: installing writes our launcher over every rival it finds, so
  // there is never a state this notice describes and cannot resolve.
  //
  // The condition itself lives in the store (`cliNoticeShowing`), where it is proven without
  // mounting anything. The null check stays here: it is what narrows `cli` for everything below.
  const shadowed = cli !== null && cli.shadowedBy !== null;
  if (cli === null || !cliNoticeShowing({ cli, open: guideOpen })) {
    return null;
  }

  return (
    // The strip spans the pane so the pill can centre on it. pt-3 keeps the 12px inset the
    // overview's island keeps from its edge; the surface's own top padding is the air below.
    // `bg-diff-surface`, the colour every surface in the well is drawn on, so the strip reads as
    // the top of the page rather than as a band.
    <div
      id="cli-notice"
      className="flex shrink-0 justify-center bg-diff-surface px-4 pt-3 duration-200 animate-in fade-in"
    >
      <div
        data-glass
        role="status"
        className="flex max-w-full min-w-0 items-center gap-1 rounded-full py-1 pr-1 pl-3.5"
      >
        <p className="min-w-0 truncate text-sm text-foreground">
          <BannerText
            installing={installing}
            problem={problem}
            path={cli.path}
            shadowedBy={cli.shadowedBy}
          />
        </p>
        <span aria-hidden="true" className={GLASS_DIVIDER} />
        <Button
          variant="ghost"
          disabled={installing}
          className={cn("rounded-full", GLASS_PRIMARY)}
          onClick={() => void installCli()}
        >
          {installing && <LoaderCircle aria-hidden="true" className="animate-spin" />}
          {problem === null ? (shadowed ? "Fix" : "Install") : "Try again"}
        </Button>
      </div>
    </div>
  );
}

/** What the pill says, in one line. It names the consequence rather than the fact — "rvw is
 * not installed" is only alarming to someone who already knows what rvw is, and the reader
 * this is for does not. */
function BannerText({
  installing,
  problem,
  path,
  shadowedBy,
}: {
  installing: boolean;
  problem: CliInstallProblem | null;
  path: string;
  shadowedBy: string | null;
}): ReactElement {
  if (installing) {
    return <>Waiting for the password prompt…</>;
  }
  if (shadowedBy !== null) {
    return (
      <>
        Another <span className="font-mono text-[0.95em]">rvw</span> at{" "}
        <span className="font-mono text-[0.95em]">{shadowedBy}</span> answers first — agents reach
        that one, not Reviewer.
      </>
    );
  }
  if (problem === "missingBundle") {
    return (
      <>
        This build ships no <span className="font-mono text-[0.95em]">rvw</span> — run{" "}
        <span className="font-mono text-[0.95em]">bun run build:cli</span>.
      </>
    );
  }
  if (problem === "writeFailed") {
    return (
      <>
        <span className="font-mono text-[0.95em]">{path}</span> was not written — the install needs
        an admin password.
      </>
    );
  }
  return (
    <>
      <span className="font-mono text-[0.95em]">rvw</span> is not installed — no agent can send a
      review here.
    </>
  );
}
