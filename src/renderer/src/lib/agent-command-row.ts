import {
  readCommand,
  type CommandReading,
  type CommandValueName,
} from "../../../shared/agent-command";
import type {
  AgentCommandStatus,
  CommandCheck,
  CommandOff,
  LineRefusal,
  LoginShell,
  ProposeRefusal,
} from "../../../shared/agent-command-ipc";
import type { CommandBusy } from "../stores/agent-command";

// The state of Settings ▸ Pull requests' command row (`components/settings/AgentCommandRow.tsx`),
// decided here from what main reports, the draft the window keeps, and what is being asked, so
// every state the row can be in has a test and the component only draws one.
//
// The states, by what the reader can do in each:
//
//   - `loading`: main has not answered yet; the row draws its sentence and nothing to press.
//   - `off`: nothing saved, the field empty. The chips and Examples, no preview, no buttons.
//   - `editing`: the field differs from what is saved. The preview of the draft when the reading
//     accepts it, else what it refuses; its notes; Discard and Save… (Save… only while the reading
//     accepts it), and a notice when there is one: why the last Save… kept nothing, or that the
//     draft is from before Settings was closed.
//   - `confirming`: Save… pressed, main's dialog is up. The field is read-only until it answers.
//   - `saved`: what main keeps, unchanged in the field, with what the login shell said of its
//     program, or `checking` while it is asked.
//   - `refused`: main keeps a line this build will not run (`AgentCommandStatus.refused`), in the
//     field and editable, under a warning that Review copies the prompt instead, with why. Editing
//     it is `editing`; Remove takes it away.
//   - `unavailable`: this run of the app will not run a command at all (an exposed run, or a login
//     shell whose quoting the script is not written for). The saved line, if any, read-only; no
//     Save, because main would refuse it.

/** What the login shell said, or that it is being asked now. */
export type SavedCheck = CommandCheck | { kind: "checking" };

/** A sentence over the buttons while editing: why the last Save… kept nothing, or that the draft
 * was left there when Settings closed. */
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
      /** The line as it would be saved: the preview when accepted, the refusals when not. */
      reading: CommandReading;
      canSave: boolean;
      /** Whether a line is saved (Remove is offered, Discard brings it back). */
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
  /** A draft was in the store when Settings opened: it was left there unsaved. */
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

/** A placeholder typed at the caret by a chip: the field's text and where the caret goes after
 * it. A space goes before it when the caret follows anything but a space, so `my-review` and a
 * chip make `my-review {worktree}`, not `my-review{worktree}`. A selection is replaced. */
export type Insertion = { text: string; caret: number };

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

/** An example line the Examples menu fills the draft with, never the saved line. Each one is a line
 * the reading accepts, which `agent-command-row.test.ts` holds. */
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
