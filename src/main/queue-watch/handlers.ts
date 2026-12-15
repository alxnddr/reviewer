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

const NOTIFICATION_ID = "review-requests";

function sendToWindows(event: IpcEventName): void {
  for (const window of BrowserWindow.getAllWindows()) {
    window.webContents.send(event);
  }
}

function electronTellSurface(): TellSurface {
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
  recents: () => Promise<readonly RecentReview[] | null>;
  exposedBy: () => readonly ExposingSwitch[];
  autoReview: Pick<AutoReviewDeps, "settings" | "ready" | "runs" | "line"> & {
    press: AutoPressDeps;
    consent: AutoReviewConsentHandlers;
  };
};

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

export function writeAutoReviewConsent(consent: AutoReviewConsent | null): void {
  if (consent === null) {
    appStore().delete(AUTO_REVIEW_CONSENT_KEY);
  } else {
    appStore().set(AUTO_REVIEW_CONSENT_KEY, consent);
  }
}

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
