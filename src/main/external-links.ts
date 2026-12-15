import { shell } from "electron";
import { isAllowedExternalUrl } from "../shared/external-url";

export function openExternalUrl(url: string): void {
  if (isAllowedExternalUrl(url)) {
    void shell.openExternal(url);
  }
}
