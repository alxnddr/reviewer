import { useContext, useEffect, useSyncExternalStore } from "react";
import { createHeadTexts, type HeadText } from "@/lib/head-files";
import { DocumentFiguresContext } from "./context";

const headTexts = createHeadTexts();

const UNREAD: HeadText = { kind: "failed" };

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
