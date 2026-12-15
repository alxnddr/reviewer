import { join } from "node:path";
import { assertNever } from "../../src/shared/assert";
import { type ModuleReference, moduleReferencesIn, parsed, resolveSpecifier } from "./modules";
import { ROOT } from "./paths";

export const ALLOWED_BUILTINS: ReadonlyMap<string, string> = new Map([
  ["fs", "the stores, progress, the crash log, the CLI installer's staging"],
  ["fs/promises", "reading files at a ref and the worktrees' bookkeeping"],
  ["path", "every path main builds"],
  ["os", "the home and temp directories, and the reader's login shell (`userInfo`)"],
  ["crypto", "`randomUUID` for ids, `createHash` for digests"],
  ["url", "`fileURLToPath` / `pathToFileURL`: file paths, never a request"],
  ["util", "`inspect`, for the crash log's text of a thrown value"],
  ["child_process", "spawning — and only in the files `SPAWN_SHAPES` names, held to its shapes"],
]);

export const ALLOWED_PACKAGES: ReadonlyMap<string, string> = new Map([
  ["electron", "the app itself, by name only; never `net` (`electronNet`)"],
  ["zod", "every boundary's schema"],
  ["electron-store", "the two stores on disk"],
  ["@electron-toolkit/utils", "the dev-tools shortcut optimizer in `index.ts`"],
  ["@pierre/diffs", "the diff surface's parse types and helpers shared with the renderer"],
  ["unified", "markdown, parsed once for the overview and the PR description"],
  ["remark-parse", "markdown, as above"],
  ["remark-gfm", "markdown, as above"],
  ["unist-util-visit", "markdown, as above"],
  ["mdast-util-to-string", "markdown, as above"],
  [
    "micromark-extension-mdx-jsx",
    "the document tier's component tags, parsed by `shared/document.ts` for the gate and the " +
      "renderer; a grammar, with no expressions and no I/O",
  ],
  ["mdast-util-mdx-jsx", "the document tier's tags, as above"],
  [
    "yaml",
    "a review folder's front matter, parsed by `shared/review-files/front-matter.ts` under the " +
      "failsafe schema and walked node by node; a grammar, with no I/O",
  ],
  [
    "fflate",
    "a zipped review, inflated by `shared/node/review-store/zip-read.ts` and written by `zip.ts` " +
      "(`fflate/browser`: no `worker_threads`); bytes in, bytes out, no I/O",
  ],
]);

export const TEST_SUPPORT_FILES: ReadonlySet<string> = new Set(
  ["src/main/github/fixtures.ts", "src/main/github/gh-fixture.ts"].map((path) => join(ROOT, path)),
);

const ELECTRON_EXPORTS: ReadonlyMap<string, string> = new Map([
  ["app", "the app's lifecycle, paths and command-line switches read"],
  ["BrowserWindow", "the window"],
  ["clipboard", "Copy, for a postable comment and the prompts"],
  ["contextBridge", "preload's bridge"],
  ["dialog", "open, save and message dialogs"],
  ["ipcMain", "the IPC registry"],
  ["ipcRenderer", "preload's half of IPC"],
  ["Menu", "the application menu"],
  ["nativeTheme", "the window's appearance"],
  [
    "Notification",
    "the background check's banner (`queue-watch/handlers.ts`): words `notificationText` writes, " +
      "drawn by macOS; it sends nothing and sees no request",
  ],
  [
    "powerMonitor",
    "the background check's sleep, wake and screen lock (`queue-watch/handlers.ts`): events it " +
      "reads, with no way to reach a request",
  ],
  ["screen", "clamping the saved window geometry to the displays"],
  ["shell", "opening links and editors (`external-links.ts`, `open-in-editor.ts`)"],
  ["webUtils", "preload's path of a dropped file"],
]);
const NETWORK_BUILTINS = new Set(["http", "https", "http2", "net", "tls", "dgram", "dns"]);
const NETWORK_PACKAGES = new Set(["undici", "node:undici"]);
const LOADER_BUILTINS = new Set(["module", "vm", "worker_threads", "cluster", "inspector", "repl"]);

function builtinShapes(name: string, runtime: boolean): string[] {
  return [
    ...(name === "child_process" && runtime ? ["childProcess"] : []),
    ...(NETWORK_BUILTINS.has(name) ? ["networkModule"] : []),
    ...(LOADER_BUILTINS.has(name) ? ["loader"] : []),
    ...(runtime && !ALLOWED_BUILTINS.has(name) ? ["builtinImport"] : []),
  ];
}

function electronShapes(reference: ModuleReference): string[] {
  const runtime = !reference.typeOnly;
  const whole = (name: string): boolean => name === "*" || name === "default";
  return [
    ...([...reference.names, ...reference.typeNames].includes("net") ? ["electronNet"] : []),
    ...(runtime && reference.names.some(whole) ? ["electronWhole"] : []),
    ...(runtime && reference.names.some((name) => !whole(name) && !ELECTRON_EXPORTS.has(name))
      ? ["electronExport"]
      : []),
  ];
}

function packageShapes(name: string, reference: ModuleReference, file: string): string[] {
  const runtime = !reference.typeOnly;
  const vitestInSupport = TEST_SUPPORT_FILES.has(file) && name === "vitest";
  return [
    ...(NETWORK_PACKAGES.has(name) ? ["networkModule"] : []),
    ...(name === "electron" ? electronShapes(reference) : []),
    ...(runtime && !ALLOWED_PACKAGES.has(name) && !vitestInSupport ? ["packageImport"] : []),
  ];
}

function referenceShapes(reference: ModuleReference, file: string): readonly string[] {
  const target = resolveSpecifier(reference.specifier, file);
  switch (target.kind) {
    case "unresolved":
      return ["unresolvedImport"];
    case "builtin":
      return builtinShapes(target.name, !reference.typeOnly);
    case "package":
      return packageShapes(target.name, reference, file);
    case "file":
    case "asset":
      return [];
    default:
      return assertNever(target);
  }
}

export function importShapesIn(text: string, file = join(ROOT, "sample.ts")): string[] {
  const references = moduleReferencesIn(parsed(text, file));
  return [
    ...new Set(references.flatMap((reference) => referenceShapes(reference, file))),
  ].toSorted();
}
