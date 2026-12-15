import type { CommandReading, CommandValueName } from "../../../shared/agent-command";
import { readCommand } from "../../../shared/agent-command-read";
import type {
  AgentCommandStatus,
  CommandCheck,
  CommandOff,
  LineRefusal,
  LoginShell,
  ProposeRefusal,
} from "../../../shared/agent-command-ipc";
import type { CommandBusy } from "../stores/agent-command";

type SavedCheck = CommandCheck | { kind: "checking" };

export type EditingNotice =
  | { kind: "refused"; refusal: ProposeRefusal | { code: "unexpected" } }
  | { kind: "notSavedYet" };

export type CommandRowState =
  | { kind: "loading" }
  | { kind: "off"; shell: LoginShell }
  | {
      kind: "editing";
      text: string;
      shell: LoginShell;
      reading: CommandReading;
      canSave: boolean;
      saved: boolean;
      notice: EditingNotice | null;
    }
  | { kind: "confirming"; text: string; shell: LoginShell; reading: CommandReading }
  | { kind: "saved"; text: string; shell: LoginShell; reading: CommandReading; check: SavedCheck }
  | { kind: "refused"; text: string; shell: LoginShell; why: LineRefusal }
  | { kind: "unavailable"; text: string | null; shell: LoginShell; off: CommandOff };

export type CommandRowInput = {
  status: AgentCommandStatus | null;
  draft: string | null;
  busy: CommandBusy;
  refusal: ProposeRefusal | { code: "unexpected" } | null;
  draftFromBefore: boolean;
};

export function commandRowState({
  status,
  draft,
  busy,
  refusal,
  draftFromBefore,
}: CommandRowInput): CommandRowState {
  if (status === null) {
    return { kind: "loading" };
  }
  const { shell } = status;
  if (status.off !== null) {
    return {
      kind: "unavailable",
      text: status.command ?? status.refused?.text ?? null,
      shell,
      off: status.off,
    };
  }
  if (busy === "proposing" && draft !== null) {
    return { kind: "confirming", text: draft, shell, reading: readCommand(draft) };
  }
  if (draft !== null) {
    const reading = readCommand(draft);
    return {
      kind: "editing",
      text: draft,
      shell,
      reading,
      canSave: reading.kind === "accepted",
      saved: status.command !== null || status.refused !== null,
      notice: editingNotice(refusal, draftFromBefore),
    };
  }
  if (status.refused !== null) {
    return { kind: "refused", text: status.refused.text, shell, why: status.refused.why };
  }
  if (status.command === null) {
    return { kind: "off", shell };
  }
  return {
    kind: "saved",
    text: status.command,
    shell,
    reading: readCommand(status.command),
    check: busy === "checking" ? { kind: "checking" } : status.check,
  };
}

function editingNotice(
  refusal: CommandRowInput["refusal"],
  draftFromBefore: boolean,
): EditingNotice | null {
  if (refusal !== null) {
    return { kind: "refused", refusal };
  }
  return draftFromBefore ? { kind: "notSavedYet" } : null;
}

type Insertion = { text: string; caret: number };

export function insertPlaceholder(
  text: string,
  start: number,
  end: number,
  name: CommandValueName,
): Insertion {
  const before = text.slice(0, start);
  const spaced = before === "" || /\s$/u.test(before) ? "" : " ";
  const inserted = `${spaced}{${name}}`;
  return { text: `${before}${inserted}${text.slice(end)}`, caret: start + inserted.length };
}

export type Example = { name: string; line: string; note: string };

export const EXAMPLES: readonly Example[] = [
  {
    name: "Your own script",
    line: "my-review {worktree} {prompt_file} {title}",
    note: "Replace my-review with your script. It gets the folder, a file with the prompt, and the title.",
  },
  {
    name: "Claude Code, in the background",
    line: 'claude --bg --name {label} "Read {prompt_file} and do what it says."',
    note: "Starts a background session in the worktree. See it with claude agents.",
  },
];
