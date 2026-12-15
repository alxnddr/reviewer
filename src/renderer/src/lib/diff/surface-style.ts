import type { CodeViewLayout } from "@pierre/diffs";

// Pierre exposes no variable for the header counts' font or the surface background, and the
// shell's user-select:none would inherit through the shadow boundary and freeze the code.
export const DIFF_UNSAFE_CSS = `
  [data-diffs-header="default"] [data-additions-count],
  [data-diffs-header="default"] [data-deletions-count] {
    font-family: var(--diffs-header-font-family, var(--diffs-header-font-fallback));
  }
  :host {
    --diffs-light-bg: var(--diff-surface);
    --diffs-dark-bg: var(--diff-surface);
    user-select: text;
    -webkit-user-select: text;
  }
`;

// Pierre's top padding is a margin above the virtualized list, visible only at scroll 0.
export const DIFF_LAYOUT: CodeViewLayout = { paddingTop: 0, paddingBottom: 8, gap: 8 };
