export function isEditable(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)
  );
}

export function modalOpen(root: ParentNode = document): boolean {
  return root.querySelector('[role="dialog"][data-open], [role="alertdialog"][data-open]') !== null;
}

export function keyTarget(event: Pick<Event, "composedPath" | "target">): EventTarget | null {
  return event.composedPath()[0] ?? event.target;
}

export function chordOrTyping(
  event: Pick<KeyboardEvent, "metaKey" | "ctrlKey" | "altKey" | "target" | "composedPath">,
): boolean {
  return event.metaKey || event.ctrlKey || event.altKey || isEditable(keyTarget(event));
}

export function shortcutBlocked(event: KeyboardEvent): boolean {
  return event.defaultPrevented || chordOrTyping(event) || modalOpen();
}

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
