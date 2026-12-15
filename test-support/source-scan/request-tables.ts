import { join } from "node:path";
import { DOCUMENTS_FILE, GH_CALL_FILE, ROOT } from "./paths";

export const NETWORK_GLOBALS = new Set(["fetch", "XMLHttpRequest", "WebSocket", "EventSource"]);
export const GLOBAL_OBJECTS = new Set(["globalThis", "global"]);
export const BROWSER_GLOBAL_OBJECTS = new Set(["window", "self"]);

export const LAUNDERING_TYPES = new Set(["GraphqlDocument", "never", "any"]);

export const ALLOWED_TYPE_ESCAPES: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  [GH_CALL_FILE, new Set(["as GhCall"])],
  [DOCUMENTS_FILE, new Set(["text is GraphqlDocument"])],
]);

export const LOADER_NAMES = new Set(["createRequire", "eval", "utilityProcess"]);
export const LOADER_PROPERTIES = new Set([
  "binding",
  "_linkedBinding",
  "dlopen",
  "getBuiltinModule",
  "_load",
]);

export const GIT_PROGRAM_TEXT =
  /alias\.|sshcommand|GIT_SSH|GIT_CONFIG_PARAMETERS|GIT_CONFIG_COUNT|GIT_CONFIG_KEY|--upload-pack|--receive-pack|--config-env|--exec-path|GIT_EXEC_PATH|ext::|credential\.helper|diff\.external|GIT_EXTERNAL_DIFF|core\.pager|GIT_PAGER|core\.editor|GIT_EDITOR|gpg\.program|uploadpack\.|core\.askpass|GIT_ASKPASS/iu;
export const GIT_CONFIG_FILES = new Set(
  ["src/shared/node/git-diff.ts", "src/main/git/runner.ts"].map((path) => join(ROOT, path)),
);

export const GLOBAL_NAMES: ReadonlySet<string> = new Set([
  ...Object.getOwnPropertyNames(globalThis),
  "process",
  "Buffer",
]);

// "session": a WebContents' session is the default one, whose webRequest sees what is sent.
export const SESSION_HOOKS = new Set([
  "webRequest",
  "setProxy",
  "resolveProxy",
  "setCertificateVerifyProc",
  "setSSLConfig",
  "netLog",
  "defaultSession",
  "fromPartition",
  "fromPath",
  "appendSwitch",
  "appendArgument",
  "debugger",
  "session",
]);
export const SESSION_READS: ReadonlyMap<string, string> = new Map([
  ["relocated.session", "`review/handlers.ts`: a relocated review's session"],
  ["result.session", "`review/handlers.ts`: an opened review's session"],
  ["review.session", "`github/posting.ts`: the review a post is of"],
  ["again.review.session", "`github/posting.ts`: the same, read again before a write"],
]);
export const SESSION_EVENTS = new Set(["certificate-error", "select-client-certificate"]);

export const SHARED_WRITES: ReadonlyMap<string, string> = new Map([
  ["nativeTheme.themeSource", "the window's appearance follows the reader's theme"],
]);
export const INTRINSIC_NAMES = new Set(["Reflect", "Proxy"]);
export const INTRINSIC_PROPERTIES = new Set([
  "prototype",
  "__proto__",
  "defineProperty",
  "defineProperties",
  "setPrototypeOf",
  "getPrototypeOf",
  "getOwnPropertyDescriptor",
  "getOwnPropertyDescriptors",
  "__defineGetter__",
  "__defineSetter__",
  "__lookupGetter__",
  "__lookupSetter__",
]);

export const IMPORT_SHAPES_IN_REQUESTS = new Set([
  "networkModule",
  "electronNet",
  "electronWhole",
  "electronExport",
  "loader",
]);
