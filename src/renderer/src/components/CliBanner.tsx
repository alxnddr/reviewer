import { useEffect, type ReactElement } from "react";
import { LoaderCircle } from "lucide-react";
import type { CliInstallProblem } from "../../../shared/cli";
import { Button } from "@/components/ui/button";
import { cliNoticeShowing, useCliStore } from "@/stores/cli";

// The standing notice that the app has no way in.
//
// Everything Reviewer shows arrives through `rvw`: without it on the PATH the window is a
// diff viewer that no agent can reach, and the reader has no way to discover that from the
// inside — the app looks like it is working. So the condition is checked at every launch and
// every time the window comes back to the front, and while it holds, it is said.
//
// A full-width strip at the top of the content well, warning-tinted, with a hairline under it: the
// owner chose it over the earlier glass pill (2026-12-14), accepting a line across the top of the
// pane while `rvw` is missing. It takes its own height (`AppShell`'s `notice` slot), so it never
// covers what a surface puts first; the rail is not pushed down.
//
// It cannot be dismissed, and it used to have a close button that made no sense: waving off
// "this app cannot receive anything" leaves a reader with a window that quietly does nothing,
// and the one control that would make the notice untrue is already on it. So there is no X —
// the notice goes when the launcher is reachable, which is the only thing that should take it
// away. `cliNoticeShowing` in the cli store owns that condition.

export function CliBanner(): ReactElement | null {
  const cli = useCliStore((state) => state.cli);
  const installing = useCliStore((state) => state.installing);
  const problem = useCliStore((state) => state.problem);
  const refreshCli = useCliStore((state) => state.refreshCli);
  const installCli = useCliStore((state) => state.installCli);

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
  if (cli === null || !cliNoticeShowing({ cli })) {
    return null;
  }

  return (
    <div
      id="cli-notice"
      role="status"
      className="flex shrink-0 items-center gap-2.5 border-b border-border bg-[color-mix(in_oklab,var(--warning)_12%,var(--background))] py-1.5 pr-3 pl-4 duration-200 animate-in fade-in"
    >
      <p className="min-w-0 flex-1 truncate text-sm text-foreground">
        <BannerText
          installing={installing}
          problem={problem}
          path={cli.path}
          shadowedBy={cli.shadowedBy}
        />
      </p>
      <Button
        variant="outline"
        size="sm"
        disabled={installing}
        className="shrink-0"
        onClick={() => void installCli()}
      >
        {installing && <LoaderCircle aria-hidden="true" className="animate-spin" />}
        {problem === null ? (shadowed ? "Fix rvw" : "Install rvw") : "Try again"}
      </Button>
    </div>
  );
}

/** What the strip says, in one line. It names the consequence rather than the fact — "rvw is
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
