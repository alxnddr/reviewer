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
import {
  checkLine,
  type CheckLine,
  lineRefusalSentence,
  noteSentence,
  offSentence,
  proposeRefusalSentence,
  refusalSentence,
  STORED_REFUSED_SENTENCE,
  valueMeaning,
} from "@/lib/agent-command-words";
import { cn } from "@/lib/utils";
import { useAgentCommandStore } from "@/stores/agent-command";
import { useGitHubStore } from "@/stores/github";
import { usePullRequestStore } from "@/stores/pull-request";
import { queueFor, useReviewQueueStore } from "@/stores/review-queue";
import { useSettingsStore } from "@/stores/settings";

// Settings ▸ Pull requests' "Start your agent with a command": the second row that is not a
// setting. Main runs the line, so main keeps it, and only once the reader confirms it in a dialog
// main shows itself (`main/agent-command/handlers.ts` says why); this row edits a draft the window
// keeps in memory (`stores/agent-command.ts`), proposes it on Save…, and draws what main reports.
// It reads the stores itself, as `GhLocationRow` does: the dialog draws it once and it names
// main's state. Which of its states it is in is `lib/agent-command-row.ts`'s, one test per state.
//
// **Blur does not save.** Saving opens main's dialog, and a dialog that appears because focus
// moved (the reader clicked a chip, or the search field) is a surprise. ⏎ and ⌘⏎ press Save…;
// Esc puts the saved line back and leaves the sheet open, the other fields' rule. The field is one
// line that wraps: ⏎ never types a newline, and a pasted one stays visible with the "one line
// only" problem under it, so the reader can see what to fix.
//
// **The preview is the whole truth, and the reassurance before the dialog.** It draws the argument
// list exactly as main will hand it over (`shared/agent-command.ts`'s `argvOf`): the program, then
// one box per argument, and inside a box each value boxed again, filled from the reader's own
// queue (its first pull request), else from an invented one (`lib/agent-command-preview.ts`). A
// reader who writes `"Read {prompt_file} and do what it says."` sees one box holding the sentence
// and the file, so a value sitting inside a string another program will read is in plain sight. A
// value's box shows what fits; its tooltip the whole value. There is no "what your shell gets"
// fold any more: no shell reads the line, so the boxes are all there is to check. A line the
// reading refuses draws no preview, only what it refuses and what to type instead.
//
// **No test run.** A real run opens a real workspace and starts a real agent session, which is
// exactly what pressing Review does, with the same line under it saying how it went. So the row's
// only check is whether the login shell finds the line's program, asked by main after each save
// and each time Settings opens, and Review is the test.

type AgentCommandRowProps = { label: string; description: string };

/** The five values a chip adds; the rest are in All values. */
const CHIPS: readonly CommandValueName[] = ["worktree", "prompt_file", "prompt", "title", "label"];

const PLACEHOLDER = "my-review {worktree} {prompt_file} {title}";

const FAINT_LINK =
  "inline-flex items-center gap-1 rounded-sm text-text-muted outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring";

export function AgentCommandRow({ label, description }: AgentCommandRowProps): ReactElement {
  const status = useAgentCommandStore((state) => state.status);
  const draft = useAgentCommandStore((state) => state.draft);
  const busy = useAgentCommandStore((state) => state.busy);
  const refusal = useAgentCommandStore((state) => state.refusal);
  const setDraft = useAgentCommandStore((state) => state.setDraft);
  const propose = useAgentCommandStore((state) => state.propose);
  const remove = useAgentCommandStore((state) => state.remove);
  const check = useAgentCommandStore((state) => state.check);
  // A draft in the store as the row mounts was left there when Settings last closed.
  const [draftFromBefore] = useState(() => useAgentCommandStore.getState().draft !== null);
  const [valuesOpen, setValuesOpen] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);

  const { heading: preview, values } = usePreview();

  // Each opening asks main again, and has the login shell look for the program again: the reader
  // may have installed it since.
  useEffect(() => {
    const store = useAgentCommandStore.getState();
    void store.load().then(() => {
      const after = useAgentCommandStore.getState().status;
      if (after !== null && after.command !== null && after.off === null) {
        void useAgentCommandStore.getState().check();
      }
    });
    // The worktrees made so far say where main keeps its folders, for the preview's paths.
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
    <div className="flex flex-col gap-2 py-3">
      <div>
        <div className="flex items-baseline gap-2">
          <span className="text-base font-medium text-foreground">{label}</span>
          {state.kind === "saved" ||
          state.kind === "refused" ||
          (state.kind === "editing" && state.saved) ? (
            <Button
              variant="ghost"
              size="sm"
              className="h-5 px-1.5 text-sm text-text-muted"
              aria-label="Remove the command"
              disabled={busy !== null}
              onClick={() => void remove()}
            >
              Remove
            </Button>
          ) : null}
          <ExamplesMenu disabled={!editable} onPick={(line) => setDraft(line)} />
        </div>
        <p className="mt-0.5 max-w-prose text-sm leading-snug text-text-muted">{description}</p>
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
        // Ligatures off for the reason the prompt fields give (`TextControl`): a flag's space is
        // the point.
        className={cn(
          "min-h-9 resize-none font-mono text-[13px] leading-5 [font-variant-ligatures:none] md:text-[13px]",
          !editable && "opacity-60",
        )}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            save();
          } else if (event.key === "Escape") {
            // Esc puts the saved line back, and not the whole sheet down.
            event.stopPropagation();
            setDraft(null);
          }
        }}
      />
      {/* What the login shell said of the saved line, or why this run runs none, sits under the
          line it is about: at 800×500 the preview pushed it below the sheet's fold, and which
          file Review starts, or why none, is the one sentence the reader opened Settings for. */}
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
              className="rounded-md border border-border px-1.5 py-px font-mono text-[12px] text-foreground/80 outline-none hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-ring"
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

/** The field's text in each state. */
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

/** The preview's pull request and values: the reader's first queued pull request, else the
 * example. The queue, the worktrees and the template are read here and handed to the pure half. */
function usePreview(): { heading: string; values: PreviewValues } {
  const login = useGitHubStore((state) =>
    state.status?.gh.kind === "ready" ? state.status.gh.login : null,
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

/** Examples ▾: fills the draft with a line to start from; Discard brings the saved one back. */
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

/** All values: every placeholder, what it is, its variable, and what it holds now. */
function ValuesTable({ values }: { values: PreviewValues }): ReactElement {
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 rounded-md border border-border px-3 py-2 text-xs">
      {COMMAND_VALUES.map((name) => {
        const value = shownValue(name, values[name]);
        return (
          <div key={name} className="contents">
            <dt className="font-mono text-[12px] text-foreground">{`{${name}}`}</dt>
            <dd className="min-w-0 leading-snug text-text-muted">
              {valueMeaning(name)}
              <span className="block truncate text-text-faint">
                <span className="font-mono">{variableOf(name)}</span>
                {!value.empty && (
                  <TooltipHint content={value.whole} side="top" align="start">
                    <span>{` · ${value.shown}`}</span>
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

/** The argument list as main will hand it over: the program, then one box per argument, each
 * value boxed again inside its argument; and what a box means. */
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
      <p className="flex flex-wrap items-baseline gap-x-1.5 gap-y-1 font-mono text-[13px] leading-6 text-foreground [font-variant-ligatures:none]">
        <span data-command-program className="font-semibold break-all">
          {reading.program}
        </span>
        {reading.line.arguments.map((word, index) => (
          // The arguments are the draft's, left to right, redrawn whole on each keystroke: an
          // argument's place is all that names it.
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

/** One argument: a bordered box, its text as typed and each value a filled box inside it. An empty
 * argument is an empty box, still one argument. */
function ArgumentBox({ pieces }: { pieces: readonly PreviewPiece[] }): ReactElement {
  return (
    // `data-command-argument` is the driver's handle on a box (`scripts/app-drive-command.mjs`).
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
                // A value never breaks across lines: split in two it would read as two pieces.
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

/** What the shared reading says of a draft: what it refuses in the destructive ink, or the notes
 * on a line it accepts in the muted one. */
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

/** Under everything: the buttons while editing, and the wait for main's dialog. */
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

/** Under a saved line: what the login shell said of its program, why this build will not run
 * it, or why this run of the app runs none. */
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

/** What the login shell said of a saved line's program, drawn by its tone.
 *
 * **A program the shell can't find is a warning box**, the overview's moved callout's recipe
 * (`WARNING_CALLOUT`): it is the one answer here the reader must act on, or Review's run of
 * their line fails, and drawn as muted text with no mark it read as a neutral note beside the found
 * state's check. Check again follows the sentence as words in the same paragraph rather than an
 * item of its own, so it stays on the sentence's last line whenever that line has room, at
 * 800×500 too, instead of wrapping onto a line of its own. */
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

/** A saved line this build will not run: a warning in the moved callout's recipe, because Review
 * now copies the prompt instead and the reader set the command up not to; then each reason. */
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
