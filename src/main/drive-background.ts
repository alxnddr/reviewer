import { app, type BrowserWindow } from "electron";

const DRIVE_BACKGROUND_ENV = "REVIEWER_DRIVE_BACKGROUND";

export function driveBackground(): boolean {
  // Unpackaged only: a packaged flag that hides windows would let any program run Reviewer unseen.
  return !app.isPackaged && process.env[DRIVE_BACKGROUND_ENV] === "1";
}

export function keepDrivenRunOffScreen(): void {
  if (!driveBackground() || process.platform !== "darwin") {
    return;
  }
  app.setActivationPolicy("accessory");
  app.dock?.hide();
}

export function bringForward(window: BrowserWindow): void {
  if (driveBackground()) {
    return;
  }
  if (window.isMinimized()) {
    window.restore();
  }
  window.show();
  window.focus();
}
