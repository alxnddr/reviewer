// Must stay the first statement: it deletes the network globals before any other main module loads.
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
import { storeRelocations } from "./review/relocations";
import { repinReviewSessions } from "./review/source";
import { createSessionStore } from "./sessions";
import { applyPersistedTheme } from "./theme";
import { readAgentCommand, writeAgentCommand } from "./settings";
import { createMainWindow, whenPageLoaded } from "./window";

// Before the lock: unpackaged, Electron would name userData after package.json's lowercase name.
app.setName("Reviewer");

installCrashHandlers(crashLogPath());

keepDrivenRunOffScreen();

if (app.requestSingleInstanceLock()) {
  const gitRunner = createGitRunner();
  const projectFolders = storeProjectFolders();
  const branchScanner = createLocalBranchScanner({
    runner: gitRunner,
    folders: projectFolders.list,
    now: () => new Date(),
    worktreesRoot: () => branchDeps.worktreesRoot(),
  });
  const sessionStore = createSessionStore({ onChange: syncPullRequestMenuItem });
  const progressStore = createProgressStore(join(app.getPath("userData"), "progress"));
  const ssh = createSshRunner(process.env);
  const gh = createReaderGh({ cwd: app.getPath("userData") });
  const exposed = exposingSwitches({
    packaged: app.isPackaged,
    hasSwitch: (name) => app.commandLine.hasSwitch(name),
    argv: process.argv,
    env: process.env,
  });
  const exposedBy = (): typeof exposed => exposed;
  const account = userInfo();
  const loginShell = account.shell ?? "";
  const commandStore = {
    read: readAgentCommand,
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
    runsDir: join(app.getPath("userData"), "runs"),
    branchCheckout: (repo, branch) => locateBranchCheckout(branchDeps, repo, branch),
    command: runnableCommand(commandStore),
    now: () => new Date(),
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
    worktreesDir: join(app.getPath("userData"), "worktrees"),
    recentReads: new Map(),
  };
  const branchDeps = localBranchDeps(
    reviewDeps,
    branchScanner,
    join(app.getPath("userData"), "history"),
  );

  const sessionsRepinned = repinReviewSessions(reviewDeps).catch((error: unknown) => {
    console.error("Restored reviews could not be re-pinned:", error);
  });

  const openQueue = createReviewOpenQueue({
    importSession: async (request) => {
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
    event.preventDefault();
    openQueue.enqueue({ path: filePath, repo: null });
  });

  app.on("second-instance", (_event, argv, workingDirectory) => {
    const request = reviewOpenFromArgv(argv, workingDirectory);
    if (request !== null) {
      openQueue.enqueue(request);
      return;
    }
    const existing = BrowserWindow.getAllWindows()[0];
    if (existing) {
      bringForward(existing);
    } else {
      createMainWindow();
    }
  });

  app.on("will-quit", () => {
    sessionStore.flush();
    gitRunner.terminateAll();
    gh.terminateAll();
    ssh.terminateAll();
    commandRunner.stopChecks();
  });

  void app.whenReady().then(() => {
    keepDrivenRunOffScreen();
    app.on("browser-window-created", (_, window) => {
      optimizer.watchWindowShortcuts(window);
    });

    if (process.platform === "darwin") {
      app.dock?.setIcon(appIcon);
    }

    app.setAboutPanelOptions({
      applicationName: "Reviewer",
      applicationVersion: app.getVersion(),
    });

    applyPersistedTheme();
    installApplicationMenu();
    syncPullRequestMenuItem(sessionStore.list());
    const agentCommand = createAgentCommandHandlers({
      shell: loginShell,
      store: commandStore,
      runner: commandRunner,
      exposedBy,
      confirm: confirmInDialog,
    });
    const archive = storeArchive();
    registerIpcHandlers({
      reviewDeps,
      sessionsRepinned,
      pullRequestDeps: pullRequestDeps(reviewDeps, ssh.run),
      github: {
        client: createGitHubClient({
          transport: gh.transport,
          userAgent: `Reviewer/${app.getVersion()}`,
        }),
        gh,
        exposedBy,
      },
      historyDir: join(app.getPath("userData"), "history"),
      agentCommand,
      archive,
    });
    registerAgentCommandIpcHandlers(agentCommand);
    registerLocalBranchesIpcHandlers(projectFolders, branchScanner, branchDeps, archive);

    const firstInstance = reviewOpenFromArgv(process.argv, process.cwd());
    if (firstInstance !== null) {
      openQueue.enqueue(firstInstance);
    }

    createMainWindow();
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
