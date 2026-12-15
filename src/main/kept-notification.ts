import type { Notification } from "electron";

export type NotificationKeeper = {
  keep: (notification: Notification) => void;
  close: () => void;
};

export function notificationKeeper(): NotificationKeeper {
  // Keep the object: Electron removes a collected notification from Notification Center.
  let kept: Notification | null = null;
  return {
    keep: (notification) => {
      const release = (): void => {
        if (kept === notification) {
          kept = null;
        }
      };
      notification.on("click", release);
      notification.on("close", release);
      notification.on("failed", release);
      kept = notification;
    },
    close: () => {
      // This read of kept is load-bearing: Rollup drops a variable that is only written.
      kept?.close();
      kept = null;
    },
  };
}
