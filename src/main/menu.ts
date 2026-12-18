import { app, BrowserWindow, Menu, type MenuItemConstructorOptions } from "electron";
import { IpcEvent, TAB_ORDINAL_EVENTS, type IpcEventName } from "../shared/ipc";
import type { SessionSnapshot } from "../shared/session";
import { installCliCommand, uninstallCliCommand } from "./cli-install";
import { createMainWindow } from "./window";

export function requestMenuCommand(event: IpcEventName): void {
  const target = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
  if (target !== undefined) {
    target.webContents.send(event);
    return;
  }
  const created = createMainWindow();
  created.webContents.once("did-finish-load", () => {
    created.webContents.send(event);
  });
}

function requestTabCommand(event: IpcEventName): void {
  BrowserWindow.getFocusedWindow()?.webContents.send(event);
}

function tabOrdinalItems(): MenuItemConstructorOptions[] {
  return TAB_ORDINAL_EVENTS.map(([ordinal, event]) => ({
    label: `Tab ${ordinal}`,
    accelerator: `CmdOrCtrl+${ordinal}`,
    visible: process.platform !== "darwin",
    acceleratorWorksWhenHidden: true,
    click: () => requestTabCommand(event),
  }));
}

const SETTINGS_ITEM: MenuItemConstructorOptions = {
  label: "Settings…",
  accelerator: "CmdOrCtrl+,",
  click: () => requestMenuCommand(IpcEvent.menuOpenSettings),
};

// Spelled out: role "appMenu" has no Settings… slot.
function appMenu(): MenuItemConstructorOptions {
  return {
    label: app.name,
    submenu: [
      { role: "about" },
      { type: "separator" },
      SETTINGS_ITEM,
      { type: "separator" },
      { role: "services" },
      { type: "separator" },
      { role: "hide" },
      { role: "hideOthers" },
      { role: "unhide" },
      { type: "separator" },
      { role: "quit" },
    ],
  };
}

const OPEN_PULL_REQUEST_ITEM_ID = "open-pull-request-on-github";
const REFRESH_PULL_REQUEST_ITEM_ID = "refresh-pull-request";
const SUBMIT_REVIEW_ITEM_ID = "submit-review";

export function syncPullRequestMenuItem(snapshot: SessionSnapshot): void {
  const active = snapshot.sessions.find((session) => session.id === snapshot.activeSessionId);
  for (const id of [
    OPEN_PULL_REQUEST_ITEM_ID,
    REFRESH_PULL_REQUEST_ITEM_ID,
    SUBMIT_REVIEW_ITEM_ID,
  ]) {
    const item = Menu.getApplicationMenu()?.getMenuItemById(id);
    if (item !== undefined && item !== null) {
      item.enabled = active?.reviewOrigin?.pr != null;
    }
  }
}

type Accelerated = { label: string; accelerator?: string };

function windowItem(item: Accelerated, event: IpcEventName): MenuItemConstructorOptions {
  return { ...item, click: () => requestMenuCommand(event) };
}

function tabItem(item: Accelerated, event: IpcEventName): MenuItemConstructorOptions {
  return { ...item, click: () => requestTabCommand(event) };
}

function cliItems(): MenuItemConstructorOptions[] {
  if (process.platform !== "darwin") {
    return [{ type: "separator" }, SETTINGS_ITEM];
  }
  return [
    { type: "separator" },
    { label: "Install 'rvw' Command in PATH…", click: () => void installCliCommand() },
    { label: "Uninstall 'rvw' Command", click: () => void uninstallCliCommand() },
  ];
}

function fileMenu(): MenuItemConstructorOptions {
  return {
    label: "File",
    submenu: [
      windowItem({ label: "New Tab", accelerator: "CmdOrCtrl+T" }, IpcEvent.menuNewTab),
      { type: "separator" },
      windowItem({ label: "Open Repository…", accelerator: "CmdOrCtrl+O" }, IpcEvent.menuOpenRepo),
      windowItem(
        { label: "Open Review…", accelerator: "CmdOrCtrl+Shift+O" },
        IpcEvent.menuOpenReview,
      ),
      windowItem(
        { label: "Recent Reviews", accelerator: "CmdOrCtrl+Shift+R" },
        IpcEvent.menuOpenRecentReviews,
      ),
      windowItem(
        { label: "Review Pull Request…", accelerator: "CmdOrCtrl+Shift+P" },
        IpcEvent.menuReviewPullRequest,
      ),
      { type: "separator" },
      tabItem({ label: "Open Repository in Editor" }, IpcEvent.menuOpenRepoInEditor),
      {
        ...tabItem({ label: "Open Pull Request on GitHub" }, IpcEvent.menuOpenPullRequestOnGitHub),
        id: OPEN_PULL_REQUEST_ITEM_ID,
        enabled: false,
      },
      {
        ...tabItem(
          { label: "Submit Review…", accelerator: "Shift+CmdOrCtrl+S" },
          IpcEvent.menuSubmitReview,
        ),
        id: SUBMIT_REVIEW_ITEM_ID,
        enabled: false,
      },
      tabItem(
        { label: "Copy Comment as Prompt", accelerator: "Shift+CmdOrCtrl+C" },
        IpcEvent.menuCopyCommentPrompt,
      ),
      tabItem(
        { label: "Copy All Comments as Prompt", accelerator: "Alt+Shift+CmdOrCtrl+C" },
        IpcEvent.menuCopyAllCommentsPrompt,
      ),
      ...cliItems(),
      { type: "separator" },
      tabItem({ label: "Close Tab", accelerator: "CmdOrCtrl+W" }, IpcEvent.menuCloseTab),
      {
        label: "Close Window",
        accelerator: "Shift+CmdOrCtrl+W",
        click: () => BrowserWindow.getFocusedWindow()?.close(),
      },
    ],
  };
}

function viewMenu(): MenuItemConstructorOptions {
  return {
    label: "View",
    submenu: [
      tabItem({ label: "Toggle Sidebar", accelerator: "CmdOrCtrl+B" }, IpcEvent.menuToggleSidebar),
      tabItem(
        { label: "Toggle Comments", accelerator: "Alt+CmdOrCtrl+B" },
        IpcEvent.menuToggleComments,
      ),
      {
        ...tabItem(
          { label: "Refresh from GitHub", accelerator: "CmdOrCtrl+R" },
          IpcEvent.menuRefreshPullRequest,
        ),
        id: REFRESH_PULL_REQUEST_ITEM_ID,
        enabled: false,
      },
      { type: "separator" },
      // Spelled out: the stock View menu binds Force Reload to Shift+Cmd+R, which is Recent Reviews.
      { role: "reload", accelerator: "Alt+CmdOrCtrl+R" },
      { role: "toggleDevTools" },
      { type: "separator" },
      { role: "resetZoom" },
      { role: "zoomIn" },
      { role: "zoomOut" },
      { type: "separator" },
      { role: "togglefullscreen" },
    ],
  };
}

function goMenu(): MenuItemConstructorOptions {
  return {
    label: "Go",
    submenu: [
      tabItem({ label: "Back", accelerator: "CmdOrCtrl+[" }, IpcEvent.menuGoBack),
      tabItem({ label: "Forward", accelerator: "CmdOrCtrl+]" }, IpcEvent.menuGoForward),
    ],
  };
}

function windowMenu(): MenuItemConstructorOptions {
  return {
    label: "Window",
    submenu: [
      { role: "minimize" },
      { role: "zoom" },
      { type: "separator" },
      tabItem({ label: "Show Next Tab", accelerator: "Control+Tab" }, IpcEvent.menuNextTab),
      tabItem(
        { label: "Show Previous Tab", accelerator: "Control+Shift+Tab" },
        IpcEvent.menuPreviousTab,
      ),
      ...tabOrdinalItems(),
      ...(process.platform === "darwin"
        ? [{ type: "separator" } as const, { role: "front" } as const]
        : []),
    ],
  };
}

export function installApplicationMenu(): void {
  const template: MenuItemConstructorOptions[] = [
    ...(process.platform === "darwin" ? [appMenu()] : []),
    fileMenu(),
    { role: "editMenu" },
    viewMenu(),
    goMenu(),
    windowMenu(),
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}
