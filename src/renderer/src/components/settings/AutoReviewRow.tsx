import { useEffect, useRef, useState, type ReactElement } from "react";
import { limitsOf } from "../../../../shared/auto-review";
import {
  resolveAutoReview,
  type AutoReviewMaxLines,
  type AutoReviewSender,
  type AutoReviewSettings,
  type QueueWatchEvery,
  type StoredAutoReview,
} from "../../../../shared/settings";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { BooleanControl, SelectControl } from "@/components/settings/SettingControl";
import {
  asksMain,
  autoReviewPatch,
  autoReviewRowState,
  blockedSentence,
  lastStartSentence,
  readSenders,
  skipSentence,
  todaySentence,
  UNCONFIRMED_SENTENCE,
  type AutoReviewRowState,
} from "@/lib/auto-review-row";
import type { AutoReviewEntry, SelectOption } from "@/lib/settings-catalog";
import { useCoarseNow } from "@/lib/use-coarse-now";
import { useAgentCommandStore } from "@/stores/agent-command";
import { useQueueWatchStore } from "@/stores/queue-watch";

// Settings ▸ GitHub's "Review automatically": a toggle, the limits under it while it is on, and
// what main did with them (`auto-review:status`): today's count, the last review it started, and
// the last one it skipped and why. While the background check is off or there is no command to
// run, the row says which, because main would start nothing (`lib/auto-review-row.ts`). Turning it
// on, or loosening a limit, goes through main's own dialog first (`main/queue-watch/consent.ts`),
// and the setting is written only once main says the reader confirmed.

type AutoReviewRowProps = {
  entry: AutoReviewEntry;
  value: AutoReviewSettings;
  stored: StoredAutoReview | undefined;
  watch: QueueWatchEvery;
  onChange: (value: StoredAutoReview | undefined) => void;
};

type FromKind = AutoReviewSettings["from"]["kind"];

const FROM_OPTIONS: readonly SelectOption<FromKind>[] = [
  { value: "anyone", label: "Anyone" },
  { value: "only", label: "Only these people" },
];

type LinesChoice = "off" | "200" | "400" | "800" | "1500" | "3000";

const LINES_OPTIONS: readonly SelectOption<LinesChoice>[] = [
  { value: "200", label: "200 lines" },
  { value: "400", label: "400 lines" },
  { value: "800", label: "800 lines" },
  { value: "1500", label: "1,500 lines" },
  { value: "3000", label: "3,000 lines" },
  { value: "off", label: "Any size" },
];

type PerDayChoice = "1" | "2" | "3" | "5" | "10";

const PER_DAY_OPTIONS: readonly SelectOption<PerDayChoice>[] = [
  { value: "1", label: "1 a day" },
  { value: "2", label: "2 a day" },
  { value: "3", label: "3 a day" },
  { value: "5", label: "5 a day" },
  { value: "10", label: "10 a day" },
];

function linesValue(choice: LinesChoice): AutoReviewMaxLines {
  return choice === "off" ? "off" : Number(choice);
}

/** The option a stored value is drawn as: its own, else the default's, for a hand-edited number. */
function optionFor<Value extends string>(
  options: readonly SelectOption<Value>[],
  stored: string,
  fallback: Value,
): Value {
  return options.find((option) => option.value === stored)?.value ?? fallback;
}

export function AutoReviewRow({
  entry,
  value,
  stored,
  watch,
  onChange,
}: AutoReviewRowProps): ReactElement {
  const command = useAgentCommandStore((state) => state.status);
  const status = useQueueWatchStore((state) => state.auto);
  const now = useCoarseNow();

  useEffect(() => {
    void useQueueWatchStore.getState().load();
  }, []);

  const state = autoReviewRowState({ settings: value, watch, command, status });
  const confirm = useQueueWatchStore((store) => store.confirmAuto);
  const change = async (knobs: Partial<StoredAutoReview>): Promise<boolean> => {
    const next = autoReviewPatch(stored, knobs);
    const nextValue = resolveAutoReview(next ?? {});
    if (asksMain(value, nextValue) && !(await confirm(limitsOf(nextValue)))) {
      return false;
    }
    onChange(next);
    return true;
  };
  const blockedOff = state.kind === "blocked" && !state.on;

  return (
    <div className="py-3" data-auto-review-row>
      <div className="flex items-start justify-between gap-6">
        <div className="min-w-0 flex-1">
          <span className="text-base font-medium text-foreground">{entry.label}</span>
          <p className="mt-0.5 max-w-prose text-sm leading-snug text-text-muted">
            {entry.description}
          </p>
        </div>
        <div className="flex shrink-0 items-center pt-0.5">
          <BooleanControl
            value={value.on && !blockedOff}
            label={entry.label}
            disabled={blockedOff}
            onChange={(on) => void change({ on: on ? true : undefined })}
          />
        </div>
      </div>
      {state.kind === "blocked" && (
        <p role="status" className="mt-2 max-w-prose text-sm leading-snug text-foreground">
          {blockedSentence(state.why)}
        </p>
      )}
      {state.kind === "unconfirmed" && (
        <div role="status" className="mt-2 flex max-w-prose items-center gap-3">
          <p className="text-sm leading-snug text-foreground">{UNCONFIRMED_SENTENCE}</p>
          <Button
            variant="outline"
            size="sm"
            className="shrink-0"
            onClick={() => void confirm(limitsOf(value))}
          >
            Confirm…
          </Button>
        </div>
      )}
      {value.on && !blockedOff && <Knobs value={value} change={change} />}
      <StatusLines state={state} perDay={value.perDay} now={now} />
    </div>
  );
}

function Knobs({
  value,
  change,
}: {
  value: AutoReviewSettings;
  change: (knobs: Partial<StoredAutoReview>) => Promise<boolean>;
}): ReactElement {
  return (
    <div className="mt-3 flex max-w-xl flex-col gap-2.5 border-l border-border pl-4">
      <Knob label="From">
        <SelectControl
          value={value.from.kind}
          options={FROM_OPTIONS}
          label="Review pull requests from"
          onChange={(kind) =>
            change({ from: kind === "anyone" ? { kind } : { kind, senders: sendersOf(value) } })
          }
        />
      </Knob>
      {value.from.kind === "only" && (
        <SendersField
          senders={value.from.senders}
          onChange={(senders) => change({ from: { kind: "only", senders } })}
        />
      )}
      <Knob label="Largest pull request">
        <SelectControl
          value={optionFor(LINES_OPTIONS, String(value.maxLines), "800")}
          options={LINES_OPTIONS}
          label="Largest pull request to review"
          onChange={(choice) => change({ maxLines: linesValue(choice) })}
        />
      </Knob>
      <Knob label="At most">
        <SelectControl
          value={optionFor(PER_DAY_OPTIONS, String(value.perDay), "3")}
          options={PER_DAY_OPTIONS}
          label="Reviews started automatically a day"
          onChange={(choice) => change({ perDay: Number(choice) })}
        />
      </Knob>
      <Knob label="Also when new commits are pushed">
        <BooleanControl
          value={value.newCommits}
          label="Also when new commits are pushed"
          onChange={(on) => change({ newCommits: on ? true : undefined })}
        />
      </Knob>
    </div>
  );
}

function sendersOf(value: AutoReviewSettings): AutoReviewSender[] {
  return value.from.kind === "only" ? value.from.senders : [];
}

function Knob({ label, children }: { label: string; children: ReactElement }): ReactElement {
  return (
    <div className="flex items-center justify-between gap-4">
      <span className="text-sm text-foreground">{label}</span>
      {children}
    </div>
  );
}

/** The names, typed as text: saved on ⏎, when focus moves elsewhere in the window, and when the
 * row goes away with names unsaved (another tab, Settings closed), so typed names are never lost.
 * Not when the window itself loses focus: main's dialog for a loosening takes it, and so does a
 * look at another app. Esc, or a change main was not allowed to make, puts the saved names back. */
function SendersField({
  senders,
  onChange,
}: {
  senders: readonly string[];
  onChange: (senders: AutoReviewSender[]) => Promise<boolean>;
}): ReactElement {
  const saved = senders.join(", ");
  const [draft, setDraft] = useState(saved);
  const [left, setLeft] = useState<readonly string[]>([]);
  const pending = useRef(false);
  useEffect(() => {
    setDraft(saved);
  }, [saved]);
  const commit = (text: string): void => {
    const read = readSenders(text);
    setLeft(read.left);
    setDraft(read.senders.join(", "));
    if (pending.current || read.senders.join(", ") === saved) {
      return;
    }
    pending.current = true;
    void onChange(read.senders).then((written) => {
      pending.current = false;
      if (!written) {
        setDraft(saved);
      }
    });
  };
  const unsaved = useRef<(() => void) | null>(null);
  unsaved.current = draft === saved ? null : () => commit(draft);
  useEffect(() => () => unsaved.current?.(), []);
  return (
    <div className="flex flex-col gap-1">
      <Input
        value={draft}
        aria-label="People and teams"
        placeholder="Logins or org/team, separated by commas"
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => {
          if (document.hasFocus()) {
            commit(draft);
          }
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            commit(draft);
          } else if (event.key === "Escape") {
            event.stopPropagation();
            setDraft(saved);
          }
        }}
      />
      <p className="text-xs text-text-faint">{sendersHint(left, senders.length)}</p>
    </div>
  );
}

function sendersHint(left: readonly string[], named: number): string {
  if (left.length > 0) {
    return `Left out ${left.join(", ")}: not a GitHub login or org/team.`;
  }
  return named === 0
    ? "Reviewer reviews nobody's pull requests until you name someone."
    : "A team matches a pull request whose review was asked of that team.";
}

function StatusLines({
  state,
  perDay,
  now,
}: {
  state: AutoReviewRowState;
  perDay: number;
  now: Date;
}): ReactElement | null {
  if (state.kind !== "on" || state.status === null) {
    return null;
  }
  const { today, last, lastSkip } = state.status;
  const head = [
    todaySentence(today, perDay),
    ...(last === null ? [] : [lastStartSentence(last, now)]),
  ];
  return (
    <div role="status" className="mt-3 max-w-prose">
      <p className="text-xs text-text-faint">{head.join(" · ")}</p>
      {lastSkip !== null && (
        <p className="mt-1 text-xs text-text-faint">{skipSentence(lastSkip)}</p>
      )}
    </div>
  );
}
