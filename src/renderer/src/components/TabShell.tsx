import {
  useRef,
  type MouseEvent,
  type PointerEvent,
  type ReactElement,
  type ReactNode,
} from "react";
import { XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger, TOOLTIP_DELAY_MS } from "@/components/ui/tooltip";
import { useOverflowing } from "@/lib/use-overflowing";
import { cn } from "@/lib/utils";

type TabShellProps = {
  domId: string;
  name: string;
  hint: ReactNode;
  active: boolean;
  focusStop: boolean;
  closeLabel: string;
  dragOffset: number | null;
  revealed: boolean;
  dragging: boolean;
  narrow: boolean;
  onActivate: () => void;
  onClose: () => void;
  onPointerDown: (event: PointerEvent<HTMLDivElement>) => void;
};

type TabCloseProps = { label: string; active: boolean; onClose: () => void };

export function TabShell({
  domId,
  name,
  hint,
  active,
  focusStop,
  closeLabel,
  dragOffset,
  dragging,
  revealed,
  narrow,
  onActivate,
  onClose,
  onPointerDown,
}: TabShellProps): ReactElement {
  const nameRef = useRef<HTMLSpanElement>(null);
  const clipped = useOverflowing(nameRef, name);

  return (
    <Tooltip disabled={dragging}>
      {/* Delay on the trigger, not a shared provider: Base UI's provider makes tabs contend and closes the tooltip that just opened. Base UI finds its trigger by this id; setting it on the rendered element breaks the tooltip. */}
      <TooltipTrigger
        delay={TOOLTIP_DELAY_MS}
        id={domId}
        render={
          <div
            role="tab"
            data-tab
            data-active={active}
            data-narrow={narrow}
            aria-selected={active}
            aria-controls="app-content"
            tabIndex={focusStop ? 0 : -1}
            onClick={onActivate}
            onPointerDown={onPointerDown}
            onAuxClick={(event: MouseEvent<HTMLDivElement>) => {
              if (event.button === 1) {
                onClose();
              }
            }}
            style={
              dragOffset === null
                ? undefined
                : { transform: `translateX(${dragOffset}px)`, zIndex: 1 }
            }
            className={cn(
              "group relative flex h-[26px] w-auto max-w-48 min-w-14 shrink items-center rounded-md border border-transparent bg-clip-padding pr-6.5 pl-2.5 outline-none select-none",
              "focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
              active
                ? "bg-selected text-foreground"
                : "text-text-muted hover:bg-border/40 hover:text-foreground/80",
              dragOffset !== null && "cursor-grabbing",
              revealed && "ring-2 ring-ring ring-inset",
            )}
          />
        }
      >
        <span
          ref={nameRef}
          data-tab-title
          data-clipped={clipped}
          className="min-w-0 flex-1 overflow-hidden text-sm whitespace-nowrap"
        >
          {name}
        </span>
        <TabClose label={closeLabel} active={active} onClose={onClose} />
      </TooltipTrigger>
      <TooltipContent side="bottom" align="start">
        <div className="flex flex-col gap-0.5">
          <span>{name}</span>
          <span className="text-background/70">{hint}</span>
        </div>
      </TooltipContent>
    </Tooltip>
  );
}

function TabClose({ label, active, onClose }: TabCloseProps): ReactElement {
  return (
    <Button
      variant="ghost"
      size="icon-sm"
      data-tab-close
      tabIndex={-1}
      aria-label={label}
      onClick={(event) => {
        event.stopPropagation();
        onClose();
      }}
      className={cn(
        "absolute right-1 size-5",
        // tailwind-merge keeps ghost's dark:hover:bg-muted/50 unless the dark twin is stated.
        "hover:bg-border dark:hover:bg-border",
        !active && "invisible group-hover:visible group-focus-visible:visible",
      )}
    >
      <XIcon className="size-3" />
    </Button>
  );
}
