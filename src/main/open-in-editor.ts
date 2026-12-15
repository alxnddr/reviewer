import { shell } from "electron";
import { realpath, stat } from "node:fs/promises";
import { resolve, sep } from "node:path";
import type { EditorChoice } from "../shared/contracts";
import type { EditorOpenRequest, EditorOpenResponse } from "../shared/editor-ipc";
import { EDITORS, editorUrlFor } from "../shared/editors";
import { errnoCode } from "../shared/errors";
import type { Session } from "../shared/session";

export type OpenInEditorDeps = {
  findSession: (id: string) => Session | undefined;
  editor: () => EditorChoice;
};

const EDITOR_PROTOCOLS: ReadonlySet<string> = new Set(EDITORS.map((editor) => `${editor.scheme}:`));

export function isEditorUrl(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  return EDITOR_PROTOCOLS.has(parsed.protocol);
}

function openEditorUrl(url: string): void {
  if (isEditorUrl(url)) {
    void shell.openExternal(url);
  }
}

export type EditorFileCheck =
  | { ok: true; path: string }
  | { ok: false; code: "outsideRepo" | "missing" };

export async function checkEditorFile(repoRoot: string, path: string): Promise<EditorFileCheck> {
  let root: string;
  try {
    root = await realpath(repoRoot);
  } catch {
    return { ok: false, code: "missing" };
  }
  let real: string;
  try {
    real = await realpath(resolve(root, path));
  } catch (error) {
    const code = errnoCode(error);
    return { ok: false, code: code === "ENOENT" || code === "ENOTDIR" ? "missing" : "outsideRepo" };
  }
  if (real !== root && !real.startsWith(root + sep)) {
    return { ok: false, code: "outsideRepo" };
  }
  try {
    const info = await stat(real);
    return info.isFile() ? { ok: true, path: real } : { ok: false, code: "missing" };
  } catch {
    return { ok: false, code: "missing" };
  }
}

export async function checkEditorRoot(repoRoot: string): Promise<EditorFileCheck> {
  let real: string;
  try {
    real = await realpath(repoRoot);
  } catch {
    return { ok: false, code: "missing" };
  }
  try {
    const info = await stat(real);
    return info.isDirectory() ? { ok: true, path: real } : { ok: false, code: "missing" };
  } catch {
    return { ok: false, code: "missing" };
  }
}

type EditorTargetCheck =
  | { ok: true; path: string; line: number | undefined }
  | { ok: false; code: "outsideRepo" | "missing" };

async function locate(repoRoot: string, request: EditorOpenRequest): Promise<EditorTargetCheck> {
  switch (request.kind) {
    case "file": {
      const file = await checkEditorFile(repoRoot, request.path);
      return file.ok ? { ok: true, path: file.path, line: request.line } : file;
    }
    case "repo": {
      const root = await checkEditorRoot(repoRoot);
      return root.ok ? { ok: true, path: root.path, line: undefined } : root;
    }
  }
}

export async function openInEditor(
  deps: OpenInEditorDeps,
  request: EditorOpenRequest,
): Promise<EditorOpenResponse> {
  const session = deps.findSession(request.sessionId);
  if (session === undefined) {
    return { ok: false, failure: { code: "noSession" } };
  }
  if (session.reviewDiff?.kind === "frozenPatch") {
    return { ok: false, failure: { code: "notLive" } };
  }
  const editor = deps.editor();
  if (editor === "none") {
    return { ok: false, failure: { code: "noEditor" } };
  }
  const found = await locate(session.source.repo.path, request);
  if (!found.ok) {
    return { ok: false, failure: { code: found.code } };
  }
  openEditorUrl(editorUrlFor(editor, found.path, found.line));
  return { ok: true };
}
