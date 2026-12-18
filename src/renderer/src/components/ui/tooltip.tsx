import { useRef, type ReactElement, type ReactNode, type RefObject } from "react";
import { Tooltip as TooltipPrimitive } from "@base-ui/react/tooltip";

import { useOverflowing } from "@/lib/use-overflowing";
import { cn } from "@/lib/utils";

const TOOLTIP_DELAY_MS = 700;

function Tooltip({ ...props }: TooltipPrimitive.Root.Props) {
  return <TooltipPrimitive.Root data-slot="tooltip" {...props} />;
}

function TooltipTrigger({ ...props }: TooltipPrimitive.Trigger.Props) {
  return <TooltipPrimitive.Trigger data-slot="tooltip-trigger" {...props} />;
}

function TooltipContent({
  className,
  side = "top",
  sideOffset = 4,
  align = "center",
  alignOffset = 0,
  anchor,
  passThrough = false,
  children,
  ...props
}: TooltipPrimitive.Popup.Props & { passThrough?: boolean } & Pick<
    TooltipPrimitive.Positioner.Props,
    "align" | "alignOffset" | "anchor" | "side" | "sideOffset"
  >) {
  return (
    <TooltipPrimitive.Portal>
      <TooltipPrimitive.Positioner
        align={align}
        alignOffset={alignOffset}
        anchor={anchor}
        side={side}
        sideOffset={sideOffset}
        className={cn("isolate z-50", passThrough && "pointer-events-none")}
      >
        <TooltipPrimitive.Popup
          data-slot="tooltip-content"
          className={cn(
            "z-50 inline-flex w-fit max-w-xs origin-(--transform-origin) items-center gap-1.5 rounded-md bg-foreground px-3 py-1.5 text-xs text-background has-data-[slot=kbd]:pr-1.5 data-[side=bottom]:slide-in-from-top-2 data-[side=inline-end]:slide-in-from-left-2 data-[side=inline-start]:slide-in-from-right-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 **:data-[slot=kbd]:relative **:data-[slot=kbd]:isolate **:data-[slot=kbd]:z-50 **:data-[slot=kbd]:rounded-sm data-[state=delayed-open]:animate-in data-[state=delayed-open]:fade-in-0 data-[state=delayed-open]:zoom-in-95 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95",
            className,
          )}
          {...props}
        >
          {children}
          <TooltipPrimitive.Arrow className="z-50 size-2.5 translate-y-[calc(-50%-2px)] rotate-45 rounded-[2px] bg-foreground fill-foreground data-[side=bottom]:top-1 data-[side=inline-end]:top-1/2! data-[side=inline-end]:-left-1 data-[side=inline-end]:-translate-y-1/2 data-[side=inline-start]:top-1/2! data-[side=inline-start]:-right-1 data-[side=inline-start]:-translate-y-1/2 data-[side=left]:top-1/2! data-[side=left]:-right-1 data-[side=left]:-translate-y-1/2 data-[side=right]:top-1/2! data-[side=right]:-left-1 data-[side=right]:-translate-y-1/2 data-[side=top]:-bottom-2.5" />
        </TooltipPrimitive.Popup>
      </TooltipPrimitive.Positioner>
    </TooltipPrimitive.Portal>
  );
}

type TooltipHintProps = {
  content: ReactNode;
  children: ReactElement<Record<string, unknown>>;
  whenTruncated?: boolean;
  side?: "top" | "bottom" | "left" | "right";
  align?: "start" | "center" | "end";
  anchor?: RefObject<HTMLElement | null>;
  disabled?: boolean;
  className?: string;
};

function TooltipHint({
  content,
  children,
  whenTruncated = false,
  side = "top",
  align = "center",
  anchor,
  disabled = false,
  className,
}: TooltipHintProps): ReactElement {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const empty = disabled || content === null || content === undefined || content === "";
  const truncated = useOverflowing(
    triggerRef,
    typeof content === "string" ? content : null,
    whenTruncated && !empty,
  );

  if (empty) {
    return children;
  }
  return (
    <Tooltip>
      {/* Delay on the trigger, not a Provider: a shared provider makes the triggers contend for one active slot. */}
      <TooltipTrigger
        ref={triggerRef}
        delay={TOOLTIP_DELAY_MS}
        disabled={whenTruncated && !truncated}
        render={children}
      />
      {/* A hint is never clickable: a click on what it covers, such as a focused toolbar button's neighbour, must land. */}
      <TooltipContent side={side} align={align} anchor={anchor} passThrough className={className}>
        {content}
      </TooltipContent>
    </Tooltip>
  );
}

export { Tooltip, TooltipTrigger, TooltipContent, TooltipHint, TOOLTIP_DELAY_MS };
