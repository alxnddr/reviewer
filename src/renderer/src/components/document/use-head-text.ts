import { useContext, useEffect, useSyncExternalStore } from "react";
import { createHeadTexts, type HeadText } from "@/lib/head-files";
import { DocumentFiguresContext } from "./context";

// The one way a document figure reads a file at the review's head: `HeadLines` (a `<Code>`
// excerpt, the reader an outside reference opens) and each side of a `<Compare>` that is not in
// the diff. One module so there is one memory of what the window has read (`headTexts`) — two
// would read the same file twice and could disagree about it — and one hook that holds a read
// while its figure is mounted, so the store never evicts it from under a figure on screen.
//
// A hook rather than a component: a `<Compare>` reads up to two files and draws one figure, and
// hooks cannot be called conditionally, so a side that is read from the diff asks for `null` —
// no request, no read — rather than skipping the call.

/** Every file this window has read at a head, by repository, ref and path. */
const headTexts = createHeadTexts();

/** What a figure that asks for nothing, or sits on a surface with no head, reads. A constant,
 * so the snapshot is stable; never drawn, because a surface with no head plans `unavailable`
 * before it looks at the text. */
const UNREAD: HeadText = { kind: "failed" };

/** The read of `path` at the surface's head, asked for on mount and held while mounted — the
 * store never lets a held read go to make room (`HEAD_TEXTS_LIMIT`), so the read this figure
 * draws cannot be evicted out from under it. `null` asks for nothing. */
export function useHeadText(path: string | null): HeadText {
  const { head } = useContext(DocumentFiguresContext);
  useEffect(
    () =>
      head === null || path === null
        ? undefined
        : headTexts.request(head, path, window.reviewer?.getFileContents ?? null),
    [head, path],
  );
  return useSyncExternalStore(headTexts.subscribe, () =>
    head === null || path === null ? UNREAD : headTexts.get(head, path),
  );
}
