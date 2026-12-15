export const EDITOR_IDS = ["zed", "vscode", "vscode-insiders", "cursor", "windsurf"] as const;
export type EditorId = (typeof EDITOR_IDS)[number];

export const EDITOR_CHOICES = ["none", ...EDITOR_IDS] as const;
export type EditorChoice = (typeof EDITOR_CHOICES)[number];

export type EditorMeta = {
  readonly id: EditorId;
  readonly label: string;
  readonly scheme: string;
};

export const EDITORS: readonly EditorMeta[] = [
  { id: "zed", label: "Zed", scheme: "zed" },
  { id: "vscode", label: "Visual Studio Code", scheme: "vscode" },
  { id: "vscode-insiders", label: "Visual Studio Code Insiders", scheme: "vscode-insiders" },
  { id: "cursor", label: "Cursor", scheme: "cursor" },
  { id: "windsurf", label: "Windsurf", scheme: "windsurf" },
];

export function editorMeta(id: EditorId): EditorMeta {
  const meta = EDITORS.find((editor) => editor.id === id);
  if (meta === undefined) {
    throw new Error(`editor table is missing ${id}`);
  }
  return meta;
}

export function editorUrlFor(editor: EditorId, absPath: string, line?: number): string {
  const encoded = absPath
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
  const suffix = line === undefined ? "" : `:${line}`;
  return `${editorMeta(editor).scheme}://file${encoded}${suffix}`;
}
