import { BrowserWindow, dialog, type OpenDialogOptions } from "electron";

export async function pickPaths(options: OpenDialogOptions): Promise<string[] | null> {
  const owner = BrowserWindow.getFocusedWindow();
  const picked = await (owner === null
    ? dialog.showOpenDialog(options)
    : dialog.showOpenDialog(owner, options));
  return picked.canceled || picked.filePaths.length === 0 ? null : picked.filePaths;
}

export async function pickPath(options: OpenDialogOptions): Promise<string | null> {
  return (await pickPaths(options))?.[0] ?? null;
}
