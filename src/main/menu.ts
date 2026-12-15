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

export function syncPullRequestMenuItem(snapshot: SessionSnapshot): void {
  const active = snapshot.sessions.find((session) => session.id === snapshot.activeSessionId);
  for (const id of [OPEN_PULL_REQUEST_ITEM_ID, REFRESH_PULL_REQUEST_ITEM_ID]) {
    const item = Menu.getApplicationMenu()?.getMenuItemById(id);
    if (item !== undefined && item !== null) {
      item.enabled = active?.reviewOrigin?.pr != null;
    }
  }
}

export function installApplicationMenu(): void {
  const template: MenuItemConstructorOptions[] = [
    ...(process.platform === "darwin" ? [appMenu()] : []),
    {
      label: "File",
      submenu: [
        {
          label: "New Tab",
          accelerator: "CmdOrCtrl+T",
          click: () => requestMenuCommand(IpcEvent.menuNewTab),
        },
        { type: "separator" },
        {
          label: "Open Repository…",
          accelerator: "CmdOrCtrl+O",
          click: () => requestMenuCommand(IpcEvent.menuOpenRepo),
        },
        {
          label: "Open Review…",
          accelerator: "CmdOrCtrl+Shift+O",
          click: () => requestMenuCommand(IpcEvent.menuOpenReview),
        },
        {
          label: "Recent Reviews",
          accelerator: "CmdOrCtrl+Shift+R",
          click: () => requestMenuCommand(IpcEvent.menuOpenRecentReviews),
        },
        {
          label: "Review Pull Request…",
          accelerator: "CmdOrCtrl+Shift+P",
          click: () => requestMenuCommand(IpcEvent.menuReviewPullRequest),
        },
        { type: "separator" },
        {
          label: "Open Repository in Editor",
          click: () => requestTabCommand(IpcEvent.menuOpenRepoInEditor),
        },
        {
          id: OPEN_PULL_REQUEST_ITEM_ID,
          label: "Open Pull Request on GitHub",
          enabled: false,
          click: () => requestTabCommand(IpcEvent.menuOpenPullRequestOnGitHub),
        },
        {
          label: "Copy Comment as Prompt",
          accelerator: "Shift+CmdOrCtrl+C",
          click: () => requestTabCommand(IpcEvent.menuCopyCommentPrompt),
        },
        {
          label: "Copy All Comments as Prompt",
          accelerator: "Alt+Shift+CmdOrCtrl+C",
          click: () => requestTabCommand(IpcEvent.menuCopyAllCommentsPrompt),
        },
        ...(process.platform === "darwin"
          ? [
              { type: "separator" } as const,
              {
                label: "Install 'rvw' Command in PATH…",
                click: () => void installCliCommand(),
              },
              {
                label: "Uninstall 'rvw' Command",
                click: () => void uninstallCliCommand(),
              },
            ]
          : [{ type: "separator" } as const, SETTINGS_ITEM]),
        { type: "separator" },
        {
          label: "Close Tab",
          accelerator: "CmdOrCtrl+W",
          click: () => requestTabCommand(IpcEvent.menuCloseTab),
        },
        {
          label: "Close Window",
          accelerator: "Shift+CmdOrCtrl+W",
          click: () => BrowserWindow.getFocusedWindow()?.close(),
        },
      ],
    },
    { role: "editMenu" },
    {
      label: "View",
      submenu: [
        {
          label: "Toggle Sidebar",
          accelerator: "CmdOrCtrl+B",
          click: () => requestTabCommand(IpcEvent.menuToggleSidebar),
        },
        {
          id: REFRESH_PULL_REQUEST_ITEM_ID,
          label: "Refresh from GitHub",
          accelerator: "CmdOrCtrl+R",
          enabled: false,
          click: () => requestTabCommand(IpcEvent.menuRefreshPullRequest),
        },
        { type: "separator" },
        { role: "reload", accelerator: "Alt+CmdOrCtrl+R" },
        { role: "toggleDevTools" },
        { type: "separator" },
        { role: "resetZoom" },
        { role: "zoomIn" },
        { role: "zoomOut" },
        { type: "separator" },
        { role: "togglefullscreen" },
      ],
    },
    {
      label: "Go",
      submenu: [
        {
          label: "Back",
          accelerator: "CmdOrCtrl+[",
          click: () => requestTabCommand(IpcEvent.menuGoBack),
        },
        {
          label: "Forward",
          accelerator: "CmdOrCtrl+]",
          click: () => requestTabCommand(IpcEvent.menuGoForward),
        },
      ],
    },
    {
      label: "Window",
      submenu: [
        { role: "minimize" },
        { role: "zoom" },
        { type: "separator" },
        {
          label: "Show Next Tab",
          accelerator: "Control+Tab",
          click: () => requestTabCommand(IpcEvent.menuNextTab),
        },
        {
          label: "Show Previous Tab",
          accelerator: "Control+Shift+Tab",
          click: () => requestTabCommand(IpcEvent.menuPreviousTab),
        },
        ...tabOrdinalItems(),
        ...(process.platform === "darwin"
          ? [{ type: "separator" } as const, { role: "front" } as const]
          : []),
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}
