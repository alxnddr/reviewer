// Which links may leave the app for the OS browser: https, and nothing else. `file:`,
// `javascript:`, a custom scheme, even plain `http:` are refused, so a hostile patch or artifact
// cannot reach the OS through a link it wrote.
//
// Shared rather than kept in main, because two sides ask the same question. Main asks it at the
// door (`main/external-links.ts`, the one place a URL reaches `shell.openExternal`), and the
// renderer asks it before it draws a link at all: a `mailto:` or `http:` target drawn as a link
// is a click that silently does nothing, so prose renders it as its words instead
// (`components/Markdown.tsx`). One predicate means the link the reader sees is exactly the link
// main will open.

/** Whether main will hand `url` to the OS: it parses as a URL and its scheme is `https:`. */
export function isAllowedExternalUrl(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  return parsed.protocol === "https:";
}
