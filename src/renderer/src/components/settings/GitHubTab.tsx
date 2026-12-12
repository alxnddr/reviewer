import { useState, type ReactElement, type ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import { GitHubConnection } from "@/components/settings/GitHubConnection";
import { GitHubTokens } from "@/components/settings/GitHubTokens";
import { githubTab, type Fold } from "@/lib/github-settings-tab";
import type { SettingEntry } from "@/lib/settings-catalog";
import { cn } from "@/lib/utils";
import { useGitHubStore } from "@/stores/github";

// Settings ▸ GitHub: the connection line, then what `lib/github-settings-tab.ts` says the state
// main reports needs under it — some of the tab's rows, the token block folded under "Use a token
// instead", and an Advanced fold holding the rows almost nobody changes. The decision is that
// module's; this draws it. Reads the GitHub store itself, as `GitHubConnection` does: the dialog
// draws it once and it names main's state.
//
// **A fold opens as the state says until the reader opens or shuts it.** Then their choice holds
// while the dialog is up, so a status that arrives a moment later (gh found, Check again) does not
// fold away what they just opened.

type GitHubTabProps = {
  /** The tab's rows the search left, in catalog order. */
  entries: readonly SettingEntry[];
  /** Whether the dialog is filtered: then every row it left is drawn, with no fold. */
  searching: boolean;
  /** Draws one row, the way every other tab draws its rows. */
  row: (entry: SettingEntry) => ReactElement;
};

export function GitHubTab({ entries, searching, row }: GitHubTabProps): ReactElement {
  const status = useGitHubStore((state) => state.status);
  const tab = githubTab(entries, status, searching);
  return (
    <>
      <GitHubConnection
        ruled={tab.rows.length > 0 || tab.tokens !== "hidden" || tab.advanced !== "hidden"}
      />
      {tab.rows.length > 0 && (
        <div className="mt-1 divide-y divide-border">{tab.rows.map(row)}</div>
      )}
      {tab.tokens !== "hidden" && (
        <SettingsFold title="Use a token instead" initially={tab.tokens}>
          <GitHubTokens />
        </SettingsFold>
      )}
      {tab.advanced !== "hidden" && (
        <SettingsFold title="Advanced" initially={tab.advanced}>
          <div className="divide-y divide-border">{tab.advancedRows.map(row)}</div>
        </SettingsFold>
      )}
    </>
  );
}

type SettingsFoldProps = {
  title: string;
  initially: Exclude<Fold, "hidden">;
  children: ReactNode;
};

/** A titled block the reader opens and shuts, open at first when `initially` says. */
function SettingsFold({ title, initially, children }: SettingsFoldProps): ReactElement {
  const [chosen, setChosen] = useState<boolean | null>(null);
  const open = chosen ?? initially === "open";
  return (
    <section className="flex flex-col pt-3">
      <button
        type="button"
        aria-expanded={open}
        className="flex items-center gap-1 self-start rounded-md py-1 pr-2 text-base font-medium text-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
        onClick={() => setChosen(!open)}
      >
        <ChevronRight
          aria-hidden="true"
          className={cn(
            "size-4 text-text-muted transition-transform duration-(--duration-fast)",
            open && "rotate-90",
          )}
        />
        {title}
      </button>
      {open && children}
    </section>
  );
}
