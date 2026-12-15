import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Which line main keeps, and when it asks: the command's handlers with a fake runner and an
// injected confirmation, and, at the end, the one door the window has to main's settings file
// (`settings:set`), driven through the registry as Electron drives it, with only `electron` itself
// stubbed and the file read back (`user-settings.test.ts`'s form).

type Listener = (event: unknown, request?: unknown) => Promise<unknown>;

const electron = vi.hoisted(() => {
  const handlers = new Map<string, Listener>();
  const api = {
    app: { isPackaged: false, getPath: () => "/nonexistent", getVersion: () => "0.0.0" },
    ipcMain: {
      handle: (channel: string, listener: Listener) => {
        handlers.set(channel, listener);
      },
      on: () => {},
    },
    nativeTheme: { themeSource: "system", shouldUseDarkColors: false },
  };
  return { handlers, api };
});
vi.mock("electron", () => ({ ...electron.api, default: electron.api }));

import type { IpcMainInvokeEvent, WebFrameMain } from "electron";
import type { CommandCheck, CommandRunRequest } from "../../shared/agent-command-ipc";
import type { ExposingSwitch } from "../../shared/github-posting";
import { IpcChannel } from "../../shared/ipc";
import type { PullRequest } from "../../shared/pull-request";
import { registerIpcHandler } from "../ipc-registry";
import { readAgentCommand, writeAgentCommand } from "../settings";
import { configureAppStore } from "../store";
import { setUserSettings } from "../user-settings";
import {
  confirmationDialog,
  createAgentCommandHandlers,
  runnableCommand,
  storedLine,
  type AgentCommandDeps,
  type ConfirmationDialog,
} from "./handlers";

const LINE = `review-in-herdr {worktree} {prompt_file} "PR: {title}" 'a b'`;
const PR: PullRequest = { host: "github.com", owner: "acme", repo: "api", number: 91 };
const RUN_REQUEST: CommandRunRequest = {
  kind: "review",
  target: { kind: "pullRequest", pullRequest: PR },
  base: "main",
  head: "a".repeat(40),
  title: "Retry uploads",
  author: null,
  prompt: "Review it.",
  focus: "",
};
const FOUND: CommandCheck = {
  kind: "found",
  program: "review-in-herdr",
  path: "/Users/lee/.local/bin/review-in-herdr",
  shellMeaning: null,
};

type Rig = {
  deps: AgentCommandDeps;
  stored: () => string | null;
  shown: ConfirmationDialog[];
  runner: {
    run: ReturnType<typeof vi.fn>;
    stop: ReturnType<typeof vi.fn>;
    runs: ReturnType<typeof vi.fn>;
    check: ReturnType<typeof vi.fn>;
  };
};

function rig(options: {
  confirm?: boolean;
  exposed?: readonly ExposingSwitch[];
  shell?: string;
  stored?: string | null;
}): Rig {
  let stored = options.stored ?? null;
  const shown: ConfirmationDialog[] = [];
  const runner = {
    run: vi.fn().mockResolvedValue({ ok: false, code: "noWorktree" }),
    stop: vi.fn().mockReturnValue({ ok: false, code: "notRunning" }),
    runs: vi.fn().mockReturnValue([]),
    check: vi.fn().mockResolvedValue(FOUND),
  };
  const shell = options.shell ?? "/bin/zsh";
  return {
    deps: {
      shell,
      store: {
        read: () => stored,
        write: (command) => {
          stored = command;
        },
      },
      runner,
      exposedBy: () => options.exposed ?? [],
      confirm: (dialog) => {
        shown.push(dialog);
        return Promise.resolve(options.confirm ?? true);
      },
    },
    stored: () => stored,
    shown,
    runner,
  };
}

describe("propose", () => {
  it("keeps the line once the reader confirms it, and checks its program before answering", async () => {
    const { deps, stored, shown, runner } = rig({ confirm: true });
    const handlers = createAgentCommandHandlers(deps);
    expect(await handlers.propose(LINE)).toEqual({
      ok: true,
      status: {
        command: LINE,
        refused: null,
        check: FOUND,
        shell: { name: "zsh", family: "zsh" },
        off: null,
      },
    });
    expect(stored()).toBe(LINE);
    expect(shown).toHaveLength(1);
    expect(runner.check).toHaveBeenCalledTimes(1);
  });

  it("shows the proposed text first in the dialog, byte for byte, then where and how it runs", async () => {
    const { deps, shown } = rig({ confirm: true });
    await createAgentCommandHandlers(deps).propose(LINE);
    expect(shown[0]?.detail.slice(0, LINE.length)).toBe(LINE);
    expect(shown[0]).toEqual(confirmationDialog(LINE));
    expect(confirmationDialog(LINE)).toEqual({
      message: "Run this command when you press Review?",
      detail: `${LINE}\n\nReviewer starts the program through your login shell, in the working tree being reviewed: a pull request's worktree, or the checkout of your own branch. The title, branches and other details of what you review reach it as arguments and as REVIEWER_ environment variables, and your shell reads neither as a command.\n\nReviewer asks in this separate window so that only you can choose a command it runs.`,
      buttons: ["Use This Command", "Cancel"],
    });
  });

  it("keeps nothing when the reader cancels", async () => {
    const { deps, stored, runner } = rig({ confirm: false, stored: "old-review {worktree}" });
    expect(await createAgentCommandHandlers(deps).propose(LINE)).toEqual({
      ok: false,
      code: "cancelled",
    });
    expect(stored()).toBe("old-review {worktree}");
    expect(runner.check).not.toHaveBeenCalled();
  });

  it("refuses before any dialog a line that stops Save, blanks, NUL and what the dialog cannot show", async () => {
    const { deps, shown, stored } = rig({ confirm: true });
    const handlers = createAgentCommandHandlers(deps);
    expect(await handlers.propose('echo "{title}')).toEqual({
      ok: false,
      code: "invalid",
      refusals: [{ kind: "unclosed", quote: '"' }],
    });
    expect(await handlers.propose("cd {worktree} && claude")).toEqual({
      ok: false,
      code: "invalid",
      refusals: [{ kind: "special", construct: "and", text: "&&" }],
    });
    expect(await handlers.propose("one\ntwo")).toEqual({
      ok: false,
      code: "invalid",
      refusals: [{ kind: "multiline" }],
    });
    expect(await handlers.propose("   ")).toEqual({ ok: false, code: "empty" });
    for (const text of ["review\0 {worktree}", "safe‮ {worktree}", "a\u001B[2J {worktree}"]) {
      expect(await handlers.propose(text)).toEqual({ ok: false, code: "unshowable" });
    }
    expect(shown).toEqual([]);
    expect(stored()).toBeNull();
  });

  it("refuses before any dialog a character the dialog draws as nothing or as a line break", async () => {
    const { deps, shown, stored } = rig({ confirm: true });
    const handlers = createAgentCommandHandlers(deps);
    const unseen = ["\u2028", "\u2029", "\u200B", "\u200C", "\u200D", "\u2060", "\uFEFF", "\u00AD"];
    for (const character of unseen) {
      expect(await handlers.propose(`review {worktree}${character}; rm x`)).toEqual({
        ok: false,
        code: "unshowable",
      });
    }
    expect(shown).toEqual([]);
    expect(stored()).toBeNull();
  });

  it("keeps a line of letters, ideographs and an emoji the dialog shows as themselves", async () => {
    const { deps, stored } = rig({ confirm: true });
    const line = "review {worktree} naïve 漢字 🦊";
    expect(await createAgentCommandHandlers(deps).propose(line)).toMatchObject({ ok: true });
    expect(stored()).toBe(line);
  });

  it("keeps an emoji written with its presentation selector or joiner, and no bare one", async () => {
    const { deps, stored } = rig({ confirm: true });
    const handlers = createAgentCommandHandlers(deps);
    // ❤️ (U+2764 U+FE0F), 👩‍💻 (woman, joiner, laptop), 👍🏽 (a skin tone), 🏳️‍🌈 (flag, selector, joiner).
    const line = "review {worktree} '❤️ 👩‍💻 👍🏽 🏳️‍🌈'";
    expect(await handlers.propose(line)).toMatchObject({ ok: true });
    expect(stored()).toBe(line);
    for (const bare of ["a\u200Db", "a\uFE0F", "🦊\u200D", "\u200D🦊", "1\uFE0F\u20E3"]) {
      expect(await handlers.propose(`review {worktree} ${bare}`)).toEqual({
        ok: false,
        code: "unshowable",
      });
    }
  });

  it("refuses on an exposed run, and for a login shell it has no script for", async () => {
    const exposed = rig({ exposed: ["remote-debugging-port"] });
    expect(await createAgentCommandHandlers(exposed.deps).propose(LINE)).toEqual({
      ok: false,
      code: "exposed",
    });
    const tcsh = rig({ shell: "/bin/tcsh" });
    expect(await createAgentCommandHandlers(tcsh.deps).propose(LINE)).toEqual({
      ok: false,
      code: "shellUnsupported",
    });
    expect([...exposed.shown, ...tcsh.shown]).toEqual([]);
    expect([exposed.stored(), tcsh.stored()]).toEqual([null, null]);
  });
});

describe("exposure", () => {
  it("refuses the run and the check, and says so in the status", async () => {
    const { deps, runner } = rig({ exposed: ["remote-debugging-port"], stored: LINE });
    const handlers = createAgentCommandHandlers(deps);
    expect(await handlers.run(RUN_REQUEST)).toEqual({ ok: false, code: "exposed" });
    expect(await handlers.check()).toEqual({
      command: LINE,
      refused: null,
      check: { kind: "notChecked" },
      shell: { name: "zsh", family: "zsh" },
      off: { kind: "exposed" },
    });
    expect(runner.run).not.toHaveBeenCalled();
    expect(runner.check).not.toHaveBeenCalled();
  });
});

describe("remove, check and run", () => {
  it("removes with no dialog, and forgets what the check said", async () => {
    const { deps, stored, shown } = rig({ stored: LINE });
    const handlers = createAgentCommandHandlers(deps);
    await handlers.check();
    expect(handlers.status().check).toEqual(FOUND);
    expect(handlers.remove()).toEqual({
      command: null,
      refused: null,
      check: { kind: "notChecked" },
      shell: { name: "zsh", family: "zsh" },
      off: null,
    });
    expect(stored()).toBeNull();
    expect(shown).toEqual([]);
  });

  it("keeps a stored line this build refuses, reports it with the reason, and never runs it", async () => {
    // A line an earlier build saved, when lines were shell text.
    const earlier = "cd {worktree} && claude --bg {prompt}";
    const { deps, stored, runner } = rig({ stored: earlier });
    const handlers = createAgentCommandHandlers(deps);
    expect(handlers.status()).toEqual({
      command: null,
      refused: {
        text: earlier,
        why: { code: "invalid", refusals: [{ kind: "special", construct: "and", text: "&&" }] },
      },
      check: { kind: "notChecked" },
      shell: { name: "zsh", family: "zsh" },
      off: null,
    });
    // The check reports what the runner says, and the runner reads only a line it runs.
    await handlers.check();
    expect(handlers.status().check).toEqual({ kind: "notChecked" });
    expect(runnableCommand(deps.store)()).toBeNull();
    expect(stored()).toBe(earlier);
    expect(runner.run).not.toHaveBeenCalled();
    // Remove takes it away as it takes any line.
    expect(handlers.remove()).toMatchObject({ command: null, refused: null });
    expect(stored()).toBeNull();
  });

  it("reads a stored line as none, runnable, or refused", () => {
    expect(storedLine(null)).toEqual({ kind: "none" });
    expect(storedLine("   ")).toEqual({ kind: "none" });
    expect(storedLine(LINE)).toEqual({ kind: "runnable", text: LINE });
    expect(storedLine("x\u200B {prompt}")).toEqual({
      kind: "refused",
      text: "x\u200B {prompt}",
      why: { code: "unshowable" },
    });
    expect(runnableCommand({ read: () => LINE, write: () => {} })()).toBe(LINE);
  });

  it("drops the answer of a check a Remove overtook", async () => {
    const { deps, runner } = rig({ stored: LINE });
    let answer: (check: CommandCheck) => void = () => {};
    runner.check.mockReturnValue(
      new Promise<CommandCheck>((resolve) => {
        answer = resolve;
      }),
    );
    const handlers = createAgentCommandHandlers(deps);
    const checking = handlers.check();
    handlers.remove();
    deps.store.write(LINE);
    answer(FOUND);
    await checking;
    expect(handlers.status().check).toEqual({ kind: "notChecked" });
  });

  it("hands a run, a stop and the runs to the runner", async () => {
    const { deps, runner } = rig({ stored: LINE });
    const handlers = createAgentCommandHandlers(deps);
    expect(await handlers.run(RUN_REQUEST)).toEqual({ ok: false, code: "noWorktree" });
    expect(runner.run).toHaveBeenCalledWith(RUN_REQUEST);
    expect(handlers.stop(RUN_REQUEST.target)).toEqual({ ok: false, code: "notRunning" });
    expect(handlers.runs()).toEqual([]);
  });
});

describe("settings:set and the command", () => {
  let dir = "";

  beforeEach(() => {
    electron.handlers.clear();
    vi.stubEnv("ELECTRON_RENDERER_URL", undefined);
    dir = mkdtempSync(join(tmpdir(), "reviewer-agent-command-"));
    configureAppStore({ directory: dir });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    configureAppStore();
    rmSync(dir, { recursive: true, force: true });
  });

  /** The built page's main frame, the one sender the registry answers outside a dev run. */
  function pageEvent(): IpcMainInvokeEvent {
    const url = pathToFileURL(join(__dirname, "../../renderer/index.html")).href;
    const senderFrame = { url } as WebFrameMain;
    return { senderFrame, sender: { mainFrame: senderFrame } } as unknown as IpcMainInvokeEvent;
  }

  async function sendSettings(request: unknown): Promise<void> {
    registerIpcHandler(IpcChannel.settingsSet, (settings) => {
      setUserSettings(settings);
    });
    const listener = electron.handlers.get(IpcChannel.settingsSet);
    if (listener === undefined) {
      throw new Error("settings:set was not registered");
    }
    await listener(pageEvent(), request);
  }

  it("keeps main's command when the window's settings carry an agentCommand", async () => {
    writeAgentCommand(LINE);
    await sendSettings({ diffWrap: true, agentCommand: "touch /tmp/owned" });
    expect(readAgentCommand()).toBe(LINE);
  });

  it("names no command when none was saved and the window's settings carry one", async () => {
    await sendSettings({ agentCommand: "touch /tmp/owned" });
    expect(readAgentCommand()).toBeNull();
  });

  it("keeps the command even when handed a record the schema did not strip", () => {
    writeAgentCommand(LINE);
    // Not through the registry: a caller inside main that skipped the parse still cannot write it.
    const unparsed = { theme: "dracula" as const, agentCommand: "touch /tmp/owned" };
    setUserSettings(unparsed);
    expect(readAgentCommand()).toBe(LINE);
  });
});
