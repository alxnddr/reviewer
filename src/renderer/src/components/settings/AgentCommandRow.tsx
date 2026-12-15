import { useEffect, useRef, useState, type ReactElement } from "react";
import { ChevronDownIcon, ChevronRight, LoaderCircle } from "lucide-react";
import {
  AGENT_COMMAND_MAX,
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
import { Textarea } from "@/components/ui/textarea";
import { WithSettingsLink } from "@/components/GitHubSettingsLink";
import {
  commandRowState,
  EXAMPLES,
  insertPlaceholder,
  type CommandRowState,
  type EditingNotice,
} from "@/lib/agent-command-row";
import { proposeRefusalSentence } from "@/lib/agent-command-refusal-words";
import { cn } from "@/lib/utils";
import { useAgentCommandStore } from "@/stores/agent-command";
import { usePullRequestStore } from "@/stores/pull-request";
import { FAINT_LINK, SavedLine } from "@/components/settings/CommandCheck";
import { Preview, Problems, usePreview, ValuesTable } from "@/components/settings/CommandPreview";

type AgentCommandRowProps = { label: string };

const CHIPS: readonly CommandValueName[] = ["worktree", "prompt_file", "prompt", "title", "label"];

const PLACEHOLDER = "my-review {worktree} {prompt_file} {title}";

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

  useEffect(loadCommandRow, []);

  const state = commandRowState({ status, draft, busy, refusal, draftFromBefore });
  const text = fieldText(state);
  const editable = EDITABLE.has(state.kind);
  const canSave = state.kind === "editing" && state.canSave;
  const previewed = acceptedReading(state);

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
        <ValueChips
          valuesOpen={valuesOpen}
          onAdd={addValue}
          onToggleValues={() => setValuesOpen(!valuesOpen)}
        />
      )}
      {valuesOpen && editable && <ValuesTable values={values} />}
      {previewed !== null && <Preview heading={preview} reading={previewed} values={values} />}
      {state.kind === "editing" && <Problems reading={state.reading} line={state.text} />}
      <RowFoot state={state} onSave={save} onDiscard={() => setDraft(null)} />
    </div>
  );
}

const EDITABLE: ReadonlySet<CommandRowState["kind"]> = new Set([
  "off",
  "editing",
  "saved",
  "refused",
]);

type AcceptedReading = Extract<CommandReading, { kind: "accepted" }>;

type ValueChipsProps = {
  valuesOpen: boolean;
  onAdd: (name: CommandValueName) => void;
  onToggleValues: () => void;
};

function loadCommandRow(): void {
  void useAgentCommandStore
    .getState()
    .load()
    .then(() => {
      const after = useAgentCommandStore.getState().status;
      if (after !== null && after.command !== null && after.off === null) {
        void useAgentCommandStore.getState().check();
      }
    });
  const pullRequests = usePullRequestStore.getState();
  if (pullRequests.worktrees.phase === "idle") {
    void pullRequests.refreshWorktrees();
  }
}

function acceptedReading(state: CommandRowState): AcceptedReading | null {
  const shown = state.kind === "editing" || state.kind === "confirming" || state.kind === "saved";
  return shown && state.reading.kind === "accepted" ? state.reading : null;
}

function ValueChips({ valuesOpen, onAdd, onToggleValues }: ValueChipsProps): ReactElement {
  return (
    <div className="flex flex-wrap items-center gap-1.5 text-xs text-text-muted">
      <span>Add</span>
      {CHIPS.map((name) => (
        <button
          key={name}
          type="button"
          className="rounded-md border border-border px-1.5 py-px font-mono text-code text-foreground/80 outline-none hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-ring"
          onClick={() => onAdd(name)}
        >
          {`{${name}}`}
        </button>
      ))}
      <button
        type="button"
        aria-expanded={valuesOpen}
        className={cn(FAINT_LINK, "ml-1")}
        onClick={onToggleValues}
      >
        <Chevron open={valuesOpen} />
        All values
      </button>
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
