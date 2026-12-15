import { type ReactElement } from "react";
import { COMMAND_VALUES, variableOf, type CommandReading } from "../../../../shared/agent-command";
import { TooltipHint } from "@/components/ui/tooltip";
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
import { valueMeaning } from "@/lib/agent-command-words";
import { refusalSentence } from "@/lib/agent-command-refusal-words";
import { noteSentence } from "@/lib/agent-command-refusal-words";
import { cn } from "@/lib/utils";
import { useGitHubStore } from "@/stores/github";
import { usePullRequestStore } from "@/stores/pull-request";
import { queueFor, useReviewQueueStore } from "@/stores/review-queue";
import { useSettingsStore } from "@/stores/settings";

export function usePreview(): { heading: string; values: PreviewValues } {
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

export function ValuesTable({ values }: { values: PreviewValues }): ReactElement {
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

export function Preview({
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
        {/* Read by scripts/app-drive-command.mjs. */}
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

export function Problems({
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
