import { BrowserWindow, Notification } from "electron";
import { IpcEvent } from "../../shared/ipc";
import type { Session } from "../../shared/session";
import { bringForward } from "../drive-background";
import { requestMenuCommand } from "../menu";

/** One banner at a time: macOS replaces a delivered notification with the same id. */
const NOTIFICATION_ID = "review-ready";

/** Tells a reader who is not looking at Reviewer that a review of a pull request opened behind
 * (`open-queue.ts`). A click brings the window forward on that review and starts nothing. Silent,
 * like the background check's banner, and nothing at all while a Reviewer window is focused, where
 * the queue row turning Ready says it. */
export function createArrivalNotice(
  setActive: (session: Session) => void,
): (session: Session) => void {
  // Kept until clicked, closed or replaced, because Electron takes a delivered notification out of
  // Notification Center when its object is collected (`queue-watch/handlers.ts` measured a build
  // that dropped a write-only variable, so `kept` is read on replacement).
  let kept: Notification | null = null;
  return (session) => {
    if (BrowserWindow.getFocusedWindow() !== null) {
      return;
    }
    const pr = session.reviewOrigin?.pr ?? null;
    const notification = new Notification({
      id: NOTIFICATION_ID,
      title: `Review ready: ${session.overview?.title ?? "a pull request"}`,
      body: pr === null ? "" : `${pr.owner}/${pr.repo} #${pr.number}`,
      silent: true,
    });
    const release = (): void => {
      if (kept === notification) {
        kept = null;
      }
    };
    notification.on("click", () => {
      release();
      setActive(session);
      const existing = BrowserWindow.getAllWindows()[0];
      if (existing !== undefined) {
        bringForward(existing);
      }
      requestMenuCommand(IpcEvent.reviewShow);
    });
    notification.on("close", release);
    notification.on("failed", release);
    kept?.close();
    kept = notification;
    notification.show();
  };
}
