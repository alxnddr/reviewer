type ShortcutGroup = { id: string; title: string; note?: string };

const GROUPS = [
  { id: "reading", title: "Reading" },
  { id: "comments", title: "Comments" },
  { id: "summary", title: "Summary", note: "On the summary page" },
  { id: "layers", title: "Layers", note: "While the layer list has focus" },
  { id: "find", title: "Find", note: "⏎, ⇧⏎ and Esc work in the find field" },
  { id: "windows", title: "Windows" },
  { id: "tabs", title: "Tab strip", note: "While the tab strip has focus" },
  { id: "commits", title: "Commits", note: "While the commit picker has focus" },
  { id: "recents", title: "Recent reviews", note: "While the picker is open" },
  { id: "editor", title: "Writing a comment", note: "While the editor is open" },
  { id: "diagram", title: "Diagrams", note: "While a diagram has focus, or is open full window" },
] as const satisfies readonly ShortcutGroup[];

type GroupId = (typeof GROUPS)[number]["id"];

type Shortcut = {
  group: GroupId;
  keys: readonly string[];
  label: string;
  short?: string;
  range?: boolean;
};

const SHORTCUTS = {
  "file.next": { group: "reading", keys: ["J"], label: "Next file" },
  "file.previous": { group: "reading", keys: ["K"], label: "Previous file" },
  "file.read": { group: "reading", keys: ["R"], label: "Mark the focused file read" },
  "file.readNext": {
    group: "reading",
    keys: ["⇧R"],
    label: "Mark the focused file read and go to the next unread one",
  },
  "summary.toggle": { group: "reading", keys: ["O"], label: "Open or close the summary" },
  "guide.toggle": { group: "reading", keys: ["⇧O"], label: "Open or close the guide" },
  "history.back": {
    group: "reading",
    keys: ["⌘["],
    label: "Back to where you were (or the mouse's back button)",
    short: "Back",
  },
  "history.forward": {
    group: "reading",
    keys: ["⌘]"],
    label: "Forward again (or the mouse's forward button)",
    short: "Forward",
  },
  "file.openInEditor": {
    group: "reading",
    keys: ["E"],
    label: "Open the focused file in your editor",
    short: "Open in editor",
  },
  "pr.openOnGitHub": {
    group: "reading",
    keys: ["G"],
    label: "Open the pull request on GitHub",
    short: "Open on GitHub",
  },
  "pr.refresh": {
    group: "reading",
    keys: ["⌘R"],
    label: "Ask GitHub again about the pull request",
    short: "Refresh from GitHub",
  },
  "file.openOnGitHub": {
    group: "reading",
    keys: ["⇧G"],
    label: "Open the focused file in the pull request on GitHub",
    short: "Open in the pull request on GitHub",
  },
  "region.next": { group: "reading", keys: ["F6"], label: "Next pane (⇧F6 back)" },

  "comment.next": { group: "comments", keys: ["N"], label: "Next comment" },
  "comment.previous": { group: "comments", keys: ["P"], label: "Previous comment" },
  "comment.stop": {
    group: "comments",
    keys: ["Esc"],
    label: "Stop stepping through comments",
    short: "Stop navigating",
  },
  "comment.copyPrompt": {
    group: "comments",
    keys: ["⇧⌘C"],
    label: "Copy the comment you are on as a prompt",
    short: "Copy as a prompt",
  },
  "comment.copyAllPrompts": {
    group: "comments",
    keys: ["⌥⇧⌘C"],
    label: "Copy every comment in the review as a prompt",
    short: "Copy all comments as a prompt",
  },

  "summary.next": { group: "summary", keys: ["N"], label: "Focus the next finding" },
  "summary.previous": { group: "summary", keys: ["P"], label: "Focus the previous finding" },
  "summary.openFinding": {
    group: "summary",
    keys: ["⏎"],
    label: "Open or close the focused finding",
  },
  "summary.clearFocus": { group: "summary", keys: ["Esc"], label: "Clear the focus" },

  "layer.step": { group: "layers", keys: ["↑", "↓"], label: "Step the list" },
  "layer.fold": { group: "layers", keys: ["→", "←"], label: "Open or fold a group" },
  "layer.ends": { group: "layers", keys: ["Home", "End"], label: "First or last layer" },
  "layer.clearSolo": { group: "layers", keys: ["Esc"], label: "Clear the soloed layer" },

  "find.open": { group: "find", keys: ["⌘F"], label: "Find in the diff" },
  "find.next": { group: "find", keys: ["⏎"], label: "Next match" },
  "find.previous": { group: "find", keys: ["⇧⏎"], label: "Previous match" },
  "find.close": { group: "find", keys: ["Esc"], label: "Close find" },

  "repo.open": { group: "windows", keys: ["⌘O"], label: "Open a repository" },
  "review.open": { group: "windows", keys: ["⇧⌘O"], label: "Open a review" },
  "recents.open": { group: "windows", keys: ["⇧⌘R"], label: "Recent reviews" },
  "pr.review": { group: "windows", keys: ["⇧⌘P"], label: "Review a pull request" },
  "settings.open": { group: "windows", keys: ["⌘,"], label: "Settings" },
  "sidebar.toggle": { group: "windows", keys: ["⌘B"], label: "Show or hide the sidebar" },
  "review.submit": {
    group: "windows",
    keys: ["⇧⌘S"],
    label: "Submit your review of the pull request",
  },
  "comments.toggle": { group: "windows", keys: ["⌥⌘B"], label: "Show or hide the comments" },
  "tab.new": { group: "windows", keys: ["⌘T"], label: "New tab" },
  "tab.ordinal": {
    group: "windows",
    keys: ["⌘1", "⌘9"],
    label: "Switch to a tab by position",
    range: true,
  },
  "tab.cycle": { group: "windows", keys: ["⌃⇥"], label: "Cycle tabs (⌃⇧⇥ back)" },
  "tab.close": { group: "windows", keys: ["⌘W"], label: "Close the tab" },

  "tab.step": { group: "tabs", keys: ["←", "→"], label: "Step the tabs" },
  "tab.move": { group: "tabs", keys: ["⌥⇧←", "⌥⇧→"], label: "Move the focused tab" },
  "tab.ends": { group: "tabs", keys: ["Home", "End"], label: "First or last tab" },

  "commit.step": { group: "commits", keys: ["↑", "↓"], label: "Step the list (⇧ extends)" },
  "commit.ends": {
    group: "commits",
    keys: ["Home", "End"],
    label: "First or last commit (⇧ extends)",
  },

  "recents.step": { group: "recents", keys: ["↑", "↓"], label: "Step the list", short: "move" },
  "recents.page": { group: "recents", keys: ["⇞", "⇟"], label: "Page the list" },
  "recents.ends": { group: "recents", keys: ["Home", "End"], label: "First or last review" },
  "recents.openReview": {
    group: "recents",
    keys: ["⏎"],
    label: "Open the highlighted review",
    short: "open",
  },
  "recents.close": { group: "recents", keys: ["Esc"], label: "Close the picker", short: "close" },

  "draft.save": { group: "editor", keys: ["⌘⏎"], label: "Save the comment" },
  "draft.cancel": { group: "editor", keys: ["Esc"], label: "Discard the draft" },

  "diagram.zoomIn": { group: "diagram", keys: ["+"], label: "Zoom in", short: "Zoom in" },
  "diagram.zoomOut": { group: "diagram", keys: ["-"], label: "Zoom out", short: "Zoom out" },
  "diagram.fit": {
    group: "diagram",
    keys: ["0"],
    label: "Fit the whole diagram",
    short: "Fit",
  },
  "diagram.actualSize": {
    group: "diagram",
    keys: ["1"],
    label: "Show the diagram at its actual size",
    short: "Actual size",
  },
  "diagram.pan": {
    group: "diagram",
    keys: ["←", "↑", "→", "↓"],
    label: "Pan once zoomed (or drag; scroll pans full window)",
  },
  "diagram.open": {
    group: "diagram",
    keys: ["⏎"],
    label: "Open the diagram full window (or double-click it)",
    short: "Full window",
  },
  "diagram.fullscreen": {
    group: "diagram",
    keys: ["F"],
    label: "Enter or leave macOS full screen, from the full-window view",
    short: "Full screen",
  },
  "diagram.close": {
    group: "diagram",
    keys: ["Esc"],
    label: "Leave macOS full screen, then go back",
    short: "Back",
  },
} as const satisfies Record<string, Shortcut>;

export type ShortcutId = keyof typeof SHORTCUTS;

export function shortcut(id: ShortcutId): Shortcut {
  return SHORTCUTS[id];
}

export function shortcutLabel(id: ShortcutId): string {
  const entry = shortcut(id);
  return entry.short ?? entry.label;
}

type SheetEntry = Shortcut & { id: ShortcutId };

export const SHORTCUT_SHEET: readonly (ShortcutGroup & { shortcuts: readonly SheetEntry[] })[] =
  GROUPS.map((group) => ({
    ...group,
    shortcuts: (Object.keys(SHORTCUTS) as ShortcutId[])
      .filter((id) => SHORTCUTS[id].group === group.id)
      .map((id) => ({ id, ...shortcut(id) })),
  }));
