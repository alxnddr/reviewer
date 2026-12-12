import { BrowserWindow, dialog, type MessageBoxOptions } from "electron";
import { basename } from "node:path";
import { readCommand, shellFamily } from "../../shared/agent-command";
import type {
  AgentCommandStatus,
  CommandCheck,
  CommandOff,
  CommandProposeResponse,
  CommandRun,
  CommandRunRequest,
  CommandRunResponse,
  CommandStopResponse,
  LineRefusal,
} from "../../shared/agent-command-ipc";
import type { ExposingSwitch } from "../../shared/github-posting";
import { IpcChannel } from "../../shared/ipc";
import type { PullRequest } from "../../shared/pull-request";
import { withoutUnshowable } from "../../shared/unshowable";
import { registerIpcHandler } from "../ipc-registry";
import type { CommandRunner } from "./runner";

// The command's rows of the IPC table, and the one decision only main may make about the command:
// which line it keeps. Everything here but the binding (`registerAgentCommandIpcHandlers`) and the
// dialog (`confirmInDialog`) runs without Electron, its runner, store and confirmation handed in.
//
// **The command is main's key, never a `Settings` key**, by `github/gh/chosen-gh.ts`'s argument: a
// value the window can write (`settings:set`) is a value anything that gets script into the window
// can write, and main runs this one. So the window only proposes a line (`command:propose`), and
// main keeps it in `settings.json`'s `agentCommand` (`main/settings.ts`, beside `ghPath`) only once
// the reader has confirmed it. `writeUserSettings` takes nothing but `SETTING_KEYS` from the
// window, so `settings:set` cannot reach it either. A stored line this build refuses (hand-edited,
// or saved by a build with other rules) is kept and never run: `status` reports it as `refused`
// with the reason, so Settings shows it and the reader changes or removes it (`storedLine`).
//
// **The confirmation is the reassurance.** Main shows its own message box, a sheet on the window,
// with the exact text first and then where it runs and that a pull request's text reaches it only
// as values, never as part of the command; and why it asks at all. A native sheet, because it is
// the place macOS uses for a decision only the person at the keyboard makes, and nothing the
// window draws can answer it. It is shown once per save: never per keystroke, never on Remove,
// never on Review. Before it, main refuses what it would not keep: an exposed run, a login shell
// whose quoting the script is not written for, a line with a problem that stops Save (the same
// reading the window draws), a line of blanks, and a character the dialog cannot show as itself
// (control characters, NUL among them, direction overrides, and characters drawn as nothing or as
// a line break), so the text the reader confirms is the text that runs. `confirmInDialog` reaches `dialog.showMessageBox` through the module
// object at call time, never a method bound to a local, so the driver can answer it the way it
// answers `shell.openExternal`.
//
// **A PATH the last check found unsafe stops Review.** The check after Save, and each time Settings
// opens, asks the login shell for its PATH (`shell.ts`) and finds the file Review would start
// (`program-lookup.ts`); while the latest answer says that PATH holds a folder that is not a full
// path, `command:run` answers `unsafePath` before anything starts, so the press copies the prompt
// and says why. The run script refuses the same PATH on its own, and one holding a folder inside
// the pull request's worktree, for a PATH that differs there or changed since the check.
//
// **Exposure.** On a run started with a switch that hands the window to another program
// (`github/exposure.ts`), a door that drives the window could press Review; so `command:propose`,
// `command:run` and the check are refused, and `command:status` says so (`off`). Remove
// and Stop only take away, and stay.

/** What main's dialog says, as the handler hands it to `confirm`. */
export type ConfirmationDialog = {
  message: string;
  detail: string;
  buttons: readonly [confirm: string, cancel: string];
};

/** The dialog for `text`: the text first, verbatim, then the two things a careful reader wants
 * confirmed, and why main asks. */
export function confirmationDialog(text: string): ConfirmationDialog {
  return {
    message: "Run this command when you press Review?",
    detail: [
      text,
      "Reviewer starts the program through your login shell, inside the pull request's worktree. The pull request's title, branches and other details reach it as arguments and as REVIEWER_ environment variables, and your shell reads neither as a command.",
      "Reviewer asks in this separate window so that only you can choose a command it runs.",
    ].join("\n\n"),
    buttons: ["Use This Command", "Cancel"],
  };
}

/** Shows `options` as a sheet on the app's window; true for its first button. Return confirms and
 * Esc cancels, as in every macOS sheet. */
export async function confirmInDialog(options: ConfirmationDialog): Promise<boolean> {
  const box: MessageBoxOptions = {
    type: "question",
    message: options.message,
    detail: options.detail,
    buttons: [...options.buttons],
    defaultId: 0,
    cancelId: 1,
    noLink: true,
  };
  const owner = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0] ?? null;
  const answer =
    owner === null ? await dialog.showMessageBox(box) : await dialog.showMessageBox(owner, box);
  return answer.response === 0;
}

/** Where the command is kept: main's settings file. */
export type CommandStore = { read: () => string | null; write: (command: string | null) => void };

/** Characters a dialog draws as nothing, or as a line break, that `withoutUnshowable` keeps: the
 * zero-width space, joiners and word joiner, the byte-order mark, the soft hyphen and the rest of
 * Unicode's default-ignorable code points, and the line and paragraph separators. That rule is for
 * showing someone else's text (a remote's error line, the history's quotes); here the text is the
 * reader's own, about to run, and a character they cannot see in the confirmation is text they did
 * not confirm. */
const UNSEEN_IN_DIALOG = /[\p{Default_Ignorable_Code_Point}\p{Zl}\p{Zp}]/u;

/** An emoji as people type it: a pictograph, each followed by any skin tones and the emoji
 * presentation selector (U+FE0F), joined to the next by a zero-width joiner (U+200D). The
 * selector and the joiner are default-ignorable, but inside such a sequence they are part of the
 * one picture the dialog draws ("❤️", "👩‍💻"), so they are taken out before the unseen check; a
 * bare joiner or selector anywhere else is still refused. A keycap ("1️⃣") and a subdivision
 * flag, whose tags are default-ignorable too, are not emoji by this rule and are refused. */
const EMOJI_SEQUENCE =
  /\p{Extended_Pictographic}[\p{Emoji_Modifier}\u{FE0F}]*(?:\u{200D}\p{Extended_Pictographic}[\p{Emoji_Modifier}\u{FE0F}]*)*/gu;

/** Why main would not keep `text` as the command: a reason the line cannot run, blanks, or null
 * when it would keep it (the confirmation aside). */
export function lineRefusal(text: string): LineRefusal | { code: "empty" } | null {
  const outsideEmoji = text.replaceAll(EMOJI_SEQUENCE, "");
  if (withoutUnshowable(text) !== text || UNSEEN_IN_DIALOG.test(outsideEmoji)) {
    return { code: "unshowable" };
  }
  const reading = readCommand(text);
  switch (reading.kind) {
    case "empty": {
      return { code: "empty" };
    }
    case "refused": {
      return { code: "invalid", refusals: [...reading.refusals] };
    }
    case "accepted": {
      return null;
    }
  }
}

/** What main's file holds: no line (a line of blanks, which no build saves, counts as none), a
 * line this build runs, or one it keeps and refuses to run (see the header). */
export type StoredLine =
  | { kind: "none" }
  | { kind: "runnable"; text: string }
  | { kind: "refused"; text: string; why: LineRefusal };

export function storedLine(text: string | null): StoredLine {
  if (text === null) {
    return { kind: "none" };
  }
  const refusal = lineRefusal(text);
  if (refusal === null) {
    return { kind: "runnable", text };
  }
  return refusal.code === "empty" ? { kind: "none" } : { kind: "refused", text, why: refusal };
}

/** The runner's read of the store: the saved line when this build runs it, else null. */
export function runnableCommand(store: CommandStore): () => string | null {
  return () => {
    const stored = storedLine(store.read());
    return stored.kind === "runnable" ? stored.text : null;
  };
}

export type AgentCommandDeps = {
  /** The reader's login shell (`os.userInfo().shell`), "" when the account names none. */
  shell: string;
  store: CommandStore;
  runner: Pick<CommandRunner, "run" | "stop" | "runs" | "check">;
  exposedBy: () => readonly ExposingSwitch[];
  confirm: (dialog: ConfirmationDialog) => Promise<boolean>;
};

export type AgentCommandHandlers = {
  status: () => AgentCommandStatus;
  propose: (text: string) => Promise<CommandProposeResponse>;
  remove: () => AgentCommandStatus;
  check: () => Promise<AgentCommandStatus>;
  run: (request: CommandRunRequest) => Promise<CommandRunResponse>;
  runs: () => CommandRun[];
  stop: (pr: PullRequest) => CommandStopResponse;
};

const NOT_CHECKED: CommandCheck = { kind: "notChecked" };

export function createAgentCommandHandlers(deps: AgentCommandDeps): AgentCommandHandlers {
  const family = shellFamily(deps.shell);
  let check: CommandCheck = NOT_CHECKED;
  /** Counts asks, so an answer a newer ask or a Remove replaced is dropped. */
  let asked = 0;

  const off = (): CommandOff | null => {
    if (deps.exposedBy().length > 0) {
      return { kind: "exposed" };
    }
    return family === "unsupported" ? { kind: "shellUnsupported" } : null;
  };

  const status = (): AgentCommandStatus => {
    const base = { shell: { name: basename(deps.shell), family }, off: off() };
    const stored = storedLine(deps.store.read());
    switch (stored.kind) {
      case "none": {
        return { ...base, command: null, refused: null, check: NOT_CHECKED };
      }
      case "runnable": {
        return { ...base, command: stored.text, refused: null, check };
      }
      case "refused": {
        return {
          ...base,
          command: null,
          refused: { text: stored.text, why: stored.why },
          check: NOT_CHECKED,
        };
      }
    }
  };

  const recheck = async (): Promise<void> => {
    asked += 1;
    const ask = asked;
    const answer = await deps.runner.check();
    if (ask === asked) {
      check = answer;
    }
  };

  const forget = (): void => {
    asked += 1;
    check = NOT_CHECKED;
  };

  return {
    status,
    propose: async (text) => {
      const refused = off();
      if (refused !== null) {
        return { ok: false, code: refused.kind };
      }
      const refusal = lineRefusal(text);
      if (refusal !== null) {
        return { ok: false, ...refusal };
      }
      if (!(await deps.confirm(confirmationDialog(text)))) {
        return { ok: false, code: "cancelled" };
      }
      deps.store.write(text);
      forget();
      await recheck();
      return { ok: true, status: status() };
    },
    remove: () => {
      deps.store.write(null);
      forget();
      return status();
    },
    check: async () => {
      if (off()?.kind !== "exposed") {
        await recheck();
      }
      return status();
    },
    run: (request) => {
      if (off()?.kind === "exposed") {
        return Promise.resolve({ ok: false, code: "exposed" });
      }
      return check.kind === "unsafePath"
        ? Promise.resolve({ ok: false, code: "unsafePath" })
        : deps.runner.run(request);
    },
    runs: () => deps.runner.runs(),
    stop: (pr) => deps.runner.stop(pr),
  };
}

/** Binds the handlers to their channels; the registry checks the sender and parses both ways. */
export function registerAgentCommandIpcHandlers(handlers: AgentCommandHandlers): void {
  registerIpcHandler(IpcChannel.commandStatus, () => handlers.status());
  registerIpcHandler(IpcChannel.commandPropose, ({ text }) => handlers.propose(text));
  registerIpcHandler(IpcChannel.commandRemove, () => handlers.remove());
  registerIpcHandler(IpcChannel.commandCheck, () => handlers.check());
  registerIpcHandler(IpcChannel.commandRun, (request) => handlers.run(request));
  registerIpcHandler(IpcChannel.commandRuns, () => handlers.runs());
  registerIpcHandler(IpcChannel.commandStop, ({ pullRequest }) => handlers.stop(pullRequest));
}
