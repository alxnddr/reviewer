import type { CodeViewLayout } from "@pierre/diffs";

export const DIFF_UNSAFE_CSS = `
  [data-diffs-header="default"] [data-additions-count],
  [data-diffs-header="default"] [data-deletions-count] {
    font-family: var(--diffs-header-font-family, var(--diffs-header-font-fallback));
  }
  :host {
    --diffs-light-bg: var(--diff-surface);
    --diffs-dark-bg: var(--diff-surface);
    /* Content, not chrome: the diff code and its inline comment threads read back as
     * selectable text (the shell's body sets user-select:none, which otherwise
     * inherits through the shadow boundary and freezes the whole surface). */
    user-select: text;
    -webkit-user-select: text;
  }
`;

export const DIFF_LAYOUT: CodeViewLayout = { paddingTop: 0, paddingBottom: 8, gap: 8 };
