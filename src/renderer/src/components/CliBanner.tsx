import { useEffect, type ReactElement } from "react";
import { LoaderCircle } from "lucide-react";
import type { CliInstallProblem } from "../../../shared/cli";
import { Button } from "@/components/ui/button";
import { cliNoticeShowing, useCliStore } from "@/stores/cli";

export function CliBanner(): ReactElement | null {
  const cli = useCliStore((state) => state.cli);
  const installing = useCliStore((state) => state.installing);
  const problem = useCliStore((state) => state.problem);
  const refreshCli = useCliStore((state) => state.refreshCli);
  const installCli = useCliStore((state) => state.installCli);

  useEffect(() => {
    void refreshCli();
    const onFocus = (): void => void refreshCli();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [refreshCli]);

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
        {installWords(problem, shadowed)}
      </Button>
    </div>
  );
}

function installWords(problem: CliInstallProblem | null, shadowed: boolean): string {
  if (problem !== null) {
    return "Try again";
  }
  return shadowed ? "Fix rvw" : "Install rvw";
}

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
