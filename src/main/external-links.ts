import { shell } from "electron";
import { isAllowedExternalUrl } from "../shared/external-url";

// The one door to the OS browser. What may pass is `shared/external-url.ts`'s predicate (https
// only), shared so the renderer draws as links exactly the targets this door opens.
export function openExternalUrl(url: string): void {
  if (isAllowedExternalUrl(url)) {
    void shell.openExternal(url);
  }
}
