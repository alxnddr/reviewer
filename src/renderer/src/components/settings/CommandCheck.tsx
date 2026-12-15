import { type ReactElement, type ReactNode } from "react";
import { Check, TriangleAlert } from "lucide-react";
import { WARNING_CALLOUT } from "@/components/ui/surface";
import { WithSettingsLink } from "@/components/GitHubSettingsLink";
import { type CommandRowState } from "@/lib/agent-command-row";
import { checkLine, type CheckLine } from "@/lib/agent-command-words";
import { STORED_REFUSED_SENTENCE } from "@/lib/agent-command-refusal-words";
import { refusalSentence } from "@/lib/agent-command-refusal-words";
import { offSentence } from "@/lib/agent-command-refusal-words";
import { lineRefusalSentence } from "@/lib/agent-command-refusal-words";
import { cn } from "@/lib/utils";

export const FAINT_LINK =
  "inline-flex items-center gap-1 rounded-sm text-text-muted outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring";

export function SavedLine({
  state,
  onCheck,
}: {
  state: Extract<CommandRowState, { kind: "saved" | "unavailable" | "refused" }>;
  onCheck: () => Promise<void>;
}): ReactElement {
  switch (state.kind) {
    case "saved":
      return (
        <CheckAnswer
          words={checkLine(state.check, {
            program: state.reading.kind === "accepted" ? state.reading.program : null,
          })}
          onCheck={onCheck}
        />
      );
    case "refused":
      return <StoredRefusal state={state} />;
    case "unavailable":
      return (
        <p role="status" className="text-sm leading-snug text-text-muted">
          <WithSettingsLink text={offSentence(state.off, state.shell)} />
        </p>
      );
  }
}

function CheckAnswer({
  words,
  onCheck,
}: {
  words: CheckLine;
  onCheck: () => Promise<void>;
}): ReactElement {
  const again = words.checkAgain && (
    <>
      {" "}
      <button
        type="button"
        className={cn(
          FAINT_LINK,
          "whitespace-nowrap underline decoration-text-faint underline-offset-2",
        )}
        onClick={() => void onCheck()}
      >
        Check again
      </button>
    </>
  );
  switch (words.tone) {
    case "found":
      return (
        <p role="status" className="flex items-start gap-2 text-sm leading-5 text-foreground">
          <Check aria-hidden="true" className="size-4 shrink-0 translate-y-0.5" />
          <span>
            {words.sentence}
            {again}
          </span>
        </p>
      );
    case "missing":
      return (
        <WarningBox>
          <p>
            {words.sentence}
            {again}
          </p>
        </WarningBox>
      );
    case "plain":
      return (
        <p role="status" className="text-sm leading-5 text-text-muted">
          {words.sentence}
          {again}
        </p>
      );
  }
}

function StoredRefusal({
  state,
}: {
  state: Extract<CommandRowState, { kind: "refused" }>;
}): ReactElement {
  const reasons =
    state.why.code === "invalid"
      ? state.why.refusals.map((refusal) => refusalSentence(refusal, state.text))
      : [lineRefusalSentence(state.why, state.text)];
  return (
    <WarningBox>
      <div className="flex flex-col gap-1">
        <p>{STORED_REFUSED_SENTENCE}</p>
        <ul className="flex flex-col gap-0.5 text-text-muted">
          {reasons.map((reason) => (
            <li key={reason}>{reason}</li>
          ))}
        </ul>
      </div>
    </WarningBox>
  );
}

function WarningBox({ children }: { children: ReactNode }): ReactElement {
  return (
    <div
      role="status"
      className={cn(
        "flex items-start gap-2 rounded-md border px-3 py-2 text-sm leading-5",
        WARNING_CALLOUT,
      )}
    >
      <TriangleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-warning" />
      {children}
    </div>
  );
}
