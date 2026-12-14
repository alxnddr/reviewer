// When a single-key shortcut is allowed to fire, in one place.
//
// The app hangs its letter keys — j/k, n/p, r, o — off `window`, because the surfaces they
// act on are spread across two screens and none of them is reliably the focused element. A
// window listener is the right shape for that, and it has one failure mode: it fires no
// matter what is on top. Every one of these handlers grew the same two guards independently
// (never with a modifier, never inside a text field), and none of them grew the third — so
// with the shortcut sheet open, `o` toggled the page behind it (then the overview, now the
// Summary) and `r` marked a file read that the reader could not even see.
//
// Untested, like `visibleRegions` next door and for the same reason: every line of it is a
// DOM read, the suite runs in node with no DOM environment, and a stubbed `querySelector`
// would only be testing the stub.

/** Typing, in any of the three shapes the DOM offers. */
export function isEditable(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)
  );
}

/** Whether a modal sheet currently owns the screen. Read from the DOM rather than a store for
 * the same reason the focus regions are: the dialogs are mounted by three different owners
 * (the shortcut sheet, the recents picker, the kit's own), and a flag they all had to
 * remember to set is a flag one of them would forget. */
export function modalOpen(root: ParentNode = document): boolean {
  return root.querySelector('[role="dialog"][data-open], [role="alertdialog"][data-open]') !== null;
}

/** The element a key was pressed on. A listener above a shadow root sees `event.target`
 * retargeted to the shadow host, and the rail's file tree draws its rows as buttons inside an
 * open one (`@pierre/trees`), so a guard that asked about `event.target` asked about the tree's
 * host, never the row: ⏎ on a file row was taken for ⏎ on nothing, and the window's handler
 * cancelled the row's own press. The composed path's first entry is the element itself, through
 * every open shadow root. */
export function keyTarget(event: Pick<Event, "composedPath" | "target">): EventTarget | null {
  return event.composedPath()[0] ?? event.target;
}

/** A key that is part of a chord, or typed into a field — never a single-key shortcut, whoever
 * is listening. Shift is deliberately *not* rejected — a shortcut whose key is only reachable
 * with shift (`?`, `+`) would never fire — so a handler that must not collide with a shifted
 * character checks `event.shiftKey` itself. The field is the real target (`keyTarget`), so one
 * inside a shadow root is typing too. */
export function chordOrTyping(
  event: Pick<KeyboardEvent, "metaKey" | "ctrlKey" | "altKey" | "target" | "composedPath">,
): boolean {
  return event.metaKey || event.ctrlKey || event.altKey || isEditable(keyTarget(event));
}

/** The whole guard for a plain letter shortcut on `window`: not a key something nearer the reader
 * already answered, not a chord, not typing, not behind a sheet.
 *
 * The first is the event's own word, `defaultPrevented`: a control that acts on a key cancels its
 * default (Base UI's menu items on ⏎, the layer tree on Escape while a chapter is soloed), and its
 * handler runs before the window's because the window is the last stop of the bubble. Asking the
 * event replaces guessing from what is focused, which is what let ⏎ on a mark-menu item set the
 * mark and then, at the window, also shut the row the menu was in: one press doing two things.
 *
 * A sheet's *own* keys (the full-window diagram view's + − 0 f) are read by a handler on the
 * sheet, which is under the modal by definition, so that handler takes `chordOrTyping` alone. */
export function shortcutBlocked(event: KeyboardEvent): boolean {
  return event.defaultPrevented || chordOrTyping(event) || modalOpen();
}

/** What answers ⏎ itself: every native control and every interactive role, stated once. A window
 * handler that gives ⏎ a meaning of its own (the Summary's: open the focused row) stands down on
 * one, because the browser presses a focused control on the same keydown — on the row's own
 * button that would be opening it and shutting it again — and a handled ⏎ that also reached the
 * window would be one press doing two things. Ask it about `keyTarget`, not `event.target`. A
 * control that handles ⏎ in script and cancels it is stood down for by `shortcutBlocked` before
 * this is asked; the list is for the ones the browser presses, which cancel nothing. */
export function answersEnter(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest(ANSWERS_ENTER) !== null;
}

const ANSWERS_ENTER = [
  "button",
  "a[href]",
  "input",
  "select",
  "textarea",
  "summary",
  '[contenteditable]:not([contenteditable="false"])',
  ...[
    "button",
    "link",
    "checkbox",
    "radio",
    "switch",
    "menuitem",
    "menuitemradio",
    "menuitemcheckbox",
    "option",
    "tab",
    "treeitem",
    "combobox",
    "textbox",
    "searchbox",
    "slider",
    "spinbutton",
  ].map((role) => `[role="${role}"]`),
].join(", ");
