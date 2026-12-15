import { useEffect, useRef, type ReactElement } from "react";
import { CaseSensitive, ChevronDown, ChevronUp, Search, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ShortcutHint } from "@/components/ui/kbd";
import { POPOVER_SURFACE } from "@/components/ui/surface";
import { Toggle } from "@/components/ui/toggle";
import { TooltipHint } from "@/components/ui/tooltip";
import type { DiffSearchState } from "@/lib/diff/use-diff-search";
import { cn } from "@/lib/utils";

function matchWords(query: string, matchCount: number, activePosition: number): string {
  if (query.length === 0) {
    return "";
  }
  return matchCount === 0 ? "No results" : `${activePosition}/${matchCount}`;
}

function searchKeyAction(
  key: string,
  shift: boolean,
  search: DiffSearchState,
): (() => void) | null {
  if (key === "Enter") {
    return shift ? search.goToPrevious : search.goToNext;
  }
  return key === "Escape" ? search.closeSearch : null;
}

export function DiffSearch({ search }: { search: DiffSearchState }): ReactElement {
  const { query, caseSensitive, matchCount, activePosition, focusNonce } = search;
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const input = inputRef.current;
    if (input !== null) {
      input.focus();
      input.select();
    }
  }, [focusNonce]);

  const noMatches = matchCount === 0;

  return (
    <div
      role="search"
      className={cn(
        POPOVER_SURFACE,
        "absolute top-2 right-3 z-20 flex items-center gap-1 p-1 text-sm",
      )}
    >
      <div className="relative">
        <Search
          aria-hidden="true"
          className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-text-muted"
        />
        <Input
          ref={inputRef}
          type="text"
          aria-label="Find in diff"
          placeholder="Find in diff"
          value={query}
          onChange={(event) => search.setQuery(event.target.value)}
          onKeyDown={(event) => {
            const action = searchKeyAction(event.key, event.shiftKey, search);
            if (action !== null) {
              event.preventDefault();
              action();
            }
          }}
          className="h-7 w-52 pl-7"
        />
      </div>
      <span className="min-w-14 px-1 text-center text-xs text-text-muted tabular-nums">
        {matchWords(query, matchCount, activePosition)}
      </span>
      <TooltipHint content="Match case" side="bottom" align="center">
        <Toggle
          aria-label="Match case"
          pressed={caseSensitive}
          onPressedChange={search.toggleCaseSensitive}
          className="size-7 min-w-7 p-0"
        >
          <CaseSensitive />
        </Toggle>
      </TooltipHint>
      <TooltipHint content={<ShortcutHint id="find.previous" />} side="bottom" align="center">
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Previous match"
          disabled={noMatches}
          onClick={search.goToPrevious}
        >
          <ChevronUp />
        </Button>
      </TooltipHint>
      <TooltipHint content={<ShortcutHint id="find.next" />} side="bottom" align="center">
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Next match"
          disabled={noMatches}
          onClick={search.goToNext}
        >
          <ChevronDown />
        </Button>
      </TooltipHint>
      <TooltipHint content={<ShortcutHint id="find.close" />} side="bottom" align="end">
        <Button variant="ghost" size="icon-sm" aria-label="Close find" onClick={search.closeSearch}>
          <X />
        </Button>
      </TooltipHint>
    </div>
  );
}
