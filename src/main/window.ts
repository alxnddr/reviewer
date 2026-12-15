import { BrowserWindow, nativeTheme, type WebContents } from "electron";
import { join } from "node:path";
import { is } from "@electron-toolkit/utils";
import appIcon from "../../build/icon.png?asset";
import { IpcEvent, type IpcEventName } from "../shared/ipc";
import { driveBackground } from "./drive-background";
import { openExternalUrl } from "./external-links";
import { getWindowBackground } from "./theme";
import { MIN_WINDOW_SIZE, restoreWindowPlacement, trackWindowState } from "./window-state";

const loadedContents = new WeakSet<WebContents>();

export function sendToAllWindows(event: IpcEventName): void {
  for (const window of BrowserWindow.getAllWindows()) {
    window.webContents.send(event);
  }
}

export function whenPageLoaded(window: BrowserWindow): Promise<void> {
  if (loadedContents.has(window.webContents)) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const settle = (): void => {
      window.webContents.off("did-finish-load", onLoaded);
      window.webContents.off("did-fail-load", onFailed);
      window.off("closed", settle);
      resolve();
    };
    const onLoaded = (): void => {
      settle();
    };
    // did-fail-load also fires for sub-resources; only the main frame's failure counts.
    const onFailed = (
      ...[, , , , isMainFrame]: [unknown, number, string, string, boolean]
    ): void => {
      if (isMainFrame) {
        settle();
      }
    };
    window.webContents.on("did-finish-load", onLoaded);
    window.webContents.on("did-fail-load", onFailed);
    window.on("closed", settle);
  });
}

export function createMainWindow(): BrowserWindow {
  const placement = restoreWindowPlacement();
  const window = new BrowserWindow({
    width: placement.width,
    height: placement.height,
    ...(placement.x === undefined || placement.y === undefined
      ? {}
      : { x: placement.x, y: placement.y }),
    minWidth: MIN_WINDOW_SIZE.width,
    minHeight: MIN_WINDOW_SIZE.height,
    show: false,
    icon: appIcon,
    backgroundColor: getWindowBackground(),
    titleBarStyle: "hiddenInset",
    trafficLightPosition: { x: 20, y: 13 },
    webPreferences: {
      preload: join(__dirname, "../preload/index.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: false,
    },
  });

  if (driveBackground()) {
    window.webContents.setBackgroundThrottling(false);
  }

  window.on("ready-to-show", () => {
    if (driveBackground()) {
      return;
    }
    if (placement.maximized) {
      window.maximize();
    }
    window.show();
  });

  trackWindowState(window);

  window.on("swipe", (_event, direction) => {
    if (direction === "left") {
      window.webContents.send(IpcEvent.menuGoBack);
    } else if (direction === "right") {
      window.webContents.send(IpcEvent.menuGoForward);
    }
  });

  window.webContents.on("did-finish-load", () => {
    loadedContents.add(window.webContents);
  });

  const applyThemeBackground = (): void => {
    window.setBackgroundColor(getWindowBackground());
  };
  nativeTheme.on("updated", applyThemeBackground);
  window.on("closed", () => {
    nativeTheme.off("updated", applyThemeBackground);
  });

  window.webContents.setWindowOpenHandler(({ url }) => {
    openExternalUrl(url);
    return { action: "deny" };
  });

  window.webContents.on("will-navigate", (event, url) => {
    if (url === window.webContents.getURL()) {
      return;
    }
    event.preventDefault();
    openExternalUrl(url);
  });

  if (is.dev && process.env["ELECTRON_RENDERER_URL"]) {
    void window.loadURL(process.env["ELECTRON_RENDERER_URL"]);
  } else {
    void window.loadFile(join(__dirname, "../renderer/index.html"));
  }

  return window;
}
