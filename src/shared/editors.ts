import * as z from "zod";

export const EDITOR_IDS = ["zed", "vscode", "vscode-insiders", "cursor", "windsurf"] as const;
export const EditorId = z.enum(EDITOR_IDS);
export type EditorId = z.infer<typeof EditorId>;

export const EDITOR_CHOICES = ["none", ...EDITOR_IDS] as const;
export const EditorChoice = z.enum(EDITOR_CHOICES);
export type EditorChoice = z.infer<typeof EditorChoice>;

type EditorMeta = {
  readonly id: EditorId;
  readonly label: string;
  readonly scheme: string;
};

const EDITOR_TABLE: Record<EditorId, Omit<EditorMeta, "id">> = {
  zed: { label: "Zed", scheme: "zed" },
  vscode: { label: "Visual Studio Code", scheme: "vscode" },
  "vscode-insiders": { label: "Visual Studio Code Insiders", scheme: "vscode-insiders" },
  cursor: { label: "Cursor", scheme: "cursor" },
  windsurf: { label: "Windsurf", scheme: "windsurf" },
};

export function editorMeta(id: EditorId): EditorMeta {
  return { id, ...EDITOR_TABLE[id] };
}

export const EDITORS: readonly EditorMeta[] = EDITOR_IDS.map((id) => editorMeta(id));

export function editorUrlFor(editor: EditorId, absPath: string, line?: number): string {
  const encoded = absPath
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
  const suffix = line === undefined ? "" : `:${line}`;
  return `${editorMeta(editor).scheme}://file${encoded}${suffix}`;
}
