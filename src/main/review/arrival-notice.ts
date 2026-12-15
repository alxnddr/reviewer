import { BrowserWindow, Notification } from "electron";
import { IpcEvent } from "../../shared/ipc";
import type { Session } from "../../shared/session";
import { bringForward } from "../drive-background";
import { notificationKeeper } from "../kept-notification";
import { requestMenuCommand } from "../menu";

const NOTIFICATION_ID = "review-ready";

export function createArrivalNotice(
  setActive: (session: Session) => void,
): (session: Session) => void {
  const keeper = notificationKeeper();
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
    keeper.close();
    keeper.keep(notification);
    notification.on("click", () => {
      setActive(session);
      const existing = BrowserWindow.getAllWindows()[0];
      if (existing !== undefined) {
        bringForward(existing);
      }
      requestMenuCommand(IpcEvent.reviewShow);
    });
    notification.show();
  };
}
