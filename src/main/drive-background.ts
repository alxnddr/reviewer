import { app, BrowserWindow } from "electron";

// A driven run that never reaches the screen. `scripts/app-drive.mjs` launches the unpackaged app
// with `REVIEWER_DRIVE_BACKGROUND=1` on a machine where someone is working, and a window that
// shows up mid-sentence, or takes the keyboard from whatever they were typing into, is the
// driver doing harm. So under the flag:
//
// - The app is an accessory (`setActivationPolicy`): no Dock icon, and macOS never makes it the
//   active app, so it cannot take focus from the person's.
// - No window is ever put on screen. `show`, `showInactive`, `focus`, `maximize`, `restore` and
//   `moveTop` are no-ops on every BrowserWindow, and `app.focus` / `app.show` too, so no call site
//   main has now or gains later, and no `show()` a driver evaluates in main, can draw one.
//   `showInactive` is in the list because it does not take focus but still draws the window, and
//   `maximize` because Electron shows a hidden window it maximizes. Patched on the prototype
//   rather than guarded at each site: a site-by-site guard is one forgotten site away from a
//   window on the person's screen.
// - The hidden window still lays out, paints and runs its timers: Electron paints a window created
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

/** The window methods that put a window on screen or in front, each made a no-op. */
const SHOWING_METHODS = [
  "show",
  "showInactive",
  "focus",
  "maximize",
  "restore",
  "moveTop",
] as const;

/** Under the flag, make the app an accessory and every way to show a window a no-op. Called at
 * startup, before any window exists, so the Dock icon goes as early as it can, and again once the
 * app is ready, where macOS is sure to honour the policy; doing it twice changes nothing. Does
 * nothing without the flag. */
export function keepDrivenRunOffScreen(): void {
  if (!driveBackground()) {
    return;
  }
  if (process.platform === "darwin") {
    app.setActivationPolicy("accessory");
    app.dock?.hide();
  }
  const noop = (): void => {};
  for (const method of SHOWING_METHODS) {
    BrowserWindow.prototype[method] = noop;
  }
  app.focus = noop;
  app.show = noop;
}
