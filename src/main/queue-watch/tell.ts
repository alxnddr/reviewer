import {
  tellPlan,
  type Delivery,
  type NotificationText,
  type ToldPullRequest,
} from "../../shared/queue-watch";

export type NotificationEvents = {
  shown: () => void;
  failed: () => void;
  clicked: () => void;
};

export type TellSurface = {
  focused: () => boolean;
  show: (text: NotificationText, on: NotificationEvents) => void;
  removeShown: () => void;
  setBadge: (badge: string) => void;
  bounce: () => void;
  bringForward: () => void;
};

export type Teller = {
  tell: (told: readonly ToldPullRequest[], unseen: number) => void;
  started: (text: NotificationText) => void;
  announce: () => void;
  clear: () => void;
  delivery: () => Delivery;
};

export const ANNOUNCEMENT: NotificationText = {
  title: "Review requests",
  body: "Reviewer will tell you here when a pull request needs your review.",
};

export function createTeller(surface: TellSurface, changed: () => void): Teller {
  let delivery: Delivery = { kind: "untried" };

  const learned = (next: Delivery): void => {
    if (next.kind !== delivery.kind) {
      delivery = next;
      changed();
    }
  };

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
