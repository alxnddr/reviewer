import { useRef, type ComponentProps, type ReactElement, type ReactNode } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";
import { TooltipHint } from "@/components/ui/tooltip";

const RAIL_FOCUS =
  "focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset focus-visible:outline-none";

export const RAIL_LIST = "group outline-none";

export const RAIL_ACTIVE_ITEM =
  "group-focus-visible:ring-1 group-focus-visible:ring-ring group-focus-visible:ring-inset";

export const RAIL_GLYPH = "size-3.5 shrink-0";

// Same values as h-7/h-11 in railRowVariants; the virtualizer needs numbers.
export const RAIL_ROW_TALL_PX = 44;

const RAIL_INSET_PX = 4;

type RailSectionProps = {
  expanded: boolean | null;
  icon: ReactNode;
  children: ReactNode;
  selected?: boolean;
  disabled?: boolean;
  onSelect: () => void;
  action?: ReactNode;
  bordered: boolean;
  tooltip?: ReactNode;
  tooltipDisabled?: boolean;
} & Omit<ComponentProps<"button">, "children" | "disabled" | "onSelect">;

export function RailSection({
  expanded,
  icon,
  children,
  selected = false,
  disabled = false,
  onSelect,
  action,
  bordered,
  tooltip,
  tooltipDisabled = false,
  className,
  ...rest
}: RailSectionProps): ReactElement {
  const rowRef = useRef<HTMLDivElement>(null);
  const bar = (
    <button
      type="button"
      disabled={disabled}
      onClick={onSelect}
      {...(expanded === null ? {} : { "aria-expanded": expanded })}
      className={cn(
        "flex h-[30px] min-w-0 flex-1 items-center gap-1.5 rounded-md px-1 text-sm",
        RAIL_FOCUS,
        selected
          ? "bg-selected text-foreground"
          : "text-text-muted enabled:hover:bg-border/40 enabled:hover:text-foreground",
        className,
      )}
      {...rest}
    >
      <SectionChevron expanded={expanded} />
      {icon}
      <span className="min-w-0 flex-1 truncate text-left">{children}</span>
    </button>
  );

  return (
    <div
      ref={rowRef}
      className={cn(
        "flex h-9 shrink-0 items-center gap-1 px-1",
        bordered && "border-b border-border",
      )}
    >
      {tooltip === undefined ? (
        bar
      ) : (
        <TooltipHint
          disabled={tooltipDisabled}
          side="right"
          align="center"
          anchor={rowRef}
          content={tooltip}
        >
          {bar}
        </TooltipHint>
      )}
      {action}
    </div>
  );
}

const railRowVariants = cva(
  "mx-1 flex w-[calc(100%-0.5rem)] min-w-0 cursor-default rounded-md pr-1 pl-1 text-left text-sm select-none",
  {
    variants: {
      lines: {
        one: "h-7 items-center gap-1.5",
        two: "h-11 flex-col justify-center gap-0",
      },
      selected: {
        true: "bg-selected text-foreground",
        false: "hover:bg-border/40 hover:text-foreground",
      },
      quiet: { true: "text-text-muted", false: "text-foreground" },
    },
    defaultVariants: { lines: "one", selected: false, quiet: true },
  },
);

type RailRowProps = {
  indent?: number;
  children: ReactNode;
} & VariantProps<typeof railRowVariants>;

type RowStyleProps = VariantProps<typeof railRowVariants> & {
  indent?: number | undefined;
  className?: string | undefined;
};

function rowProps({ lines, selected, quiet, indent, className }: RowStyleProps): {
  className: string;
  style?: { paddingLeft: number };
} {
  return {
    className: cn(railRowVariants({ lines, selected, quiet }), RAIL_FOCUS, className),
    ...(indent === undefined ? {} : { style: { paddingLeft: RAIL_INSET_PX + indent } }),
  };
}

export function RailRow({
  lines,
  selected,
  quiet,
  indent,
  className,
  children,
  ...rest
}: RailRowProps & ComponentProps<"div">): ReactElement {
  return (
    <div {...rowProps({ lines, selected, quiet, indent, className })} {...rest}>
      {children}
    </div>
  );
}

export function RailRowButton({
  lines,
  selected,
  quiet,
  indent,
  className,
  children,
  ...rest
}: RailRowProps & ComponentProps<"button">): ReactElement {
  return (
    <button type="button" {...rowProps({ lines, selected, quiet, indent, className })} {...rest}>
      {children}
    </button>
  );
}

export function RailRowMeta({ children }: { children: ReactNode }): ReactElement {
  return <span className="shrink-0 text-xs tabular-nums text-text-faint">{children}</span>;
}

export function RailCaption({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}): ReactElement {
  return (
    <div className={cn("flex h-7 shrink-0 items-center gap-1.5 px-2 text-xs", className)}>
      {children}
    </div>
  );
}

export function RailFoot({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}): ReactElement {
  return (
    <div
      className={cn(
        "flex min-h-8 shrink-0 items-center gap-1.5 border-t border-border px-2 py-1.5 text-xs leading-tight text-text-muted",
        className,
      )}
    >
      {children}
    </div>
  );
}

export function RailNote({ children }: { children: ReactNode }): ReactElement {
  return <p className="px-2 py-3 text-xs text-text-muted">{children}</p>;
}

function SectionChevron({ expanded }: { expanded: boolean | null }): ReactElement {
  if (expanded === null) {
    return <span aria-hidden="true" className={RAIL_GLYPH} />;
  }
  return expanded ? (
    <ChevronDown aria-hidden="true" className={RAIL_GLYPH} />
  ) : (
    <ChevronRight aria-hidden="true" className={RAIL_GLYPH} />
  );
}
