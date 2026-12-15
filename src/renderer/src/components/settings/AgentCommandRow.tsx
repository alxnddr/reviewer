import { useEffect, useRef, useState, type ReactElement } from "react";
import { Check, ChevronDownIcon, ChevronRight, LoaderCircle, TriangleAlert } from "lucide-react";
import {
  AGENT_COMMAND_MAX,
  COMMAND_VALUES,
  variableOf,
  type CommandReading,
  type CommandValueName,
} from "../../../../shared/agent-command";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { WARNING_CALLOUT } from "@/components/ui/surface";
import { Textarea } from "@/components/ui/textarea";
import { TooltipHint } from "@/components/ui/tooltip";
import { WithSettingsLink } from "@/components/GitHubSettingsLink";
import {
  dataFolderOf,
  previewArgument,
  previewHeading,
  previewSource,
  previewValues,
  shownValue,
  type PreviewPiece,
  type PreviewValues,
} from "@/lib/agent-command-preview";
import {
  commandRowState,
  EXAMPLES,
  insertPlaceholder,
  type CommandRowState,
  type EditingNotice,
} from "@/lib/agent-command-row";
import { checkLine, type CheckLine, valueMeaning } from "@/lib/agent-command-words";
import {
  lineRefusalSentence,
  noteSentence,
  offSentence,
  proposeRefusalSentence,
  refusalSentence,
  STORED_REFUSED_SENTENCE,
} from "@/lib/agent-command-refusal-words";
import { cn } from "@/lib/utils";
import { useAgentCommandStore } from "@/stores/agent-command";
import { useGitHubStore } from "@/stores/github";
import { usePullRequestStore } from "@/stores/pull-request";
import { queueFor, useReviewQueueStore } from "@/stores/review-queue";
import { useSettingsStore } from "@/stores/settings";

type AgentCommandRowProps = { label: string };

const CHIPS: readonly CommandValueName[] = ["worktree", "prompt_file", "prompt", "title", "label"];

const PLACEHOLDER = "my-review {worktree} {prompt_file} {title}";

const FAINT_LINK =
  "inline-flex items-center gap-1 rounded-sm text-text-muted outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring";

export function AgentCommandRow({ label }: AgentCommandRowProps): ReactElement {
  const status = useAgentCommandStore((state) => state.status);
  const draft = useAgentCommandStore((state) => state.draft);
  const busy = useAgentCommandStore((state) => state.busy);
  const refusal = useAgentCommandStore((state) => state.refusal);
  const setDraft = useAgentCommandStore((state) => state.setDraft);
  const propose = useAgentCommandStore((state) => state.propose);
  const check = useAgentCommandStore((state) => state.check);
  const [draftFromBefore] = useState(() => useAgentCommandStore.getState().draft !== null);
  const [valuesOpen, setValuesOpen] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);

  const { heading: preview, values } = usePreview();

  useEffect(() => {
    const store = useAgentCommandStore.getState();
    void store.load().then(() => {
      const after = useAgentCommandStore.getState().status;
      if (after !== null && after.command !== null && after.off === null) {
        void useAgentCommandStore.getState().check();
      }
    });
    const pullRequests = usePullRequestStore.getState();
    if (pullRequests.worktrees.phase === "idle") {
      void pullRequests.refreshWorktrees();
    }
  }, []);

  const state = commandRowState({ status, draft, busy, refusal, draftFromBefore });
  const text = fieldText(state);
  const editable =
    state.kind === "off" ||
    state.kind === "editing" ||
    state.kind === "saved" ||
    state.kind === "refused";
  const canSave = state.kind === "editing" && state.canSave;

  const save = (): void => {
    if (canSave) {
      void propose();
    }
  };

  const addValue = (name: CommandValueName): void => {
    const element = field.current;
    const start = element?.selectionStart ?? text.length;
    const end = element?.selectionEnd ?? text.length;
    const inserted = insertPlaceholder(text, start, end, name);
    setDraft(inserted.text);
    requestAnimationFrame(() => {
      field.current?.focus();
      field.current?.setSelectionRange(inserted.caret, inserted.caret);
    });
  };

  return (
    <div className="flex flex-col gap-2">
      <div className="flex justify-end">
        <ExamplesMenu disabled={!editable} onPick={(line) => setDraft(line)} />
      </div>
      <Textarea
        ref={field}
        value={text}
        readOnly={!editable}
        maxLength={AGENT_COMMAND_MAX}
        placeholder={PLACEHOLDER}
        aria-label={label}
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        rows={1}
        className={cn(
          "min-h-9 resize-none font-mono text-code leading-5 [font-variant-ligatures:none] md:text-code",
          !editable && "opacity-60",
        )}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            save();
          } else if (event.key === "Escape") {
            event.stopPropagation();
            setDraft(null);
          }
        }}
      />
      {(state.kind === "saved" || state.kind === "unavailable" || state.kind === "refused") && (
        <SavedLine state={state} onCheck={check} />
      )}
      {editable && (
        <div className="flex flex-wrap items-center gap-1.5 text-xs text-text-muted">
          <span>Add</span>
          {CHIPS.map((name) => (
            <button
              key={name}
              type="button"
              className="rounded-md border border-border px-1.5 py-px font-mono text-code text-foreground/80 outline-none hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-ring"
              onClick={() => addValue(name)}
            >
              {`{${name}}`}
            </button>
          ))}
          <button
            type="button"
            aria-expanded={valuesOpen}
            className={cn(FAINT_LINK, "ml-1")}
            onClick={() => setValuesOpen(!valuesOpen)}
          >
            <Chevron open={valuesOpen} />
            All values
          </button>
        </div>
      )}
      {valuesOpen && editable && <ValuesTable values={values} />}
      {(state.kind === "editing" || state.kind === "confirming" || state.kind === "saved") &&
        state.reading.kind === "accepted" && (
          <Preview heading={preview} reading={state.reading} values={values} />
        )}
      {state.kind === "editing" && <Problems reading={state.reading} line={state.text} />}
      <RowFoot state={state} onSave={save} onDiscard={() => setDraft(null)} />
    </div>
  );
}

function fieldText(state: CommandRowState): string {
  switch (state.kind) {
    case "loading":
    case "off":
      return "";
    case "editing":
    case "confirming":
    case "saved":
    case "refused":
      return state.text;
    case "unavailable":
      return state.text ?? "";
  }
}

function usePreview(): { heading: string; values: PreviewValues } {
  const login = useGitHubStore((state) =>
    state.status?.kind === "connected" ? state.status.login : null,
  );
  const queue = useReviewQueueStore((state) =>
    login === null ? null : queueFor(state.entry, login),
  );
  const worktrees = usePullRequestStore((state) => state.worktrees.rows);
  const template = useSettingsStore((state) => state.resolved.pullRequestPrompt);
  const source = previewSource(queue?.phase === "loaded" ? queue.value : null);
  return {
    heading: previewHeading(source),
    values: previewValues(source, dataFolderOf(worktrees), template),
  };
}

function Chevron({ open }: { open: boolean }): ReactElement {
  return (
    <ChevronRight
      aria-hidden="true"
      className={cn(
        "size-3.5 transition-transform duration-(--duration-fast)",
        open && "rotate-90",
      )}
    />
  );
}

function ExamplesMenu({
  disabled,
  onPick,
}: {
  disabled: boolean;
  onPick: (line: string) => void;
}): ReactElement {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        disabled={disabled}
        render={
          <Button variant="ghost" size="sm" className="ml-auto h-6 px-2 text-sm text-text-muted" />
        }
      >
        Examples
        <ChevronDownIcon className="text-text-faint" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" sideOffset={4} className="w-80">
        {EXAMPLES.map((example) => (
          <DropdownMenuItem
            key={example.name}
            className="flex flex-col items-start gap-0.5 py-1.5"
            onClick={() => onPick(example.line)}
          >
            <span className="text-sm text-foreground">{example.name}</span>
            <span className="text-xs leading-snug text-text-muted">{example.note}</span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function ValuesTable({ values }: { values: PreviewValues }): ReactElement {
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 rounded-md border border-border px-3 py-2 text-xs">
      {COMMAND_VALUES.map((name) => {
        const value = shownValue(name, values[name]);
        return (
          <div key={name} className="contents">
            <dt className="font-mono text-code text-foreground">{`{${name}}`}</dt>
            <dd className="min-w-0 leading-snug text-text-muted">
              {valueMeaning(name)}
              <span className="block truncate text-text-faint">
                <span className="font-mono">{variableOf(name)}</span>
                {!value.empty && " "}
                {!value.empty && (
                  <TooltipHint content={value.whole} side="top" align="start">
                    <span className="ml-3">{value.shown}</span>
                  </TooltipHint>
                )}
              </span>
            </dd>
          </div>
        );
      })}
    </dl>
  );
}

function Preview({
  heading,
  reading,
  values,
}: {
  heading: string;
  reading: Extract<CommandReading, { kind: "accepted" }>;
  values: PreviewValues;
}): ReactElement {
  return (
    <div className="flex flex-col gap-1.5 rounded-md bg-foreground/[0.04] px-3 py-2">
      <p className="text-xs text-text-muted">{heading}</p>
      <p className="flex flex-wrap items-baseline gap-x-1.5 gap-y-1 font-mono text-code leading-6 text-foreground [font-variant-ligatures:none]">
        <span data-command-program className="font-semibold break-all">
          {reading.program}
        </span>
        {reading.line.arguments.map((word, index) => (
          <ArgumentBox key={index} pieces={previewArgument(word, values)} />
        ))}
      </p>
      <p className="text-xs leading-snug text-text-muted">
        {`Each box is one argument, handed to ${reading.program} whole. A long value is cut short here to fit; point at it to see all of it. Your shell never reads what is inside a box, so a value's quotes, spaces or $ stay as they are.`}
      </p>
      <p className="text-xs leading-snug text-text-muted">
        {`For &&, a pipe or a shell variable, write a script and name it here. Reviewer also sets every value as an environment variable, such as ${variableOf("worktree")}, for a script to read.`}
      </p>
    </div>
  );
}

function ArgumentBox({ pieces }: { pieces: readonly PreviewPiece[] }): ReactElement {
  return (
    <span
      data-command-argument
      className="inline-flex min-h-6 max-w-full min-w-4 flex-wrap items-center gap-y-0.5 rounded border border-border bg-background px-1 leading-5 whitespace-pre-wrap"
    >
      {pieces.map((piece, index) =>
        piece.kind === "text" ? (
          <span key={index} className="break-all">
            {piece.text}
          </span>
        ) : (
          <TooltipHint key={index} content={piece.value.whole} side="top" align="start">
            <span
              className={cn(
                "inline-block rounded-sm bg-foreground/[0.08] px-1 whitespace-nowrap text-foreground",
                piece.value.empty && "font-sans text-xs text-text-faint italic",
              )}
            >
              {piece.value.shown}
            </span>
          </TooltipHint>
        ),
      )}
    </span>
  );
}

function Problems({
  reading,
  line,
}: {
  reading: CommandReading;
  line: string;
}): ReactElement | null {
  switch (reading.kind) {
    case "empty":
      return null;
    case "refused":
      return (
        <ul className="flex flex-col gap-0.5 text-sm leading-snug">
          {reading.refusals.map((refusal) => (
            <li key={JSON.stringify(refusal)} className="text-destructive">
              {refusalSentence(refusal, line)}
            </li>
          ))}
        </ul>
      );
    case "accepted":
      return reading.notes.length === 0 ? null : (
        <ul className="flex flex-col gap-0.5 text-sm leading-snug">
          {reading.notes.map((note) => (
            <li key={JSON.stringify(note)} className="text-text-muted">
              {noteSentence(note)}
            </li>
          ))}
        </ul>
      );
  }
}

function RowFoot({
  state,
  onSave,
  onDiscard,
}: {
  state: CommandRowState;
  onSave: () => void;
  onDiscard: () => void;
}): ReactElement | null {
  switch (state.kind) {
    case "loading":
    case "off":
    case "saved":
    case "refused":
    case "unavailable":
      return null;
    case "editing":
      return (
        <div className="flex flex-col gap-1.5">
          {state.notice !== null && (
            <p role="status" className="text-sm leading-snug text-foreground">
              <WithSettingsLink text={noticeSentence(state.notice, state)} />
            </p>
          )}
          <div className="flex items-center justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={onDiscard}>
              Discard
            </Button>
            <Button variant="outline" size="sm" disabled={!state.canSave} onClick={onSave}>
              Save…
            </Button>
          </div>
          <p className="text-right text-xs text-text-faint">
            You&apos;ll confirm the command once more in a macOS dialog.
          </p>
        </div>
      );
    case "confirming":
      return (
        <div className="flex items-center justify-end">
          <Button variant="outline" size="sm" disabled>
            <LoaderCircle className="animate-spin" />
            Confirm the command in the dialog…
          </Button>
        </div>
      );
  }
}

function SavedLine({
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
        <div
          role="status"
          className={cn(
            "flex items-start gap-2 rounded-md border px-3 py-2 text-sm leading-5",
            WARNING_CALLOUT,
          )}
        >
          <TriangleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-warning" />
          <p>
            {words.sentence}
            {again}
          </p>
        </div>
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
    <div
      role="status"
      className={cn(
        "flex items-start gap-2 rounded-md border px-3 py-2 text-sm leading-5",
        WARNING_CALLOUT,
      )}
    >
      <TriangleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-warning" />
      <div className="flex flex-col gap-1">
        <p>{STORED_REFUSED_SENTENCE}</p>
        <ul className="flex flex-col gap-0.5 text-text-muted">
          {reasons.map((reason) => (
            <li key={reason}>{reason}</li>
          ))}
        </ul>
      </div>
    </div>
  );
}

function noticeSentence(
  notice: EditingNotice,
  state: Extract<CommandRowState, { kind: "editing" }>,
): string {
  switch (notice.kind) {
    case "refused":
      return proposeRefusalSentence(notice.refusal, state.shell, state.text);
    case "notSavedYet":
      return "Not saved yet.";
  }
}
