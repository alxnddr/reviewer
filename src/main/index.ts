// First, before any other module of main's own runs: Node's network globals go (the module says
// why, and what the bundle loads ahead of it).
import "./network-globals";
import { app, BrowserWindow } from "electron";
import { homedir, tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { optimizer } from "@electron-toolkit/utils";
import appIcon from "../../build/icon.png?asset";
import { IpcEvent } from "../shared/ipc";
import {
  confirmInDialog,
  createAgentCommandHandlers,
  registerAgentCommandIpcHandlers,
  runnableCommand,
} from "./agent-command/handlers";
import { createCommandRunner } from "./agent-command/runner";
import { crashLogPath, installCrashHandlers } from "./crash";
import { bringForward, keepDrivenRunOffScreen } from "./drive-background";
import { createGitRunner } from "./git/runner";
import { createGitHubClient } from "./github/client";
import { exposingSwitches } from "./github/exposure";
import { createReaderGh } from "./github/gh/gh";
import { storeArchive } from "./archive";
import { registerIpcHandlers } from "./ipc";
import { storeProjectFolders } from "./local-branches/folders";
import { localBranchDeps, registerLocalBranchesIpcHandlers } from "./local-branches/handlers";
import { locateBranchCheckout } from "./local-branches/prepare";
import { createLocalBranchScanner } from "./local-branches/scan";
import { installApplicationMenu, syncPullRequestMenuItem } from "./menu";
import { pullRequestDeps } from "./pull-request/handlers";
import { writeAutoReviewConsent } from "./queue-watch/handlers";
import { createSshRunner } from "./pull-request/ssh";
import { reviewOpenFromArgv } from "./review/guard";
import { importReviewSessionFromArg, type ReviewOpenDeps } from "./review/handlers";
import { createArrivalNotice } from "./review/arrival-notice";
import { createReviewOpenQueue } from "./review/open-queue";
import { createProgressStore } from "./review/progress";
import { createRecentReads } from "./review/recent";
import { storeRelocations } from "./review/relocations";
import { repinReviewSessions } from "./review/source";
import { createSessionStore } from "./sessions";
import { flushSessionsThenTerminateGit } from "./shutdown";
import { applyPersistedTheme } from "./theme";
import { readAgentCommand, writeAgentCommand } from "./settings";
import { createMainWindow, whenPageLoaded } from "./window";

// Pin the product name imperatively so an unpackaged run matches the packaged app
// (electron-builder's `productName`). Without it Electron falls back to package.json `name`
// ("reviewer"), so the menu bar, notifications, and the userData directory would all read
// lowercase and diverge from prod. Set before the single-instance lock so the lock and the
// session store key off "Reviewer". (The dock *tooltip* still reads "Electron" in dev — that
// is the Electron.app bundle's own identity, and only becomes "Reviewer" once packaged.)
app.setName("Reviewer");

// Before anything that can throw, including the lock: from here on an escaped throw or
// rejection is logged where it can be retrieved instead of vanishing. `crashLogPath` reads
// `app.getPath`, which is why this sits below `setName` and not above it.
installCrashHandlers(crashLogPath());

// A driven run under REVIEWER_DRIVE_BACKGROUND (unpackaged only) never reaches the screen; out of
// the Dock before the lock and every window (`drive-background.ts`).
keepDrivenRunOffScreen();

if (app.requestSingleInstanceLock()) {
  const gitRunner = createGitRunner();
  // The reader's own branches, from the projects folders main keeps (`main/local-branches/`).
  const projectFolders = storeProjectFolders();
  const branchScanner = createLocalBranchScanner({
    runner: gitRunner,
    folders: projectFolders.list,
    now: () => new Date(),
    // Read only once a scan runs, after `branchDeps` below exists.
    worktreesRoot: () => branchDeps.worktreesRoot(),
  });
  const sessionStore = createSessionStore({ onChange: syncPullRequestMenuItem });
  // Beside the sessions store, in userData, for the same reason it is: this is the app's own
  // record of its reader, not the CLI's output — `~/.rvw/reviews` belongs to `rvw emit`, and
  // the app writing progress into it would make two programs owners of one directory.
  // `app.getPath` is only legal after `setName` above, which is why it is read here and not
  // at module scope.
  const progressStore = createProgressStore(join(app.getPath("userData"), "progress"));
  // The reader's `gh`, found and asked lazily — nothing runs until a GitHub call or the status
  // wants it (`main/github/gh/gh.ts`). Run from userData, which is no repository.
  // `ssh -G`, for Review Pull Request…'s locate of a checkout cloned through an ssh alias.
  const ssh = createSshRunner(process.env);
  const gh = createReaderGh({ cwd: app.getPath("userData") });
  // Read once: a run's switches do not change under it (`github/exposure.ts`). One function for
  // the GitHub rows and the reader's command, which both refuse what a door into the window could
  // drive.
  const exposed = exposingSwitches({
    packaged: app.isPackaged,
    hasSwitch: (name) => app.commandLine.hasSwitch(name),
    argv: process.argv,
    env: process.env,
  });
  const exposedBy = (): typeof exposed => exposed;
  // The reader's command (`main/agent-command/`): main's own key, kept only once the reader
  // confirms the line in main's dialog, and run in their login shell inside the pull request's
  // worktree. Its runs are not stopped at quit (`agent-command/runner.ts` says why); its
  // first-word check is, below.
  const account = userInfo();
  const loginShell = account.shell ?? "";
  const commandStore = {
    read: readAgentCommand,
    // Review automatically was confirmed for one line: a new one, or none, takes that away.
    write: (command: string | null) => {
      const changed = command !== readAgentCommand();
      writeAgentCommand(command);
      if (changed) {
        writeAutoReviewConsent(null);
      }
    },
  };
  const commandRunner = createCommandRunner({
    account: { shell: loginShell, home: homedir(), user: account.username, tmpdir: tmpdir() },
    worktreesDir: join(app.getPath("userData"), "worktrees"),
    historyDir: join(app.getPath("userData"), "history"),
    // Beside the worktrees and the histories, for their reason: `~/.rvw` is the CLI's, and a file
    // in the worktree is the reader's work to the flow.
    runsDir: join(app.getPath("userData"), "runs"),
    branchCheckout: (repo, branch) => locateBranchCheckout(branchDeps, repo, branch),
    command: runnableCommand(commandStore),
    now: () => new Date(),
    // To every window, and with nothing but the channel: each asks again over `command:runs`.
    changed: () => {
      for (const window of BrowserWindow.getAllWindows()) {
        window.webContents.send(IpcEvent.commandRunsChanged);
      }
    },
  });
  const reviewDeps: ReviewOpenDeps = {
    runner: gitRunner,
    store: sessionStore,
    progress: progressStore,
    relocations: storeRelocations(),
    // Review Pull Request…'s worktrees live beside the progress records, in userData, for the
    // same reason: `~/.rvw` is the CLI's (`main/pull-request/worktrees.ts` has the layout). The
    // open path reads it too, to know the pull request of a review written in one.
    worktreesDir: join(app.getPath("userData"), "worktrees"),
    recentReads: createRecentReads(),
  };
  const branchDeps = localBranchDeps(
    reviewDeps,
    branchScanner,
    join(app.getPath("userData"), "history"),
  );

  // Restored reviews are re-decided against what this machine has now — frozen last night, live
  // this morning if the worktree was pulled in between (see `review/source.ts`). Started here,
  // before `ready`, because it needs nothing but git and the stores; and awaited by the renderer's
  // `sessions:list` and by every launch import, so neither sees a pin that is about to change.
  const sessionsRepinned = repinReviewSessions(reviewDeps).catch((error: unknown) => {
    console.error("Restored reviews could not be re-pinned:", error);
  });

  // macOS delivers a launch-by-file through `open-file` (dock drop / Finder
  // double-click), which can fire before `ready` on a cold start; the queue owns
  // the import → reveal ordering and the pre-ready buffering.
  const openQueue = createReviewOpenQueue({
    importSession: async (request) => {
      // An import can dedupe onto a restored session, or relocate one, so it must not race the
      // re-pin rewriting that same session.
      await sessionsRepinned;
      return importReviewSessionFromArg(reviewDeps, request);
    },
    hasWindow: () => BrowserWindow.getAllWindows().length > 0,
    createWindow: () => {
      createMainWindow();
    },
    focusWindow: () => {
      const existing = BrowserWindow.getAllWindows()[0];
      if (existing !== undefined) {
        bringForward(existing);
      }
    },
    whenWindowReady: async () => {
      // The window exists from the moment `createMainWindow` returns, but its page does not:
      // a `send` before the load finishes is dropped without a trace. On a cold start the
      // import can win that race, so the push waits here for the page it is meant for.
      const target = BrowserWindow.getAllWindows()[0];
      if (target !== undefined) {
        await whenPageLoaded(target);
      }
    },
    notifySessionsChanged: () => {
      for (const window of BrowserWindow.getAllWindows()) {
        window.webContents.send(IpcEvent.sessionsChanged);
      }
    },
    announce: createArrivalNotice((session) => sessionStore.setActive(session.id)),
  });

  app.on("open-file", (event, filePath) => {
    // Denying the default keeps Electron from routing the path anywhere else; we
    // own delivery from here.
    event.preventDefault();
    openQueue.enqueue({ path: filePath, repo: null });
  });

  app.on("second-instance", (_event, argv, workingDirectory) => {
    // `reviewer path/to/x.reviewer` against a running app: resolve the arg
    // against the caller's cwd (guaranteed after `ready`), import, and re-list.
    const request = reviewOpenFromArgv(argv, workingDirectory);
    if (request !== null) {
      openQueue.enqueue(request);
      return;
    }
    // No file arg — a plain relaunch is a focus request (macOS keeps the app
    // alive with zero windows; `open -n` / direct exec lands here, not `activate`).
    const existing = BrowserWindow.getAllWindows()[0];
    if (existing) {
      bringForward(existing);
    } else {
      createMainWindow();
    }
  });

  // Graceful shutdown: the pending session write lands before git children are
  // torn down; then every other child main started goes too — any gh still running and the
  // login shell detection may be asking, any `ssh -G`, and any first-word check of the reader's
  // command. Not the command's runs: their job is to start what outlives the app.
  app.on("will-quit", () => {
    flushSessionsThenTerminateGit(sessionStore, gitRunner);
    gh.terminateAll();
    ssh.terminateAll();
    commandRunner.stopChecks();
  });

  void app.whenReady().then(() => {
    keepDrivenRunOffScreen();
    app.on("browser-window-created", (_, window) => {
      optimizer.watchWindowShortcuts(window);
    });

    // macOS shows the dock icon, not the window icon (window.ts). A packaged app takes it from
    // the bundle's icon.icns, but an unpackaged run (`bun dev`, `electron-vite preview`) is the
    // bare Electron binary and would otherwise show Electron's default — set it explicitly so
    // dev matches the shipped icon. Harmless where the bundle already provides one.
    if (process.platform === "darwin") {
      app.dock?.setIcon(appIcon);
    }

    // The native About panel (macOS "About Reviewer", the Windows/Linux role) — named and
    // versioned from the app rather than showing Electron's defaults in an unpackaged run.
    app.setAboutPanelOptions({
      applicationName: "Reviewer",
      applicationVersion: app.getVersion(),
    });

    applyPersistedTheme();
    installApplicationMenu();
    syncPullRequestMenuItem(sessionStore.list());
    // GitHub's API is reached only through the reader's `gh` (`gh api`, `main/github/gh/
    // transport.ts`, reached only as `gh.transport`).
    const agentCommand = createAgentCommandHandlers({
      shell: loginShell,
      store: commandStore,
      runner: commandRunner,
      exposedBy,
      confirm: confirmInDialog,
    });
    registerIpcHandlers(
      reviewDeps,
      sessionsRepinned,
      pullRequestDeps(reviewDeps, ssh.run),
      {
        client: createGitHubClient({
          transport: gh.transport,
          userAgent: `Reviewer/${app.getVersion()}`,
        }),
        gh,
        exposedBy,
      },
      // A pull request's history for the agent goes beside the progress records and the
      // worktrees, for their reason: `~/.rvw` is the CLI's, and a file in the worktree would be
      // the reader's work to the flow (`main/pull-request/history.ts` says both).
      join(app.getPath("userData"), "history"),
      agentCommand,
    );
    registerAgentCommandIpcHandlers(agentCommand);
    registerLocalBranchesIpcHandlers(projectFolders, branchScanner, branchDeps, storeArchive());

    // A first-instance launch-by-file (`reviewer x.reviewer` cold start)
    // arrives on argv; queue it behind any `open-file` paths that landed early.
    const firstInstance = reviewOpenFromArgv(process.argv, process.cwd());
    if (firstInstance !== null) {
      openQueue.enqueue(firstInstance);
    }

    createMainWindow();
    // Now the window exists, drain: each queued path imports then re-lists it.
    openQueue.markReady();

    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        createMainWindow();
      }
    });
  });

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") {
      app.quit();
    }
  });
} else {
  app.quit();
}
