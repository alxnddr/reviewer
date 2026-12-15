import { useEffect, useRef, type ReactElement } from "react";
import { CaseSensitive, ChevronDown, ChevronUp, Search, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ShortcutHint } from "@/components/ui/kbd";
import { POPOVER_SURFACE } from "@/components/ui/surface";
import { Toggle } from "@/components/ui/toggle";
import { TooltipHint } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

type DiffSearchProps = {
  query: string;
  caseSensitive: boolean;
  matchCount: number;
  activePosition: number;
  focusNonce: number;
  onQueryChange: (query: string) => void;
  onToggleCase: () => void;
  onNext: () => void;
  onPrevious: () => void;
  onClose: () => void;
};

export function DiffSearch({
  query,
  caseSensitive,
  matchCount,
  activePosition,
  focusNonce,
  onQueryChange,
  onToggleCase,
  onNext,
  onPrevious,
  onClose,
}: DiffSearchProps): ReactElement {
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const input = inputRef.current;
    if (input !== null) {
      input.focus();
      input.select();
    }
  }, [focusNonce]);

  const hasQuery = query.length > 0;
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
          onChange={(event) => onQueryChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              if (event.shiftKey) {
                onPrevious();
              } else {
                onNext();
              }
            } else if (event.key === "Escape") {
              event.preventDefault();
              onClose();
            }
          }}
          className="h-7 w-52 pl-7"
        />
      </div>
      <span className="min-w-14 px-1 text-center text-xs text-text-muted tabular-nums">
        {hasQuery ? (noMatches ? "No results" : `${activePosition}/${matchCount}`) : ""}
      </span>
      <TooltipHint content="Match case" side="bottom" align="center">
        <Toggle
          size="sm"
          aria-label="Match case"
          pressed={caseSensitive}
          onPressedChange={onToggleCase}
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
          onClick={onPrevious}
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
          onClick={onNext}
        >
          <ChevronDown />
        </Button>
      </TooltipHint>
      <TooltipHint content={<ShortcutHint id="find.close" />} side="bottom" align="end">
        <Button variant="ghost" size="icon-sm" aria-label="Close find" onClick={onClose}>
          <X />
        </Button>
      </TooltipHint>
    </div>
  );
}
