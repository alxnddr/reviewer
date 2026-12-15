import { useState, type ReactElement } from "react";
import { ChevronDown, Layers, LoaderCircle, SquareTerminal } from "lucide-react";
import { FOCUS_MAX } from "../../../shared/agent-command-ipc";
import { countLabel } from "../../../shared/plural";
import { Button, buttonVariants } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Textarea } from "@/components/ui/textarea";
import { TooltipHint } from "@/components/ui/tooltip";
import type { QueueStackGroup, StackPress } from "@/lib/review-queue";
import { cn } from "@/lib/utils";

// The optional words a reader adds to one press of Review: typed in a popover that opens from a
// chevron joined to the row's button, or from Review stack, so the one-click press stays as it was.

function FocusField({
  value,
  onChange,
  onSubmit,
}: {
  value: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
}): ReactElement {
  return (
    <label className="flex flex-col gap-1.5">
      <span className="text-xs font-medium text-muted-foreground">
        Focus <span className="font-normal text-text-faint">(optional)</span>
      </span>
      <Textarea
        autoFocus
        value={value}
        maxLength={FOCUS_MAX}
        rows={3}
        placeholder="What should the review look at hardest?"
        className="min-h-[4.5rem] resize-none"
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            onSubmit();
          }
        }}
      />
    </label>
  );
}

/** The chevron joined to a row's Review or Re-review: the same press, with a focus. */
export function FocusChevron({
  label,
  disabled,
  onPress,
  size = "sm",
}: {
  label: string;
  disabled: boolean;
  onPress: (focus: string) => void;
  /** The joined button's size. */
  size?: "xs" | "sm";
}): ReactElement {
  const [open, setOpen] = useState(false);
  const [focus, setFocus] = useState("");
  const submit = (): void => {
    setOpen(false);
    setFocus("");
    onPress(focus);
  };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        aria-label={`${label} with a focus`}
        disabled={disabled}
        className={cn(
          buttonVariants({ variant: "outline", size }),
          "rounded-l-none border-l-0 px-1.5",
        )}
      >
        <ChevronDown aria-hidden="true" />
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80 p-3">
        <FocusField value={focus} onChange={setFocus} onSubmit={submit} />
        <div className="mt-2.5 flex justify-end">
          <Button size="sm" onClick={submit}>
            {label}
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

export type StackChoice = "each" | "whole";

/** A stack's header: what it is, and Review stack, which asks how (each layer, or the whole stack
 * as one review) and for an optional focus. */
export function StackHeader({
  group,
  press,
  runs,
  busy,
  waits,
  onPress,
}: {
  group: QueueStackGroup;
  press: StackPress | null;
  /** The press runs the reader's command rather than copying a prompt. */
  runs: boolean;
  busy: boolean;
  /** Another fetch or Review Pull Request… is running, which a press would wait for. */
  waits: boolean;
  onPress: (choice: StackChoice, focus: string) => void;
}): ReactElement {
  return (
    <div className="flex items-start gap-2 pt-1 pb-0.5 text-xs text-muted-foreground">
      <span className="flex h-[26px] min-w-0 items-center gap-2">
        <Layers aria-hidden="true" className="size-3.5 shrink-0 text-text-faint" />
        <span className="min-w-0 truncate">
          {group.trunk === null
            ? `Stack of ${group.size}`
            : `Stack of ${group.size} into ${group.trunk}`}
        </span>
      </span>
      <span className="flex-1" />
      {press !== null && (
        // Lower than the label, so its corner sits as far from the box's top as from its side.
        <span className="mt-1.5">
          <StackButton press={press} runs={runs} busy={busy} waits={waits} onPress={onPress} />
        </span>
      )}
    </div>
  );
}

function StackButton({
  press,
  runs,
  busy,
  waits,
  onPress,
}: {
  press: StackPress;
  runs: boolean;
  busy: boolean;
  waits: boolean;
  onPress: (choice: StackChoice, focus: string) => void;
}): ReactElement {
  const [open, setOpen] = useState(false);
  const [choice, setChoice] = useState<StackChoice>("each");
  const [focus, setFocus] = useState("");
  const chosen = press.whole === null ? "each" : choice;
  const submit = (): void => {
    setOpen(false);
    setFocus("");
    onPress(chosen, focus);
  };
  const count = press.each.length;
  const eachDetail =
    runs || count === 1
      ? `${countLabel(count, "review")}, one per layer, each postable to its pull request.`
      : `${countLabel(count, "prompt")}, one per layer, each ready to copy from its row.`;
  const trigger = (
    <PopoverTrigger
      disabled={busy}
      // `aria-disabled` while it waits, as the rows' buttons do, so the tooltip can say why.
      aria-disabled={waits}
      className={cn(
        buttonVariants({ variant: "outline", size: "sm" }),
        waits && "cursor-default opacity-50",
      )}
    >
      {busy ? (
        <LoaderCircle aria-hidden="true" className="animate-spin" />
      ) : (
        runs && <SquareTerminal aria-hidden="true" />
      )}
      {busy ? "Reviewing…" : "Review stack"}
      {!busy && <ChevronDown aria-hidden="true" className="-mr-1" />}
    </PopoverTrigger>
  );
  return (
    <Popover open={open} onOpenChange={(next) => setOpen(next && !waits)}>
      {waits ? (
        <TooltipHint
          content="Waits for the fetch of another pull request to finish."
          side="top"
          align="end"
        >
          {trigger}
        </TooltipHint>
      ) : (
        trigger
      )}
      <PopoverContent align="end" className="w-80 p-3">
        {press.whole !== null && (
          <div role="radiogroup" aria-label="How to review the stack" className="mb-3 grid gap-1">
            <ChoiceRow
              checked={chosen === "each"}
              onCheck={() => setChoice("each")}
              title="Each pull request"
              detail={eachDetail}
            />
            <ChoiceRow
              checked={chosen === "whole"}
              onCheck={() => setChoice("whole")}
              title="The whole stack as one"
              detail={`One review from ${press.whole.trunk} to #${press.whole.top.item.pullRequest.number}. Only findings in #${press.whole.top.item.pullRequest.number} can be posted.`}
            />
          </div>
        )}
        <FocusField value={focus} onChange={setFocus} onSubmit={submit} />
        <div className="mt-2.5 flex justify-end">
          <Button size="sm" onClick={submit}>
            {chosen === "whole"
              ? "Review the stack"
              : `Review ${countLabel(count, "pull request")}`}
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

function ChoiceRow({
  checked,
  onCheck,
  title,
  detail,
}: {
  checked: boolean;
  onCheck: () => void;
  title: string;
  detail: string;
}): ReactElement {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={checked}
      onClick={onCheck}
      className={cn(
        "grid grid-cols-[auto_1fr] gap-x-2.5 rounded-md px-2 py-1.5 text-left outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring",
        checked && "bg-muted",
      )}
    >
      <span
        aria-hidden="true"
        className={cn(
          "mt-[3px] grid size-3.5 place-items-center rounded-full border",
          checked ? "border-primary" : "border-border-strong",
        )}
      >
        {checked && <span className="size-1.5 rounded-full bg-primary" />}
      </span>
      <span className="text-sm text-foreground">{title}</span>
      <span className="col-start-2 mt-0.5 text-xs leading-4 text-text-muted">{detail}</span>
    </button>
  );
}
