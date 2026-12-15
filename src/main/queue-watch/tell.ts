import {
  tellPlan,
  type Delivery,
  type NotificationText,
  type ToldPullRequest,
} from "../../shared/queue-watch";

// How main's background check tells the reader (`watch.ts` decides what; this carries it out).
// Electron-free: everything it touches of macOS comes in as a `TellSurface`, which
// `queue-watch/handlers.ts` binds to Electron's `Notification` and `app.dock`, so every rule here is
// a test under plain node with a fake surface (`tell.test.ts`), and no test shows a notification.
//
// **The delivery is learned at run time, from macOS's own answer.** A notification from a build
// not signed by its developer fails within milliseconds of `show()` (measured on an ad-hoc signed
// Electron 43: Electron's `failed` 16 to 22 ms after `show()`, faster than a person answers a
// prompt), and there is no API to ask beforehand whether it will. So the first notification is
// tried (`untried`); `show` makes the delivery `banner`, `failed` makes it `dock` for the rest of
// the launch, and the plan that failed is carried out the Dock's way at once, so the reader loses
// nothing to the try. With `dock`, no banner is tried again until the next launch: a failure that
// fast will fail again. `failed` carries the same text for an unsigned build and a reader who
// refused permission, so Settings' sentence about which it is comes from the build
// (`shared/developer-signed.ts`), not from here.
//
// **The banner.** Silent (a sound for a review request is louder than the news), one fixed id
// (`NOTIFICATION_ID` in `handlers.ts`), so macOS replaces the last one instead of stacking a column
// of them, and the text only `notificationText` writes: names and titles, no author, no avatar,
// no image. The surface keeps the object until it is clicked, closed or replaced, because
// Electron takes a delivered notification out of Notification Center when its object is
// collected. A click brings the start screen forward (`bringForward`) and does nothing else: it
// never starts a review or runs the reader's command, which are Review's to do.
//
// **The Dock.** One `informational` bounce, which needs no permission and which macOS stops when
// the app comes to the front; and the badge, the count of pull requests told and not yet seen on
// the start screen, set after every check and cleared when the reader sees the start screen,
// whatever the delivery. Whether `app.dock.setBadge` draws on a build macOS will not notify from
// is not measured, so the badge is never the only signal: the bounce and the rows' marks in the
// window carry the same news.
//
// **Nothing loud while a Reviewer window is focused** (`tellPlan`): no banner and no bounce, only
// the badge. On the start screen the rows arrive marked; on a review the count waits quietly.
// That is Mail's manner, and Apple's guidance not to interrupt the app the person is using.
//
// **Not `osascript`.** `display notification` shows a banner from an unsigned app today, but macOS
// attributes it to Script Editor, a click on it opens Script Editor and not Reviewer, it would be
// an eighth spawn shape (`never-submit.test.ts`), and the text would have to be quoted into
// AppleScript. The Dock carries the news until the app is signed.

/** What macOS answers about one notification. */
export type NotificationEvents = {
  /** macOS showed it. */
  shown: () => void;
  /** macOS refused it. */
  failed: () => void;
  /** The reader clicked it. */
  clicked: () => void;
};

/** What the teller reaches of macOS, injected so it runs without Electron. */
export type TellSurface = {
  /** Whether a Reviewer window has the focus. */
  focused: () => boolean;
  /** Shows a silent notification, replacing the last one, and keeps it until it is clicked,
   * closed or replaced. */
  show: (text: NotificationText, on: NotificationEvents) => void;
  /** Takes the delivered notification out of Notification Center. */
  removeShown: () => void;
  /** The number on the Dock icon, "" for none. */
  setBadge: (badge: string) => void;
  /** One informational bounce of the Dock icon. */
  bounce: () => void;
  /** Shows and focuses a window, making one if none is open, and brings its start screen forward. */
  bringForward: () => void;
};

export type Teller = {
  /** One successful check: the pull requests it told about, and how many are unseen now. */
  tell: (told: readonly ToldPullRequest[], unseen: number) => void;
  /** Main started a review by itself: a banner that says so, replacing the one about the request,
   * unless a Reviewer window is focused, where the row reads Agent working. */
  started: (text: NotificationText) => void;
  /** The reader turned the check on: one notification that says what will appear, so that on a
   * signed build macOS asks its permission while the reader is looking, and on this build the
   * delivery is learned before anything needs telling. */
  announce: () => void;
  /** Nothing is unseen: no count, no notification left in Notification Center. */
  clear: () => void;
  delivery: () => Delivery;
};

/** The words of the notification `announce` shows. */
export const ANNOUNCEMENT: NotificationText = {
  title: "Review requests",
  body: "Reviewer will tell you here when a pull request needs your review.",
};

/** `changed` is called when the delivery changes, so the window can redraw what Settings says. */
export function createTeller(surface: TellSurface, changed: () => void): Teller {
  let delivery: Delivery = { kind: "untried" };

  const learned = (next: Delivery): void => {
    if (next.kind !== delivery.kind) {
      delivery = next;
      changed();
    }
  };

  /** Says `text` the loudest way this launch allows. A told check's text that macOS refuses is
   * said the Dock's way instead; the announcement has nothing to bounce for. */
  const loud = (text: NotificationText, bounceInstead: boolean): void => {
    switch (delivery.kind) {
      case "dock":
        if (bounceInstead) {
          surface.bounce();
        }
        return;
      case "untried":
      case "banner":
        surface.show(text, {
          shown: () => learned({ kind: "banner" }),
          failed: () => {
            learned({ kind: "dock" });
            if (bounceInstead) {
              surface.bounce();
            }
          },
          clicked: () => surface.bringForward(),
        });
        break;
    }
  };

  return {
    tell: (told, unseen) => {
      const plan = tellPlan(told, unseen, surface.focused());
      surface.setBadge(plan.badge);
      if (plan.notify !== null) {
        loud(plan.notify, true);
      }
    },
    started: (text) => {
      if (!surface.focused()) {
        loud(text, false);
      }
    },
    announce: () => {
      loud(ANNOUNCEMENT, false);
    },
    clear: () => {
      surface.setBadge("");
      surface.removeShown();
    },
    delivery: () => delivery,
  };
}
