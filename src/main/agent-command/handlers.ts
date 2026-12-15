import { BrowserWindow, dialog, type MessageBoxOptions } from "electron";
import { basename } from "node:path";
import { shellFamily } from "../../shared/agent-command";
import { readCommand } from "../../shared/agent-command-read";
import type {
  AgentCommandStatus,
  CommandCheck,
  CommandOff,
  CommandProposeResponse,
  CommandRun,
  CommandRunRequest,
  CommandRunResponse,
  CommandStopResponse,
  CommandTarget,
  LineRefusal,
} from "../../shared/agent-command-ipc";
import type { ExposingSwitch } from "../../shared/github-posting";
import { IpcChannel } from "../../shared/ipc";
import { withoutUnshowable } from "../../shared/unshowable";
import { registerIpcHandler } from "../ipc-registry";
import type { CommandRunner } from "./runner";

export type ConfirmationDialog = {
  message: string;
  detail: string;
  buttons: readonly [confirm: string, cancel: string];
};

export function confirmationDialog(text: string): ConfirmationDialog {
  return {
    message: "Run this command when you press Review?",
    detail: [
      text,
      "Reviewer starts the program through your login shell, in the working tree being reviewed: a pull request's worktree, or the checkout of your own branch. The title, branches and other details of what you review reach it as arguments and as REVIEWER_ environment variables, and your shell reads neither as a command.",
      "Reviewer asks in this separate window so that only you can choose a command it runs.",
    ].join("\n\n"),
    buttons: ["Use This Command", "Cancel"],
  };
}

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

export type CommandStore = { read: () => string | null; write: (command: string | null) => void };

const UNSEEN_IN_DIALOG = /[\p{Default_Ignorable_Code_Point}\p{Zl}\p{Zp}]/u;

const EMOJI_SEQUENCE =
  /\p{Extended_Pictographic}[\p{Emoji_Modifier}\u{FE0F}]*(?:\u{200D}\p{Extended_Pictographic}[\p{Emoji_Modifier}\u{FE0F}]*)*/gu;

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

export function runnableCommand(store: CommandStore): () => string | null {
  return () => {
    const stored = storedLine(store.read());
    return stored.kind === "runnable" ? stored.text : null;
  };
}

export type AgentCommandDeps = {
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
  stop: (target: CommandTarget) => CommandStopResponse;
};

const NOT_CHECKED: CommandCheck = { kind: "notChecked" };

export function createAgentCommandHandlers(deps: AgentCommandDeps): AgentCommandHandlers {
  const family = shellFamily(deps.shell);
  let check: CommandCheck = NOT_CHECKED;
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
    stop: (target) => deps.runner.stop(target),
  };
}

export function registerAgentCommandIpcHandlers(handlers: AgentCommandHandlers): void {
  registerIpcHandler(IpcChannel.commandStatus, () => handlers.status());
  registerIpcHandler(IpcChannel.commandPropose, ({ text }) => handlers.propose(text));
  registerIpcHandler(IpcChannel.commandRemove, () => handlers.remove());
  registerIpcHandler(IpcChannel.commandCheck, () => handlers.check());
  registerIpcHandler(IpcChannel.commandRun, (request) => handlers.run(request));
  registerIpcHandler(IpcChannel.commandRuns, () => handlers.runs());
  registerIpcHandler(IpcChannel.commandStop, ({ target }) => handlers.stop(target));
}
