import { app, BrowserWindow, Notification, powerMonitor } from "electron";
import type { ExposingSwitch } from "../../shared/github-posting";
import { IpcChannel, IpcEvent, type IpcEventName } from "../../shared/ipc";
import type { RecentReview } from "../../shared/review-ipc";
import type { QueueReads } from "../github/queue";
import { bringForward } from "../drive-background";
import { registerIpcHandler } from "../ipc-registry";
import { requestMenuCommand } from "../menu";
import {
  AutoReviewConsent,
  EMPTY_AUTO_REVIEW,
  readAutoReviewRecord,
  type AutoReviewRecord,
} from "../../shared/auto-review";
import { appStore } from "../store";
import {
  createAutoReviewer,
  pressAutomatically,
  type AutoPressDeps,
  type AutoReviewDeps,
} from "./auto-review";
import type { AutoReviewConsentHandlers } from "./consent";
import { createTeller, type TellSurface } from "./tell";
import { createQueueWatch, type QueueWatch } from "./watch";

// The background check bound to Electron: the notification and the Dock (`tell.ts`'s surface),
// `setTimeout` for its one pending wake, `powerMonitor` for sleep and the screen lock, and its two
// rows of the IPC table. Everything that decides anything is in `watch.ts` and `tell.ts`, which run
// without Electron; this file is only the binding, so it has no test of its own, and the driver is
// what sees it run.
//
// **Electron is reached through its module object at call time** (`new Notification`, `app.dock`),
// never a method bound to a local at load, so a driven run can replace `Notification.prototype.show`
// and the Dock's two calls with recorders, as it replaces `shell.openExternal`.

/** The one notification's id: macOS replaces a delivered notification with the same id, so the
 * reader never finds a column of them in Notification Center. */
const NOTIFICATION_ID = "review-requests";

function sendToWindows(event: IpcEventName): void {
  for (const window of BrowserWindow.getAllWindows()) {
    window.webContents.send(event);
  }
}

/** `tell.ts`'s surface over Electron. */
function electronTellSurface(): TellSurface {
  /** The notification shown last, kept until it is clicked, closed or replaced, because Electron
   * takes a delivered notification out of Notification Center when its object is collected. */
  let kept: Notification | null = null;
  const release = (notification: Notification): void => {
    if (kept === notification) {
      kept = null;
    }
  };
  return {
    focused: () => BrowserWindow.getFocusedWindow() !== null,
    show: (text, on) => {
      const notification = new Notification({
        id: NOTIFICATION_ID,
        title: text.title,
        body: text.body,
        silent: true,
      });
      notification.on("show", () => on.shown());
      notification.on("failed", () => {
        release(notification);
        on.failed();
      });
      notification.on("click", () => {
        release(notification);
        on.clicked();
      });
      notification.on("close", () => release(notification));
      kept = notification;
      notification.show();
    },
    // Through the kept object as well as by id, and the object read is what keeps it: Rollup
    // drops a variable that is only ever written, and `kept` was written here and in `release`
    // and read nowhere else, so the first build shipped with no `kept` at all (measured in
    // `out/main/index.js`: an empty `release`, no assignment), the notification was collected,
    // and its click went nowhere (`scripts/app-drive-watch.mjs`'s banner scenario forces a
    // garbage collection and then clicks).
    removeShown: () => {
      kept?.close();
      kept = null;
      if (process.platform === "darwin") {
        Notification.remove(NOTIFICATION_ID);
      }
    },
    setBadge: (badge) => {
      app.dock?.setBadge(badge);
    },
    bounce: () => {
      app.dock?.bounce("informational");
    },
    // The window first, so a minimized or hidden one comes back rather than a second one being
    // made; then the event, through the menu's path, which makes a window when none is open and
    // waits for its page.
    bringForward: () => {
      const existing = BrowserWindow.getAllWindows()[0];
      if (existing !== undefined) {
        bringForward(existing);
      }
      requestMenuCommand(IpcEvent.queueWatchShow);
    },
  };
}

export type QueueWatchBinding = {
  queue: QueueReads;
  /** The reviews made here, or null when the directory could not be listed. */
  recents: () => Promise<readonly RecentReview[] | null>;
  exposedBy: () => readonly ExposingSwitch[];
  /** What Review automatically reads and runs through, besides its record. */
  autoReview: Pick<AutoReviewDeps, "settings" | "ready" | "runs" | "line"> & {
    press: AutoPressDeps;
    consent: AutoReviewConsentHandlers;
  };
};

/** The one key Review automatically owns in the shared app store: the day's count, the last start
 * and the last skip, so a relaunch keeps the count. */
const AUTO_REVIEW_KEY = "autoReviewRecord";

function readAutoReview(): AutoReviewRecord {
  try {
    return readAutoReviewRecord(appStore().get(AUTO_REVIEW_KEY));
  } catch (error) {
    console.error("Review automatically's record is unreadable, starting from none:", error);
    return EMPTY_AUTO_REVIEW;
  }
}

function writeAutoReview(record: AutoReviewRecord): void {
  try {
    appStore().set(AUTO_REVIEW_KEY, record);
  } catch (error) {
    console.error("Review automatically's record could not be persisted:", error);
  }
}

/** Main's own key for what the reader confirmed in its dialog (`consent.ts`): never a `Settings`
 * key, which the window writes. */
const AUTO_REVIEW_CONSENT_KEY = "autoReviewConsent";

export function readAutoReviewConsent(): AutoReviewConsent | null {
  try {
    const read = AutoReviewConsent.safeParse(appStore().get(AUTO_REVIEW_CONSENT_KEY));
    return read.success ? read.data : null;
  } catch (error) {
    console.error("Review automatically's consent is unreadable, as none:", error);
    return null;
  }
}

/** Throws when it cannot write, so a consent the reader gave is never reported kept when it is
 * not; forgetting one that cannot be written leaves nothing to run on. */
export function writeAutoReviewConsent(consent: AutoReviewConsent | null): void {
  if (consent === null) {
    appStore().delete(AUTO_REVIEW_CONSENT_KEY);
  } else {
    appStore().set(AUTO_REVIEW_CONSENT_KEY, consent);
  }
}

/** Makes the check, binds it to Electron and its rows, and answers it for `settings:set` to
 * configure. After `ready`, which `powerMonitor` and `Notification` need. */
export function registerQueueWatch(binding: QueueWatchBinding): QueueWatch {
  const changed = (): void => sendToWindows(IpcEvent.queueWatchChanged);
  const teller = createTeller(electronTellSurface(), changed);
  const exposed = (): boolean => binding.exposedBy().length > 0;
  const reviewer = createAutoReviewer({
    settings: binding.autoReview.settings,
    ready: () => !exposed() && binding.autoReview.ready(),
    runs: binding.autoReview.runs,
    consent: binding.autoReview.consent.current,
    line: binding.autoReview.line,
    record: { read: readAutoReview, write: writeAutoReview },
    press: (candidate, stillWanted) =>
      pressAutomatically(binding.autoReview.press, candidate, stillWanted),
    teller,
    changed,
    now: () => new Date(),
  });
  const watch = createQueueWatch({
    queue: binding.queue,
    recents: binding.recents,
    teller,
    changed,
    exposed,
    consider: reviewer.consider,
    now: Date.now,
    schedule: (run, ms) => {
      const timer = setTimeout(run, ms);
      return () => clearTimeout(timer);
    },
  });
  powerMonitor.on("suspend", () => watch.asleep("suspend"));
  powerMonitor.on("resume", () => watch.awake("suspend"));
  powerMonitor.on("lock-screen", () => watch.asleep("lock"));
  powerMonitor.on("unlock-screen", () => watch.awake("lock"));
  registerIpcHandler(IpcChannel.queueWatchStatus, () => watch.status());
  registerIpcHandler(IpcChannel.queueWatchSeen, () => watch.seen());
  registerIpcHandler(IpcChannel.autoReviewStatus, () => reviewer.status());
  registerIpcHandler(IpcChannel.autoReviewConfirm, ({ limits }) =>
    binding.autoReview.consent.confirm(limits),
  );
  return watch;
}
