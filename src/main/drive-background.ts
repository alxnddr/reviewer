import { app, type BrowserWindow } from "electron";

// A driven run that never reaches the screen. `scripts/app-drive.mjs` launches the unpackaged app
// with `REVIEWER_DRIVE_BACKGROUND=1` on a machine where someone is working, and a window that
// shows up mid-sentence, or takes the keyboard from whatever they were typing into, is the
// driver doing harm. So under the flag:
//
// - The app is an accessory (`setActivationPolicy`): no Dock icon, and macOS never makes it the
//   active app, so it cannot take focus from the person's.
// - main never puts a window on screen. Every place main shows, focuses, restores or maximizes a
//   window goes through `bringForward` or asks `driveBackground` first (`window.ts`'s
//   `ready-to-show`), and both stand down. `showInactive` would not do instead: it takes no
//   focus but still draws the window. Nor would `maximize`, which shows a hidden window.
//   The driver also makes those window methods no-ops from main's side once the app is up, for
//   code it evaluates there itself. main cannot do that for itself: `github/never-submit.test.ts`
//   refuses a patched prototype anywhere in main.
// - The hidden window still lays out, paints and runs its timers. Electron paints a window created
//   hidden (`paintWhenInitiallyHidden`, on by default), and `window.ts` turns background
//   throttling off under the flag, which also keeps the page's visibility `visible`, so rAF,
//   ResizeObserver and a driver's screenshot behave as on screen.
//
// Unpackaged only. A packaged Reviewer reads no driver flag: an environment variable that hides
// every window is a way for any program that can start the app to run it out of the reader's
// sight, which is the one thing `github/exposure.ts` refuses debugging switches for.

/** The variable the driver sets. */
const DRIVE_BACKGROUND_ENV = "REVIEWER_DRIVE_BACKGROUND";

/** Whether this run is a driven one kept off the screen. */
export function driveBackground(): boolean {
  return !app.isPackaged && process.env[DRIVE_BACKGROUND_ENV] === "1";
}

/** Under the flag, take the app out of the Dock and out of activation. Called at startup, before
 * any window exists, so the Dock icon goes as early as it can, and again once the app is ready,
 * where macOS is sure to honour the policy; doing it twice changes nothing. Does nothing without
 * the flag, or off macOS. */
export function keepDrivenRunOffScreen(): void {
  if (!driveBackground() || process.platform !== "darwin") {
    return;
  }
  app.setActivationPolicy("accessory");
  app.dock?.hide();
}

/** Bring `window` back and in front: restored if minimized, shown, focused. The one way main
 * does it, so a driven run kept off the screen has one place to stand down. */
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
