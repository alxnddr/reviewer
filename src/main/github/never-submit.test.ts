import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { isBuiltin } from "node:module";
import { dirname, extname, join, relative } from "node:path";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";
import { assertNever } from "../../shared/assert";
import { GH_AUTH_STATUS, GH_VERSION, ghArgv, ghCallFor, ghStdin, type GhCall } from "./gh/call";
import type { GhVersion } from "../../shared/github-posting";
import { createGitHubClient, type GitHubAuth } from "./client";
import * as documentsModule from "./graphql-documents";
import { GRAPHQL, isGraphqlDocument, type GraphqlDocument } from "./graphql-documents";
import { GIT_SUBCOMMANDS, type GitSubcommand } from "../git/runner";

// "Submit only on the reader's press", held against the source, because nothing else can hold it.
// The reader's `gh` signs whatever it is asked to send with a token that can do anything the
// reader can, so the only thing standing between it and a review or comment the reader did not
// publish is that this app has one way to ask for one: the pinned `SUBMIT_REVIEW` document, sent
// by `posting.ts`'s `submit` from the Post to GitHub sheet's Submit. It was "never submit" until
// the owner asked for the review to be finished from the app (2026-12-14); every other rule stands. A GraphQL document is a string and a request body is data: the
// types see neither, lint sees neither, and a runtime test covers only the paths it drives. So
// this test reads the files, in the form of `dom-ids.test.ts`, in six layers — and where the
// compiler can hold a rule instead, it does, and the test proves the compiler refuses the plant:
//
//   1. **The words.** No non-test file under `src/main/`, `src/preload/` or `src/shared/` names a
//      way to submit: the `submitPullRequestReview` mutation, a review's `event` key, the event
//      values `APPROVE` / `REQUEST_CHANGES` / `COMMENT`, or the REST `/reviews/{id}/events` path —
//      except `graphql-documents.ts`'s `SUBMIT_REVIEW` text and its `SUBMIT_AS` statement, held
//      there exactly (`withoutSubmit`), which no other text of that file may echo.
//      `COMMENT` is matched in uppercase as a whole word: that is how the event value is spelled
//      and nothing else in product code spells it so (`fingerprint.test.ts`'s `const COMMENT` is
//      a test, and tests ship nowhere — this one has to spell what it forbids).
//   2. **The one way to write.** `client.ts` can POST exactly one thing: a `GraphqlDocument` — the
//      constants in `graphql-documents.ts`, a literal union no other string satisfies, and checked
//      again at runtime (`isGraphqlDocument`), because a value typed `any` satisfies any type — to
//      a hard-coded `/graphql`. A `GitHubCall` has no body. So outside `client.ts`, no file may
//      build a request shape (`method: "POST"`, a `"POST"` string, a `json:` property), reach the
//      network another way (`net.request` / `net.fetch` — no file may, since every request goes
//      through gh; `fetch`, `XMLHttpRequest`, `WebSocket`, `EventSource` by any
//      spelling, nor the global object read at all, which `network-globals.ts` alone names, to
//      delete those four before anything else in main runs), or hold a GraphQL operation: no string
//      literal outside `graphql-documents.ts` contains the word `mutation` at all, which catches
//      the anonymous (`mutation($id: ID!) {…}`, `mutation {…}`) forms a named-operation pattern
//      misses. String literals are read off the TypeScript AST, so comments may say "mutation".
//   3. **The documents: pinned, plain, and read by their structure.** Each document is pinned by
//      name and by the SHA-256 of the text the module exports at run time (`PINNED_DOCUMENTS`), so
//      a new one, a removed one or one changed byte fails until its pin is edited, which is the
//      moment to read it as GitHub will; `isGraphqlDocument` admits those texts and no near miss.
//      In source each is one string or template literal, with no substitution and no escape, so
//      the word scan and a person read the bytes that are sent, and the file holds nothing else a
//      document could be made from. Each is plain GraphQL — no `#` comment, no string, no
//      `fragment`, no directive, no variable default, no character `NOT_PLAIN` does not list — and
//      is read token by token, as one operation by recursive descent, so its top-level fields,
//      their arguments and the input keys come from its structure, and what the reader does not
//      know is a violation, never a skip. Read so, the documents hold four mutations, one
//      field each and each in one document — start a pending review, add a thread to it, delete a
//      pending comment, submit the pending review — and each one's `input: {…}` keys are
//      whitelisted exactly; the submit's are the pending review, the event and the body. Starting the review names the pull
//      request and the commit and nothing else (no `event`, `body`, `threads`, `comments`: a body
//      or threads would ride on a review that could be submitted with them, an event submits it).
//      The thread names `pullRequestReviewId` — the pending review — and never `pullRequestId`,
//      which GitHub takes as "comment on the pull request now" and can publish the comment alone.
//      A mutation's input is an object written out, never a variable, and each value in it a
//      variable or an enum value. Queries read `repository`, `node`, `nodes` and `search` only,
//      and every document that is not one of the four mutations is a query named in
//      `READ_ONLY_DOCUMENTS` — the activity read (`activity.ts`) and the review queue
//      (`queue.ts`) among them — none of which holds the word `mutation`. `search` came last, for
//      the queue: a read of the same pull requests the others reach, in one request where the
//      three roots alone needed one per row (`ALLOWED_QUERY_FIELDS` says it whole); it moved no
//      mutation rule, and `viewer` is still refused.
//   4. **Nothing that would get around the types or the scan.** Under `src/main/github/` no file
//      asserts a type (`as T`, `<T>x`; `as const` aside) or declares a type predicate, except the
//      three named in `ALLOWED_TYPE_ESCAPES` — so neither a document nor a gh call can be cast
//      into being there, through `unknown`, `typeof`, `Parameters<…>` or anything else — and
//      nowhere scanned is a value asserted to `GraphqlDocument`, `GhCall`, `never` or `any`.
//      Nowhere scanned loads code it does not name: every `import`, `export … from`, `import()`
//      and `require()` takes a string literal, resolved by TypeScript under `tsconfig.node.json`'s
//      options (a specifier that resolves to nothing fails), and its module must be a file in the
//      repository, a builtin on `ALLOWED_BUILTINS` or a package on `ALLOWED_PACKAGES`, each with
//      its reason — `http`, `https`, `net`, `tls`, `dgram`, `dns`, `module`, `vm`,
//      `worker_threads`, `cluster`, `inspector` are on neither. `createRequire`, `process.binding`,
//      `process.getBuiltinModule`, `process.dlopen`, `eval`, `new Function`, any `.constructor`
//      and Electron's `utilityProcess` are not used at all. No file writes to `process.env`, which
//      every git and ssh main spawns inherits. git runs only the subcommands in `GIT_SUBCOMMANDS`
//      (`git/runner.ts`, by type and again at run time), each with its reason here, and `-c`
//      only as `DIFF_CONFIG` or `UNTRUSTED_TREE_CONFIG`. Nothing watches the token from outside
//      `client.ts`: no write to a member of a global or an import, no `Reflect`, `Proxy`,
//      prototype or descriptor by any spelling, no global's member by a computed name; Electron
//      values only from `ELECTRON_EXPORTS` (no `session`, `protocol`, `netLog`; `Notification` and
//      `powerMonitor` are on it for the background check, each with its reason), and none of its
//      ways to watch, redirect or trust what `net` sends (`webRequest`, a proxy, a certificate
//      handler, a switch, the debugger, a `WebContents`' `session`); and a client, and the
//      transport over `net`, are built only in `index.ts`.
//   5. **The reader's `gh`.** The claim on that path is about command lines: the app can hand gh
//      the four argv shapes `gh/call.ts`'s `ghArgv` writes — `--version`, one `auth status --json
//      hosts`, a `GET` of an API path after `--`, and one `POST` to `graphql` whose body comes in
//      on stdin — and no others, with no other bytes. Held by the compiler: a `GhCall` carries a
//      brand only `call.ts` can mint (`GH_VERSION`, `GH_AUTH_STATUS`, `ghCallFor`, which admits a
//      GET of an `ApiPath` — no `:`, `{`, `#`, `//` — and a POST only of one of the documents of
//      layer 3); a GraphQL call carries its document and variables, and `ghStdin` alone turns them
//      into what gh reads; and the runner is not on the `Gh` object any file can hold — only
//      `Gh.transport` is, which takes what `client.ts` sends. Held here: `ghArgv` is compared to a
//      literal per call kind; `gh/gh.ts`'s one `spawn` passes `[...ghArgv(call)]` and nothing
//      else; `gh/gh.ts` and `gh/shell-env.ts` are imported for more than their types only by the
//      files named in `RESTRICTED_MODULES`, so no other file can make a gh of its own choosing,
//      and `agent-command/shell.ts` only by `agent-command/runner.ts`;
//      `child_process` is imported, for more than its types, only by the seven files in
//      `SPAWN_SHAPES`, as a named import of a call that takes a program and an argv, and each
//      spawn there is held to its program and its argv exactly: `git/runner.ts` starts `git` with
//      the invocation it admitted (git's engine, `git/process-runner.ts`, takes a launcher and
//      no program, and only `runner.ts` may import it), `cli-install.ts` its four install
//      programs and `osascript`, ssh's two runners `/usr/bin/ssh -G -- <host>`, `gh/gh.ts` the
//      detected gh with `[...ghArgv(call)]`, `gh/shell-env.ts` the login shell with its constant
//      script, and `agent-command/shell.ts` the login shell with `-ilc`, a script and its `$0`,
//      and the reader's program and arguments. That last is the one spawn that runs the reader's
//      command: Review starts the program they named in Settings. What holds it: the program is
//      their login shell, held by expression like the probe's; the script is an entry of that
//      file's `SCRIPTS`, named by a `ShellScript`, which is the table's keys: the table is one
//      module `const`, not exported, an object literal of string literals only, read nowhere but
//      in the spawn's script slot, so there is nothing to mint and nothing to write (the compiler
//      refuses a string or a literal that names no script, and the scan a table entry that is not
//      literals, a getter, a spread, an export and any second reader, plant AC); the reader's
//      line, saved after they confirmed it in main's own dialog, and a pull request's text (a
//      title, a branch) reach the shell only as its arguments after the script and as
//      `REVIEWER_*` variables, never as its syntax (`shared/agent-command.ts`); the environment
//      is built there, never copied. No `-c`, and no `shell` option, there or
//      anywhere; and gh's own flags, long and short (`-f`, `-F`, `-X`, `-p`, `-q`, `-t`), appear as
//      string literals only in `gh/call.ts`. And anywhere under `src/`, nothing names
//      what would read or hand over gh's token: no `gh auth token` (`"auth", "token"`), no
//      `--show-token` or `--with-token`, no `hosts.yml` or `oauth_token`, no token variable
//      (`GH_TOKEN`, `GITHUB_TOKEN`, the Enterprise two) as a string or a name, and none of the
//      `gh api` flags that build a body or a request of gh's own (`--field`, `--raw-field`,
//      `--paginate`, `--jq`, `--template`, `--cache`, `--preview`).
//   6. **Proof each rule bites**, on planted samples below — including the five a review planted in
//      a scratch copy and an earlier version of this test let through (A–E), the seven ways round
//      the second version a later review found (F–L), the activity read turned into a mutation
//      (M), and the three ways round the gh rules a third review found (N–P): a `gh.run` handed a
//      body of its own beside an approved call, the git runner pointed at gh with short flags no
//      word rule knew, and `child_process` loaded by a computed name — and the fourth review's
//      three (Q–S): the engine imported by a spelling the old path match missed and handed gh, a
//      spawn of gh added to the installer, and the token found by reflection on the auth and sent
//      with `globalThis.fetch` — and the fifth review's (T): a publishing field after a `# {`
//      comment that kept the old brace counter one level deep, its words split across a
//      concatenated constant, with the shapes around it (U–Z, AA): that field in an existing
//      document, a plain second field, a block string, a fragment, an alias, a second operation
//      and a variable default — and (AB), the `search` root admitted for the review queue with a
//      `viewer` beside it, under its name, or turned into a mutation — and (AC), the reader's
//      command's shell handed `-c` and a string, `-ilc` and a string not from its table, a table
//      entry made from the reader's line, written, appended to by a getter, exported, spread into
//      or read by a second spawn, another program, a `shell` option, or imported by a file other
//      than its runner — and (AD), the
//      Electron values beside the two the background check admitted, `systemPreferences`,
//      `session` and `powerSaveBlocker`, still refused — and (AF), the submit sent by anything but
//      the press's own path, each link named in `SUBMIT_CHAIN`. N, O, Q and AC
//      are refused by the compiler, so their samples are type-checked here and must fail to
//      compile.
//
// **What this does not hold.** Held by construction: the documents `client.ts` can POST, the
// `GhCall`s gh can be handed, the git subcommands and `-c` sets the runner takes, the program
// each of the seven spawning files starts, and the scripts the reader's login shell is handed for
// their command (an entry of `agent-command/shell.ts`'s table of literals). Held by allow-list: the builtins and packages main may
// load, the files that may spawn and their argv, the importers of the restricted modules — each list as narrow as its entries' reasons. Held by a digest: the text of each
// document, by name. Not held by any reading of the source: an author who also edits this file,
// such as one who edits a document and its pin together, since the reader here is not GitHub's
// parser; what a program the app runs does with what it is handed — gh
// signs whatever it is asked, and git runs what a repository's configuration or a file written to
// disk tells it to (a hook, `core.fsmonitor`, a promisor remote's lazy fetch with the reader's
// credentials), which only the runtime pins (`UNTRUSTED_TREE_CONFIG`, `hardenedGitEnv`) narrow;
// a member read by a computed key off a local alias of a
// global or off an Electron object (`contents[name]` reaching a `WebContents`' session, whose
// `webRequest` sees the header `net` sends); a request Electron makes without the token
// (`loadURL` with `postData`), which reaches GitHub only as nobody; and a string built at run time
// and handed to an allowed program in an allowed argv slot — the shapes fix where a value goes,
// not every value.

// A budget of its own, not vitest's 5s default, which is a budget for unit tests: the scans of
// "the source" read every file under `src/` on the TypeScript AST, so they are CPU-bound and their
// cost grows with the tree. Alone, five runs each at a load average near 20, the slowest took
// 1.3–1.9s (the request shapes) and 1.3–1.8s (the gh shapes); in full parallel runs of `bun run
// test`, queued behind every other worker on a 10-core machine at load 15 to 60, they took
// 2.9–16.5s, and failed the default in most full runs while passing alone. 60s is over three times
// the worst seen, for slower CI runners and a larger tree. Per file rather than the global default
// for the reason `cli/fixtures.ts`'s `SPAWN_SUITE_TIMEOUT_MS` gives: a hang elsewhere still fails
// in 5s. `cli/no-github-credentials.test.ts` sets the same for the same reason.
vi.setConfig({ testTimeout: 60_000 });

/** Real paths throughout, so a file named by a resolved import and a file found on disk are one
 * key. */
const ROOT = realpathSync.native(join(__dirname, "..", "..", ".."));
const SCANNED = ["src/main", "src/preload", "src/shared"].map((dir) => join(ROOT, dir));
const GITHUB_DIR = join(ROOT, "src", "main", "github");
const DOCUMENTS_FILE = join(GITHUB_DIR, "graphql-documents.ts");
const CLIENT_FILE = join(GITHUB_DIR, "client.ts");
const INDEX_FILE = join(ROOT, "src", "main", "index.ts");
const NETWORK_GLOBALS_FILE = join(ROOT, "src", "main", "network-globals.ts");
const GH_CALL_FILE = join(GITHUB_DIR, "gh", "call.ts");
const GH_FILE = join(GITHUB_DIR, "gh", "gh.ts");
const SRC = join(ROOT, "src");
const V2_106: GhVersion = { major: 2, minor: 106, patch: 1 };

/** Node's and Electron's ways onto the network other than the client's transport. */
const NETWORK_MODULES = new Set(
  ["http", "https", "http2", "net", "tls", "dgram", "undici"].flatMap((name) => [
    name,
    `node:${name}`,
  ]),
);

/** The globals that reach the network by themselves. Main never uses one — its one way out is
 * `net.request`, handed to the client's transport — and `network-globals.ts` deletes them before
 * anything else runs; this holds the source to the same. */
const NETWORK_GLOBALS = new Set(["fetch", "XMLHttpRequest", "WebSocket", "EventSource"]);
/** The global object, in Node's two spellings and the browser's two. */
const GLOBAL_OBJECTS = new Set(["globalThis", "global"]);
const BROWSER_GLOBAL_OBJECTS = new Set(["window", "self"]);

/** Whether an identifier is the name in `x.name`, `{ name: … }` or a declaration, not a read of
 * a variable so named. */
function isPropertyName(node: ts.Identifier): boolean {
  const parent = node.parent;
  return (
    ((ts.isPropertyAccessExpression(parent) ||
      ts.isPropertyAssignment(parent) ||
      ts.isPropertyDeclaration(parent) ||
      ts.isPropertySignature(parent) ||
      ts.isMethodDeclaration(parent) ||
      ts.isMethodSignature(parent) ||
      ts.isEnumMember(parent)) &&
      parent.name === node) ||
    ts.isQualifiedName(parent)
  );
}

/** Type assertions that would let any string pass as a `GraphqlDocument`, anywhere scanned. */
const LAUNDERING_TYPES = new Set(["GraphqlDocument", "never", "any"]);

/** The type assertions and predicates allowed under `src/main/github/`, by file, as written:
 * `call.ts`'s one mint of a gh call, `graphql-documents.ts`'s runtime check, and the
 * transport's pausable response stream. Anything else there is `typeEscape`. */
const ALLOWED_TYPE_ESCAPES: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  [GH_CALL_FILE, new Set(["as GhCall"])],
  [DOCUMENTS_FILE, new Set(["text is GraphqlDocument"])],
]);

/** Modules that load code by a name the source does not spell, or run code outside the
 * process's module graph. */
const LOADER_MODULES = new Set(
  ["module", "vm", "worker_threads", "cluster"].flatMap((name) => [name, `node:${name}`]),
);
/** Names that load or run code by a value: `createRequire`, `eval`, and `process`'s doors to
 * Node's internals and native modules. */
const LOADER_NAMES = new Set(["createRequire", "eval", "utilityProcess"]);
const LOADER_PROPERTIES = new Set([
  "binding",
  "_linkedBinding",
  "dlopen",
  "getBuiltinModule",
  "_load",
]);

/** The git spellings of "run this program": an alias (`alias.x=!cmd`), the ssh or pager or diff
 * program, a credential helper, the transport commands and `ext::` URLs, and the variables that
 * carry config into git. As a piece of any string, anywhere scanned. */
const GIT_PROGRAM_TEXT =
  /alias\.|sshcommand|GIT_SSH|GIT_CONFIG_PARAMETERS|GIT_CONFIG_COUNT|GIT_CONFIG_KEY|--upload-pack|--receive-pack|--config-env|--exec-path|GIT_EXEC_PATH|ext::|credential\.helper|diff\.external|GIT_EXTERNAL_DIFF|core\.pager|GIT_PAGER|core\.editor|GIT_EDITOR|gpg\.program|uploadpack\.|core\.askpass|GIT_ASKPASS/iu;
/** The files that may hand git a `-c` at all: the diff's fixed configuration and the untrusted
 * tree's, which the runner admits by identity and no other. `-u` is `clone`'s `--upload-pack`,
 * and no file spells it. */
const GIT_CONFIG_FILES = new Set(
  ["src/shared/node/git-diff.ts", "src/main/git/runner.ts"].map((path) => join(ROOT, path)),
);

/** Every `.ts`/`.tsx` under `dir`, tests excluded. */
function sourceFiles(dir: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      found.push(...sourceFiles(path));
    } else if (/\.tsx?$/u.test(entry.name) && !/\.test\.tsx?$/u.test(entry.name)) {
      found.push(path);
    }
  }
  return found;
}

// --- 0. what a file imports, resolved the way the compiler resolves it ----------------------

/** The node project's compiler options: what decides which file a specifier names. Every rule
 * below that reasons about an import goes through `resolveSpecifier`, so a spelling the compiler
 * or the bundler accepts — `./x.js` for `./x.ts`, a directory's `index`, a path in another case on
 * a case-insensitive disk — names the same file it would, and one that names no file is itself a
 * violation rather than an import no rule recognises. */
const COMPILER_OPTIONS: ts.CompilerOptions =
  ts.getParsedCommandLineOfConfigFile(join(ROOT, "tsconfig.node.json"), undefined, {
    ...ts.sys,
    onUnRecoverableConfigFileDiagnostic: () => {},
  })?.options ?? {};
const RESOLUTION_CACHE = ts.createModuleResolutionCache(ROOT, (name) => name, COMPILER_OPTIONS);

/** The one query a relative specifier may carry: electron-vite's `?asset`, which makes a file's
 * path, never code — and only of a file that is not code. */
const ASSET_QUERY = "?asset";
const CODE_EXTENSIONS = new Set([".ts", ".tsx", ".mts", ".cts", ".js", ".mjs", ".cjs", ".jsx"]);

type ModuleTarget =
  | { readonly kind: "builtin"; readonly name: string }
  | { readonly kind: "file"; readonly path: string }
  | { readonly kind: "package"; readonly name: string }
  | { readonly kind: "asset" }
  | { readonly kind: "unresolved" };

/** The package a bare specifier is of: `zod`, `@pierre/diffs`. */
function packageNameOf(specifier: string): string {
  const parts = specifier.split("/");
  return (specifier.startsWith("@") ? parts.slice(0, 2) : parts.slice(0, 1)).join("/");
}

/** What `specifier`, imported from `file`, names. A file's path is its real path — the case and
 * the links the disk has — so two spellings of one module are one key. */
function resolveSpecifier(specifier: string, file: string): ModuleTarget {
  if (isBuiltin(specifier)) {
    return { kind: "builtin", name: specifier.replace(/^node:/u, "") };
  }
  const relativeOrAbsolute = /^[./]/u.test(specifier);
  if (relativeOrAbsolute && specifier.endsWith(ASSET_QUERY)) {
    const asset = join(dirname(file), specifier.slice(0, -ASSET_QUERY.length));
    return existsSync(asset) && !CODE_EXTENSIONS.has(extname(asset))
      ? { kind: "asset" }
      : { kind: "unresolved" };
  }
  const resolved = ts.resolveModuleName(
    specifier,
    file,
    COMPILER_OPTIONS,
    ts.sys,
    RESOLUTION_CACHE,
  ).resolvedModule;
  if (resolved !== undefined && resolved.isExternalLibraryImport !== true) {
    return { kind: "file", path: realpathSync.native(resolved.resolvedFileName) };
  }
  return relativeOrAbsolute
    ? { kind: "unresolved" }
    : { kind: "package", name: packageNameOf(specifier) };
}

/** One way a file reaches a module by a name it spells: what it takes (`*` for a namespace, a
 * re-export of everything, a dynamic import or a `require`), and whether only types are taken.
 * `how` says which form, because the spawning files may reach `child_process` by one only. */
type ModuleReference = {
  readonly specifier: string;
  readonly names: readonly string[];
  readonly typeOnly: boolean;
  readonly how: "import" | "export" | "importEquals" | "call";
};

/** Every module a source names: `import`, `export … from`, `import x = require()`, `import()`,
 * `require()` and `x.require()` with a string. A computed name is `computedLoader`'s. */
function moduleReferencesIn(source: ts.SourceFile): ModuleReference[] {
  const found: ModuleReference[] = [];
  const literalOf = (node: ts.Node | undefined): string | null =>
    node !== undefined && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node))
      ? node.text
      : null;
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const clause = node.importClause;
      const names: string[] = [];
      if (clause?.name !== undefined) {
        names.push("default");
      }
      const bindings = clause?.namedBindings;
      if (bindings !== undefined && ts.isNamespaceImport(bindings)) {
        names.push("*");
      } else if (bindings !== undefined) {
        names.push(
          ...bindings.elements
            .filter((element) => !element.isTypeOnly)
            .map((element) => (element.propertyName ?? element.name).text),
        );
      }
      const typeOnly =
        clause !== undefined &&
        (clause.isTypeOnly ||
          (names.length === 0 &&
            bindings !== undefined &&
            ts.isNamedImports(bindings) &&
            bindings.elements.length > 0));
      found.push({ specifier: node.moduleSpecifier.text, names, typeOnly, how: "import" });
    } else if (
      ts.isExportDeclaration(node) &&
      node.moduleSpecifier !== undefined &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      const clause = node.exportClause;
      const names =
        clause !== undefined && ts.isNamedExports(clause)
          ? clause.elements
              .filter((element) => !element.isTypeOnly)
              .map((element) => (element.propertyName ?? element.name).text)
          : ["*"];
      const typeOnly = node.isTypeOnly || names.length === 0;
      found.push({ specifier: node.moduleSpecifier.text, names, typeOnly, how: "export" });
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference)
    ) {
      const specifier = literalOf(node.moduleReference.expression);
      if (specifier !== null) {
        found.push({ specifier, names: ["*"], typeOnly: node.isTypeOnly, how: "importEquals" });
      }
    } else if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === "require") ||
        (ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === "require"))
    ) {
      const specifier = literalOf(node.arguments[0]);
      if (specifier !== null) {
        found.push({ specifier, names: ["*"], typeOnly: false, how: "call" });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

/** The node builtins non-test code under `src/main`, `src/preload` and `src/shared` may take
 * values from — an allow-list, so a new one is a decision someone writes down here. Not on it:
 * the network (`http`, `https`, `http2`, `net`, `tls`, `dgram`, `dns`), and the modules that load
 * or run code by a name the source does not spell (`module`, `vm`, `worker_threads`, `cluster`,
 * `inspector`, `repl`). */
const ALLOWED_BUILTINS: ReadonlyMap<string, string> = new Map([
  ["fs", "the stores, progress, the crash log, the CLI installer's staging"],
  ["fs/promises", "reading files at a ref and the worktrees' bookkeeping"],
  ["path", "every path main builds"],
  ["os", "the home and temp directories, and the reader's login shell (`userInfo`)"],
  ["crypto", "`randomUUID` for ids, `createHash` for digests"],
  ["url", "`fileURLToPath` / `pathToFileURL`: file paths, never a request"],
  ["util", "`inspect`, for the crash log's text of a thrown value"],
  ["child_process", "spawning — and only in the files `SPAWN_SHAPES` names, held to its shapes"],
]);

/** The packages non-test code here may take values from, each with what it is for. */
const ALLOWED_PACKAGES: ReadonlyMap<string, string> = new Map([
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
    "a zipped review, inflated and written in memory by `shared/node/review-store/zip.ts` " +
      "(`fflate/browser`: no `worker_threads`); bytes in, bytes out, no I/O",
  ],
]);

/** Files under `src/main` that only tests import (`RESTRICTED_MODULES` gives them no product
 * importer), which may take `vitest` for its mocks. */
const TEST_SUPPORT_FILES: ReadonlySet<string> = new Set(
  ["src/main/github/fixtures.ts", "src/main/github/gh-fixture.ts"].map((path) => join(ROOT, path)),
);

/** Node's ways onto the network, by module. */
/** The Electron values main and preload may import, each with what for. Not on it: `session`
 * and `protocol`, which can watch, redirect or answer every request `net` makes (a
 * `webRequest` listener sees the `Authorization` header); `netLog`, which can write headers to
 * disk; `webContents` as a module, `utilityProcess`, `crashReporter`, and the rest. */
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
/** Modules that load code by a name the source does not spell, or run code outside the
 * process's module graph. */
const LOADER_BUILTINS = new Set(["module", "vm", "worker_threads", "cluster", "inspector", "repl"]);

/** What a file's imports do, each resolved:
 *
 *   - `unresolvedImport`: a relative specifier that names no file (or an `?asset` of code).
 *   - `childProcess`: `child_process` for more than its types, however it is reached.
 *   - `networkModule`: a builtin of `NETWORK_BUILTINS`, or `undici`, whatever is taken.
 *   - `loader`: a builtin of `LOADER_BUILTINS`, whatever is taken.
 *   - `electronNet`: Electron's `net`; `electronWhole`: Electron taken whole (a namespace, a
 *     default, `require`), which would reach `net` by a property no rule reads.
 *   - `electronExport`: a value from Electron off `ELECTRON_EXPORTS` — `session`, `protocol`,
 *     `netLog`, `webContents` and the rest, which reach or rewrite the requests `net` makes.
 *   - `builtinImport` / `packageImport`: values from a builtin or a package off the allow-lists. */
function importShapesIn(text: string, file = join(ROOT, "sample.ts")): string[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const found = new Set<string>();
  for (const reference of moduleReferencesIn(source)) {
    const target = resolveSpecifier(reference.specifier, file);
    const runtime = !reference.typeOnly;
    switch (target.kind) {
      case "unresolved":
        found.add("unresolvedImport");
        break;
      case "builtin":
        if (target.name === "child_process" && runtime) {
          found.add("childProcess");
        }
        if (NETWORK_BUILTINS.has(target.name)) {
          found.add("networkModule");
        }
        if (LOADER_BUILTINS.has(target.name)) {
          found.add("loader");
        }
        if (runtime && !ALLOWED_BUILTINS.has(target.name)) {
          found.add("builtinImport");
        }
        break;
      case "package":
        if (target.name === "undici") {
          found.add("networkModule");
        }
        if (target.name === "electron" && runtime) {
          if (reference.names.includes("net")) {
            found.add("electronNet");
          }
          if (reference.names.some((name) => name === "*" || name === "default")) {
            found.add("electronWhole");
          }
          if (
            reference.names.some(
              (name) => name !== "*" && name !== "default" && !ELECTRON_EXPORTS.has(name),
            )
          ) {
            found.add("electronExport");
          }
        }
        if (
          runtime &&
          !ALLOWED_PACKAGES.has(target.name) &&
          !(TEST_SUPPORT_FILES.has(file) && target.name === "vitest")
        ) {
          found.add("packageImport");
        }
        break;
      case "file":
      case "asset":
        break;
      default:
        return assertNever(target);
    }
  }
  return [...found].toSorted();
}

// --- 1. the words -------------------------------------------------------------------------

const FORBIDDEN: Readonly<Record<string, RegExp>> = {
  submitMutation: /submitPullRequestReview/iu,
  // A quoted `"event":` key in any text; the unquoted forms are read off the AST below
  // (`requestShapesIn`), where a parameter `event: IpcEventName` is told apart from a key.
  eventField: /["']event["']\s*:/iu,
  eventValue: /\b(?:APPROVE|REQUEST_CHANGES|COMMENT)\b/u,
  eventsPath: /\/events\b/u,
};

function forbiddenIn(text: string): string[] {
  return Object.entries(FORBIDDEN)
    .filter(([, pattern]) => pattern.test(text))
    .map(([name]) => name);
}

/** `SUBMIT_AS` exactly as `graphql-documents.ts` holds it: GitHub's value for each of the three
 * ways the reader can submit, and no fourth (`DISMISS` is GitHub's too). */
const SUBMIT_AS_TEXT = `export const SUBMIT_AS = {
  comment: "COMMENT",
  approve: "APPROVE",
  requestChanges: "REQUEST_CHANGES",
} as const;`;

/** A source text as the rules read it: `graphql-documents.ts` without the two texts allowed to
 * spell a submit, the `SUBMIT_REVIEW` document and `SUBMIT_AS`, so the same words anywhere else
 * in that file are still found; any other file as it is. */
function withoutSubmit(text: string, path: string): string {
  return path === DOCUMENTS_FILE
    ? text.replace(GRAPHQL.SUBMIT_REVIEW, "").replace(SUBMIT_AS_TEXT, "")
    : text;
}

// --- 2. the one way to write --------------------------------------------------------------

/** What a source text does that only `client.ts` (and, for `net.request`, `index.ts`) may: build
 * a request with a body, reach the network another way, or carry a GraphQL operation — and the
 * evasions of those rules a review found:
 *
 *   - `bearerAccess`: reading a property, element or binding named `bearer` anywhere. A token
 *     auth no longer has one — it carries an opaque handle that only `client.ts` can turn into
 *     the token (`tokenAuth`, `SEALED`) — so this stays only to keep the old way from coming
 *     back; what holds the token now is the handle, and the runtime walk in
 *     `credentials.test.ts` that finds nothing on any value the vault or the connection hands out.
 *   - `networkGlobal` / `globalObject`: `fetch`, `XMLHttpRequest`, `WebSocket` or `EventSource`
 *     by any spelling, and the global object read at all — `network-globals.ts` deletes the four
 *     before anything in main runs, and is the one file allowed to name the global object.
 *   - `launderedDocument`: a type assertion to `GraphqlDocument`, `never` or `any` anywhere under
 *     `src/main/github/` — how a concatenated or templated string, which no literal rule can read,
 *     would get past the document type — and any assertion at all inside a `.graphql(` call.
 *   - `networkModule` / `electronNet`: importing `http`, `https`, `net`, `tls`… anywhere, or
 *     Electron's `net` anywhere but `index.ts`.
 *   - `fetchCall`: `fetch(…)`, or `x.fetch(…)` on any object.
 *   - `intrinsicPatch`: a write to a member of a global or of an import (`WeakMap.prototype.get
 *     = …`, `Object.entries = …`, `Object.assign(net, …)`), and `Reflect`, `Proxy`, `prototype`,
 *     `__proto__` or a descriptor or prototype method by any spelling — how a module could watch
 *     the token go through `client.ts`'s lookup, or a built-in it calls, from outside.
 *   - `sessionHook`: Electron's `webRequest`, a proxy or certificate override, `netLog`, a new
 *     command-line switch, the debugger, or a `certificate-error` handler — each would see or
 *     redirect the header `net` sends, by an export `ELECTRON_EXPORTS` allows. */
function requestShapesIn(text: string, file = "sample.ts"): string[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const found = new Set<string>();
  const inGitHubDir = file.startsWith(`${GITHUB_DIR}/`);
  const isAssertion = (node: ts.Node): node is ts.AsExpression | ts.TypeAssertion =>
    ts.isAsExpression(node) || ts.isTypeAssertionExpression(node);
  const containsAssertion = (node: ts.Node): boolean =>
    isAssertion(node) || (ts.forEachChild(node, containsAssertion) ?? false);
  const allowedEscapes = ALLOWED_TYPE_ESCAPES.get(file) ?? new Set<string>();
  const literalOf = (node: ts.Node | undefined): string | null =>
    node !== undefined && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node))
      ? node.text
      : null;
  const visit = (node: ts.Node): void => {
    if (isAssertion(node)) {
      const type = node.type.getText(source);
      if (type !== "const") {
        if (LAUNDERING_TYPES.has(type)) {
          found.add("launderedDocument");
        }
        if (type === "GhCall") {
          found.add("mintedCall");
        }
        if (inGitHubDir && !allowedEscapes.has(`as ${type}`)) {
          found.add("typeEscape");
        }
      }
    }
    if (inGitHubDir && ts.isTypePredicateNode(node) && !allowedEscapes.has(node.getText(source))) {
      found.add("typeEscape");
    }
    // Loading code by a name no rule can read.
    if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        node.expression.getText(source) === "require" ||
        (ts.isPropertyAccessExpression(node.expression) &&
          node.expression.name.text === "require")) &&
      literalOf(node.arguments[0]) === null
    ) {
      found.add("computedLoader");
    }
    if (
      (ts.isIdentifier(node) && LOADER_NAMES.has(node.text)) ||
      (ts.isPropertyAccessExpression(node) && LOADER_PROPERTIES.has(node.name.text)) ||
      ((ts.isNewExpression(node) || ts.isCallExpression(node)) &&
        node.expression.getText(source) === "Function")
    ) {
      found.add("loader");
    }
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier !== undefined &&
      ts.isStringLiteral(node.moduleSpecifier) &&
      LOADER_MODULES.has(node.moduleSpecifier.text)
    ) {
      found.add("loader");
    }
    // `process.env.X = …`, `process.env["X"] = …`, `delete process.env.X`, `Object.assign(process.env, …)`.
    const isProcessEnv = (target: ts.Node): boolean =>
      /^process\.env\b/u.test(target.getText(source));
    if (
      (ts.isBinaryExpression(node) &&
        node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
        node.operatorToken.kind <= ts.SyntaxKind.LastAssignment &&
        isProcessEnv(node.left)) ||
      (ts.isDeleteExpression(node) && isProcessEnv(node.expression)) ||
      (ts.isCallExpression(node) &&
        node.expression.getText(source) === "Object.assign" &&
        node.arguments[0] !== undefined &&
        isProcessEnv(node.arguments[0]))
    ) {
      found.add("processEnvWrite");
    }
    const piece =
      ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node)
        ? node.text
        : null;
    // A string, or a name — `{ GIT_CONFIG_PARAMETERS: … }` is an env entry spelled as a key.
    if (
      (piece !== null &&
        (GIT_PROGRAM_TEXT.test(piece) ||
          piece.trim() === "-u" ||
          (piece.trim() === "-c" && !GIT_CONFIG_FILES.has(file)))) ||
      (ts.isIdentifier(node) && GIT_PROGRAM_TEXT.test(node.text))
    ) {
      found.add("gitRunsAProgram");
    }
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === "graphql" &&
      node.arguments.some((argument) => containsAssertion(argument))
    ) {
      found.add("launderedDocument");
    }
    if (
      (ts.isPropertyAccessExpression(node) && node.name.text === "bearer") ||
      (ts.isElementAccessExpression(node) &&
        ts.isStringLiteralLike(node.argumentExpression) &&
        node.argumentExpression.text === "bearer") ||
      (ts.isBindingElement(node) &&
        (node.propertyName ?? node.name).getText(source).replaceAll(/["']/gu, "") === "bearer")
    ) {
      found.add("bearerAccess");
    }
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const from = node.moduleSpecifier.text;
      if (NETWORK_MODULES.has(from)) {
        found.add("networkModule");
      }
      const named = node.importClause?.namedBindings;
      if (
        from === "electron" &&
        named !== undefined &&
        ts.isNamedImports(named) &&
        named.elements.some(
          (element) => (element.propertyName ?? element.name).getText(source) === "net",
        )
      ) {
        found.add("electronNet");
      }
    }
    if (
      ts.isCallExpression(node) &&
      node.expression.getText(source) === "require" &&
      node.arguments[0] !== undefined &&
      ts.isStringLiteral(node.arguments[0]) &&
      NETWORK_MODULES.has(node.arguments[0].text)
    ) {
      found.add("networkModule");
    }
    if (
      ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node)
    ) {
      // A whole string that is the method — not the first word of a sentence in a template.
      if (
        (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) &&
        /^post$/iu.test(node.text.trim())
      ) {
        found.add("postMethod");
      }
      if (/\bmutation\b/iu.test(node.text)) {
        found.add("graphqlMutation");
      }
      if (/\bevent\s*:/iu.test(node.text)) {
        found.add("eventInString");
      }
    }
    if (ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)) {
      const name = node.name.getText(source).replaceAll(/["']/gu, "");
      if (name === "json") {
        found.add("jsonBody");
      }
      if (name.toLowerCase() === "event") {
        found.add("eventKey");
      }
    }
    if (ts.isPropertyAccessExpression(node)) {
      const target = node.getText(source);
      if (/^net\.(?:request|fetch)$/u.test(target)) {
        found.add("netRequest");
      }
    }
    if (
      ts.isCallExpression(node) &&
      (node.expression.getText(source) === "fetch" ||
        (ts.isPropertyAccessExpression(node.expression) &&
          node.expression.name.text === "fetch" &&
          node.expression.expression.getText(source) !== "net"))
    ) {
      found.add("fetchCall");
    }
    // The network by a global, by any spelling a reflection could use: the name itself, as an
    // identifier, a property (`x.fetch`, `x["fetch"]`), a key or a binding.
    if (
      (ts.isIdentifier(node) && NETWORK_GLOBALS.has(node.text)) ||
      (ts.isElementAccessExpression(node) &&
        ts.isStringLiteralLike(node.argumentExpression) &&
        NETWORK_GLOBALS.has(node.argumentExpression.text))
    ) {
      found.add("networkGlobal");
    }
    // The global object, which holds every global by a computed name: `globalThis` and `global`
    // wherever they are read, and `window` and `self` in a file that declares no name of its own
    // so spelled (main's `window: BrowserWindow` parameters are not the global).
    if (
      ts.isIdentifier(node) &&
      !isPropertyName(node) &&
      !(ts.isModuleDeclaration(node.parent) && node.parent.name === node) &&
      (GLOBAL_OBJECTS.has(node.text) ||
        (BROWSER_GLOBAL_OBJECTS.has(node.text) && !declaredNames.has(node.text)))
    ) {
      found.add("globalObject");
    }
    // The shared built-ins patched or reflected on: a write to anything a global or an import
    // names (`WeakMap.prototype.get = …`, `Object.entries = …`, `net.request = …`), and the ways
    // to reach or rewrite a prototype or a property descriptor by any spelling — so a module
    // cannot watch the token pass through `client.ts`'s lookup, or a header pass through a
    // built-in method, from outside.
    if (
      (ts.isIdentifier(node) && !isPropertyName(node) && INTRINSIC_NAMES.has(node.text)) ||
      (ts.isPropertyAccessExpression(node) && INTRINSIC_PROPERTIES.has(node.name.text)) ||
      (ts.isElementAccessExpression(node) &&
        ts.isStringLiteralLike(node.argumentExpression) &&
        INTRINSIC_PROPERTIES.has(node.argumentExpression.text)) ||
      ((ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)) &&
        node.name.getText(source).replaceAll(/["']/gu, "") === "__proto__")
    ) {
      found.add("intrinsicPatch");
    }
    const written =
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
      node.operatorToken.kind <= ts.SyntaxKind.LastAssignment
        ? node.left
        : ts.isDeleteExpression(node)
          ? node.expression
          : (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
              (node.operator === ts.SyntaxKind.PlusPlusToken ||
                node.operator === ts.SyntaxKind.MinusMinusToken)
            ? node.operand
            : ts.isCallExpression(node) && node.expression.getText(source) === "Object.assign"
              ? node.arguments[0]
              : undefined;
    // A global's member by a computed name — `process[name]` — is any of its members, the ones
    // the rules above refuse by name among them.
    if (
      ts.isElementAccessExpression(node) &&
      ts.isIdentifier(unwrapped(node.expression)) &&
      GLOBAL_NAMES.has(unwrapped(node.expression).getText(source)) &&
      !ts.isStringLiteralLike(node.argumentExpression) &&
      !ts.isNumericLiteral(node.argumentExpression)
    ) {
      found.add("intrinsicPatch");
    }
    if (
      written !== undefined &&
      sharedRoot(written) &&
      !SHARED_WRITES.has(written.getText(source))
    ) {
      found.add("intrinsicPatch");
    }
    // Electron's ways to watch, redirect or record the requests `net` makes, or to trust a
    // certificate it would refuse, reached through an allowed export (`win.webContents.session`).
    if (
      (ts.isPropertyAccessExpression(node) &&
        SESSION_HOOKS.has(node.name.text) &&
        !SESSION_READS.has(node.getText(source))) ||
      (ts.isBindingElement(node) &&
        SESSION_HOOKS.has(
          (node.propertyName ?? node.name).getText(source).replaceAll(/["']/gu, ""),
        ) &&
        !SESSION_READS.has(destructuredFrom(node, source))) ||
      (ts.isElementAccessExpression(node) &&
        ts.isStringLiteralLike(node.argumentExpression) &&
        SESSION_HOOKS.has(node.argumentExpression.text)) ||
      (ts.isStringLiteralLike(node) && SESSION_EVENTS.has(node.text))
    ) {
      found.add("sessionHook");
    }
    // A function's `constructor` is `Function` (or its async twin), which runs a string.
    if (
      (ts.isPropertyAccessExpression(node) && node.name.text === "constructor") ||
      (ts.isElementAccessExpression(node) &&
        ts.isStringLiteralLike(node.argumentExpression) &&
        node.argumentExpression.text === "constructor")
    ) {
      found.add("loader");
    }
    ts.forEachChild(node, visit);
  };
  /** Whether a written target is a member of something every module shares — a global or a
   * module's export — rather than of a value this file made. `Object.assign(target, …)` counts as
   * a write to `target`, and to `target` itself when it is such a name. */
  const sharedRoot = (target: ts.Node): boolean => {
    let root: ts.Node = target;
    let member = false;
    while (
      ts.isPropertyAccessExpression(root) ||
      ts.isElementAccessExpression(root) ||
      ts.isNonNullExpression(root) ||
      ts.isParenthesizedExpression(root)
    ) {
      member ||= ts.isPropertyAccessExpression(root) || ts.isElementAccessExpression(root);
      root = root.expression;
    }
    const isAssignTarget =
      ts.isCallExpression(target.parent) && target.parent.arguments[0] === target;
    return (
      (member || isAssignTarget) &&
      ts.isIdentifier(root) &&
      (importedNames.has(root.text) || GLOBAL_NAMES.has(root.text))
    );
  };
  const importedNames = new Set<string>();
  const declaredNames = new Set<string>();
  const collectDeclared = (node: ts.Node): void => {
    if (
      (ts.isImportSpecifier(node) || ts.isImportClause(node) || ts.isNamespaceImport(node)) &&
      node.name !== undefined
    ) {
      importedNames.add(node.name.text);
    }
    if (
      (ts.isVariableDeclaration(node) ||
        ts.isParameter(node) ||
        ts.isBindingElement(node) ||
        ts.isFunctionDeclaration(node) ||
        ts.isImportSpecifier(node) ||
        ts.isImportClause(node)) &&
      node.name !== undefined &&
      ts.isIdentifier(node.name)
    ) {
      declaredNames.add(node.name.text);
    }
    ts.forEachChild(node, collectDeclared);
  };
  collectDeclared(source);
  visit(source);
  for (const shape of importShapesIn(text, file)) {
    if (
      ["networkModule", "electronNet", "electronWhole", "electronExport", "loader"].includes(shape)
    ) {
      found.add(shape);
    }
  }
  return [...found].toSorted();
}

/** An expression with its parentheses, type assertions, `satisfies` and `!` taken off: what
 * `(process as unknown as Record<string, unknown>)[name]` reads a member of. */
function unwrapped(node: ts.Expression): ts.Expression {
  return ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isTypeAssertionExpression(node) ||
    ts.isSatisfiesExpression(node) ||
    ts.isNonNullExpression(node)
    ? unwrapped(node.expression)
    : node;
}

/** Every global this runtime has, by name: a write to a member of one is a patch every module
 * sees. Read off the running global object, so a name a later Node adds is in it without an edit. */
const GLOBAL_NAMES: ReadonlySet<string> = new Set([
  ...Object.getOwnPropertyNames(globalThis),
  "process",
  "Buffer",
]);
/** Members through which a session's requests are watched, redirected, recorded or trusted. */
const SESSION_HOOKS = new Set([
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
  // A `WebContents`' session is the default one, whose `protocol` handlers and `webRequest`
  // listeners see what `net` sends; reached by name it is refused, but for `SESSION_READS`.
  "session",
]);
/** Reads of a member named `session` that are the review store's sessions, not Electron's — as
 * `object.session`, a destructuring included. */
const SESSION_READS: ReadonlyMap<string, string> = new Map([
  ["relocated.session", "`review/handlers.ts`: a relocated review's session"],
  ["result.session", "`review/handlers.ts`: an opened review's session"],
  ["review.session", "`github/posting.ts`: the review a post is of"],
  ["again.review.session", "`github/posting.ts`: the same, read again before a write"],
]);

/** `object.name` for a `{ name } = object` binding, else the binding alone. */
function destructuredFrom(node: ts.BindingElement, source: ts.SourceFile): string {
  const name = (node.propertyName ?? node.name).getText(source);
  const declaration = node.parent.parent;
  return ts.isVariableDeclaration(declaration) && declaration.initializer !== undefined
    ? `${declaration.initializer.getText(source)}.${name}`
    : name;
}
/** App events whose handler can trust a certificate Chromium refused, or answer a TLS client
 * certificate request. */
const SESSION_EVENTS = new Set(["certificate-error", "select-client-certificate"]);
/** Writes to an import's member that are an API, not a patch, each with what it is for. */
const SHARED_WRITES: ReadonlyMap<string, string> = new Map([
  // Electron's documented setter for the app's light or dark appearance (`theme.ts`).
  ["nativeTheme.themeSource", "the window's appearance follows the reader's theme"],
]);
/** The names that reach a prototype, a descriptor or every object's behaviour by themselves. */
const INTRINSIC_NAMES = new Set(["Reflect", "Proxy"]);
/** The members that read or rewrite a prototype or a property descriptor. */
const INTRINSIC_PROPERTIES = new Set([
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

/** The request-shape findings a file is allowed. */
function allowedShapes(path: string): ReadonlySet<string> {
  if (path === CLIENT_FILE) {
    // The one POST (`"POST"`) and `GITHUB_ACCEPT.json` (the media table's key). No file reads a
    // `bearer` any more: a token auth carries a handle only `client.ts` can look up.
    return new Set(["postMethod", "jsonBody"]);
  }
  if (path === GH_CALL_FILE) {
    // `gh api --method POST`, the one POST through gh, of a body `client.ts` built; and the one
    // place a gh call is minted.
    return new Set(["postMethod", "mintedCall"]);
  }
  if (path === DOCUMENTS_FILE) {
    return new Set(["graphqlMutation"]);
  }
  if (path === NETWORK_GLOBALS_FILE) {
    // The one file that names the global object: to delete the network globals from it, with
    // `Reflect.deleteProperty`.
    return new Set(["globalObject", "intrinsicPatch"]);
  }
  return new Set();
}

/** Files TypeScript does not parse but a bundler would still take — a `.json` document imported
 * as data, an `.mjs` module — under `src/main` and `src/shared`. Read as text. */
function dataFiles(dir: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      found.push(...dataFiles(path));
    } else if (/\.(?:js|mjs|cjs|json)$/u.test(entry.name)) {
      found.push(path);
    }
  }
  return found;
}

/** What a data or plain-JavaScript file may not hold: a GraphQL operation, an `event` key, or any
 * of the words. */
function dataViolations(text: string): string[] {
  return [
    ...forbiddenIn(text),
    ...(/\bmutation\b/iu.test(text) ? ["graphqlMutation"] : []),
    ...(/["']?\bevent["']?\s*:/iu.test(text) ? ["eventKey"] : []),
  ];
}

// --- 3. the documents: pinned, plain, and read by their structure ---------------------------

/** Every document by name, and the SHA-256 of its text as `graphql-documents.ts` exports it at run
 * time: the bytes `client.ts` and gh send, whatever the source spelling. A new document, a removed
 * one or one changed byte fails here until its pin is edited, and editing a pin is the moment to
 * read the document as GitHub will. The rules below read it too, but none of them is GitHub's
 * parser. */
const PINNED_DOCUMENTS: Readonly<Record<string, string>> = {
  PENDING_REVIEW: "ac39efdddfc1e114b028f7f4ac121804c2d29aca0468429510935671ce74d5e1",
  START_PENDING_REVIEW: "0c7ac74b6724a8c45a7396b560d401189c9552040fd3eda9d51c8956c47fdbd7",
  ADD_PENDING_THREAD: "eaa3fb42aff17b10f4a4328b24525ecc72eed93693b2ea40064f30c7575a2b36",
  COMMENT_STATE: "d6a883686a0b0195db23e21a4578d35b5143a3dd3e364211bb274fb19e8fcbb2",
  DELETE_PENDING_COMMENT: "3170412ed832cda62664e63d5afc1ae073ae0f494868b92344d46e4d71fbd930",
  SUBMIT_REVIEW: "aea17e2c888709623fe23a0bf398908bd37ea8845de40fd5bd8f8da80416be21",
  POSTED_REVIEWS: "35c29c1a27bde001995dd347088cba3c727a5cf05983515889e4fa66dbf6f5ba",
  PULL_REQUEST_ACTIVITY: "f27f7721aadb88dde18fd99e75e331d49c989e21255844a80fe4fae5bf60bd57",
  REVIEW_QUEUE: "224c254d9fc3ec7fdb2f2883dc030e9dc40780bdee8d1f838c2485bc797ea360",
  PULL_REQUEST_CONVERSATION: "32a0443fbc52cd85a45a1f2d730f3933e580371255381d8de57cb308cf914bba",
};

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

/** How a set of documents differs from the pins: a name with no pin, a pin with no document, a
 * document whose text is not the pinned one. */
function pinViolations(documents: Readonly<Record<string, string>>): string[] {
  const problems: string[] = [];
  for (const [name, text] of Object.entries(documents)) {
    const pinned = PINNED_DOCUMENTS[name];
    if (pinned === undefined) {
      problems.push(`pin:new ${name}`);
    } else if (sha256(text) !== pinned) {
      problems.push(`pin:changed ${name}`);
    }
  }
  for (const name of Object.keys(PINNED_DOCUMENTS)) {
    if (!Object.hasOwn(documents, name)) {
      problems.push(`pin:missing ${name}`);
    }
  }
  return problems;
}

/** Any character a document may not hold. Allowed, each for a reason: letters, digits and `_`
 * (names and numbers); a space and a newline (layout, which GraphQL skips; a tab or a carriage
 * return buys nothing); `,` (skipped too, between arguments and variables); `{` `}` (selection
 * sets and input objects); `(` `)` (arguments and variable definitions); `:` (an argument, an
 * input key, a variable's type, an alias); `$` (a variable); `!` (a non-null type); `[` `]` (a list
 * type, and `states: [PENDING]`); `.` (only as `...`, an inline fragment `... on Type`). Not `#`,
 * which starts a comment GitHub skips and a person reading the text may not; not `"`, which
 * starts a string or a block string that can hold any of the others; not `=` (a variable
 * default), `@` (a directive), `|`, `&` or `-`, which no document needs. */
const NOT_PLAIN = /[^\w \n,{}():$![\].]/gu;

/** Why a document is not plain GraphQL: a character outside the set above, or the word
 * `fragment`, which only a fragment definition needs. */
function plainViolations(document: string): string[] {
  const characters = new Set(document.match(NOT_PLAIN) ?? []);
  return [
    ...[...characters].map((character) => `plain:${JSON.stringify(character)}`),
    ...(/\bfragment\b/u.test(document) ? ["plain:fragment"] : []),
  ];
}

type GraphqlToken = { readonly kind: "name" | "punctuator" | "literal"; readonly text: string };

/** What GraphQL's lexical grammar skips: whitespace, commas, a byte-order mark, and a `#` comment
 * to the end of its line. Skipped here as GitHub's parser skips it, so a `# {` is not a brace. */
const IGNORED = /(?:[\uFEFF\t \n\r,]|#[^\n\r]*)+/uy;

/** GraphQL's tokens, in the order they are tried: a block string and a string whole, escapes
 * included, so a brace inside one is not a brace; a number; a name; a punctuator. */
const TOKENS: readonly (readonly [GraphqlToken["kind"], RegExp])[] = [
  ["literal", /"""(?:\\"""|(?!""")[\s\S])*"""/uy],
  ["literal", /"(?:[^"\\\n\r]|\\(?:["\\/bfnrt]|u[\dA-Fa-f]{4}))*"/uy],
  ["literal", /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[Ee][+-]?\d+)?(?![\w.])/uy],
  ["name", /[A-Z_a-z]\w*/uy],
  ["punctuator", /\.\.\.|[!$&():=@[\]{|}]/uy],
];

/** A document the reader below cannot read: the reason, never a skip. */
class UnreadableDocument extends Error {}

/** The token that starts at `index`, by the first pattern in `TOKENS` that matches there. */
function tokenAt(document: string, index: number): GraphqlToken | null {
  for (const [kind, pattern] of TOKENS) {
    pattern.lastIndex = index;
    const match = pattern.exec(document);
    if (match !== null) {
      return { kind, text: match[0] };
    }
  }
  return null;
}

function graphqlTokens(document: string): GraphqlToken[] {
  const tokens: GraphqlToken[] = [];
  let index = 0;
  while (index < document.length) {
    IGNORED.lastIndex = index;
    if (IGNORED.test(document)) {
      index = IGNORED.lastIndex;
      continue;
    }
    const token = tokenAt(document, index);
    if (token === null) {
      throw new UnreadableDocument(`the character ${JSON.stringify(document[index])}`);
    }
    tokens.push(token);
    index += token.text.length;
  }
  return tokens;
}

type GraphqlValue =
  | { readonly kind: "variable"; readonly name: string }
  | { readonly kind: "enum"; readonly name: string }
  | { readonly kind: "literal"; readonly text: string }
  | { readonly kind: "list"; readonly items: readonly GraphqlValue[] }
  | { readonly kind: "object"; readonly fields: readonly GraphqlArgument[] };
type GraphqlArgument = { readonly name: string; readonly value: GraphqlValue };
type GraphqlField = {
  readonly kind: "field";
  readonly alias: string | null;
  readonly name: string;
  readonly arguments: readonly GraphqlArgument[];
  readonly selections: readonly GraphqlSelection[];
};
type GraphqlSelection =
  | GraphqlField
  | {
      readonly kind: "inlineFragment";
      readonly on: string;
      readonly selections: readonly GraphqlSelection[];
    }
  | { readonly kind: "fragmentSpread"; readonly name: string };
type GraphqlVariable = { readonly name: string; readonly defaultValue: GraphqlValue | null };
type GraphqlOperation = {
  readonly operation: "query" | "mutation";
  readonly variables: readonly GraphqlVariable[];
  readonly selections: readonly GraphqlSelection[];
};
type GraphqlCursor = { readonly tokens: readonly GraphqlToken[]; at: number };

function peekToken(cursor: GraphqlCursor): GraphqlToken | undefined {
  return cursor.tokens[cursor.at];
}

function nextToken(cursor: GraphqlCursor): GraphqlToken {
  const token = peekToken(cursor);
  if (token === undefined) {
    throw new UnreadableDocument("an end before the document closes");
  }
  cursor.at += 1;
  return token;
}

function acceptPunctuator(cursor: GraphqlCursor, text: string): boolean {
  const token = peekToken(cursor);
  if (token?.kind !== "punctuator" || token.text !== text) {
    return false;
  }
  cursor.at += 1;
  return true;
}

function expectPunctuator(cursor: GraphqlCursor, text: string): void {
  if (!acceptPunctuator(cursor, text)) {
    throw new UnreadableDocument(`${JSON.stringify(peekToken(cursor)?.text)} where ${text} goes`);
  }
}

function expectName(cursor: GraphqlCursor): string {
  const token = nextToken(cursor);
  if (token.kind !== "name") {
    throw new UnreadableDocument(`${JSON.stringify(token.text)} where a name goes`);
  }
  return token.text;
}

/** Read `open`, then items until `close`. */
function readDelimited<T>(
  cursor: GraphqlCursor,
  open: string,
  close: string,
  readItem: (cursor: GraphqlCursor) => T,
): T[] {
  expectPunctuator(cursor, open);
  const items: T[] = [];
  while (!acceptPunctuator(cursor, close)) {
    items.push(readItem(cursor));
  }
  return items;
}

function readValue(cursor: GraphqlCursor): GraphqlValue {
  const token = peekToken(cursor);
  if (token?.kind === "name") {
    cursor.at += 1;
    return { kind: "enum", name: token.text };
  }
  if (token?.kind === "literal") {
    cursor.at += 1;
    return { kind: "literal", text: token.text };
  }
  if (acceptPunctuator(cursor, "$")) {
    return { kind: "variable", name: expectName(cursor) };
  }
  if (token?.text === "[") {
    return { kind: "list", items: readDelimited(cursor, "[", "]", readValue) };
  }
  if (token?.text === "{") {
    return { kind: "object", fields: readDelimited(cursor, "{", "}", readArgument) };
  }
  throw new UnreadableDocument(`${JSON.stringify(token?.text)} where a value goes`);
}

function readArgument(cursor: GraphqlCursor): GraphqlArgument {
  const name = expectName(cursor);
  expectPunctuator(cursor, ":");
  return { name, value: readValue(cursor) };
}

function readType(cursor: GraphqlCursor): void {
  if (acceptPunctuator(cursor, "[")) {
    readType(cursor);
    expectPunctuator(cursor, "]");
  } else {
    expectName(cursor);
  }
  acceptPunctuator(cursor, "!");
}

function readVariable(cursor: GraphqlCursor): GraphqlVariable {
  expectPunctuator(cursor, "$");
  const name = expectName(cursor);
  expectPunctuator(cursor, ":");
  readType(cursor);
  return { name, defaultValue: acceptPunctuator(cursor, "=") ? readValue(cursor) : null };
}

function readSelection(cursor: GraphqlCursor): GraphqlSelection {
  if (acceptPunctuator(cursor, "...")) {
    const name = expectName(cursor);
    if (name !== "on") {
      return { kind: "fragmentSpread", name };
    }
    return { kind: "inlineFragment", on: expectName(cursor), selections: readSelections(cursor) };
  }
  const first = expectName(cursor);
  const name = acceptPunctuator(cursor, ":") ? expectName(cursor) : first;
  return {
    kind: "field",
    alias: name === first ? null : first,
    name,
    arguments: peekToken(cursor)?.text === "(" ? readDelimited(cursor, "(", ")", readArgument) : [],
    selections: peekToken(cursor)?.text === "{" ? readSelections(cursor) : [],
  };
}

function readSelections(cursor: GraphqlCursor): GraphqlSelection[] {
  const selections = readDelimited(cursor, "{", "}", readSelection);
  if (selections.length === 0) {
    throw new UnreadableDocument("an empty selection set");
  }
  return selections;
}

/** A document read as one operation, by recursive descent over the tokens: `query` or `mutation`,
 * an optional name, optional variable definitions, a selection set — and then nothing. What it
 * does not know (a directive, a shorthand query, a subscription, a second definition) is
 * `UnreadableDocument`, never a skip. A fragment spread and a variable default it reads, so the
 * rules can name them. */
function readOperation(document: string): GraphqlOperation {
  const cursor: GraphqlCursor = { tokens: graphqlTokens(document), at: 0 };
  const operation = expectName(cursor);
  if (operation !== "query" && operation !== "mutation") {
    throw new UnreadableDocument(`an operation ${JSON.stringify(operation)}`);
  }
  if (peekToken(cursor)?.kind === "name") {
    cursor.at += 1;
  }
  const variables =
    peekToken(cursor)?.text === "(" ? readDelimited(cursor, "(", ")", readVariable) : [];
  const selections = readSelections(cursor);
  const after = peekToken(cursor);
  if (after !== undefined) {
    throw new UnreadableDocument(`a second definition, at ${JSON.stringify(after.text)}`);
  }
  return { operation, variables, selections };
}

/** The fields a selection set asks for at its own level: an inline fragment's fields are the
 * set's own, as GraphQL merges them. */
function levelFields(selections: readonly GraphqlSelection[]): GraphqlField[] {
  return selections.flatMap((selection) => {
    switch (selection.kind) {
      case "field":
        return [selection];
      case "inlineFragment":
        return levelFields(selection.selections);
      case "fragmentSpread":
        return [];
      default:
        return assertNever(selection);
    }
  });
}

/** Every fragment spread at any depth, by the name it spreads. */
function spreadsIn(selections: readonly GraphqlSelection[]): string[] {
  return selections.flatMap((selection) => {
    switch (selection.kind) {
      case "field":
      case "inlineFragment":
        return spreadsIn(selection.selections);
      case "fragmentSpread":
        return [selection.name];
      default:
        return assertNever(selection);
    }
  });
}

/** The top-level fields an operation asks for, aliases resolved, read from its structure. */
function topLevelFields(document: string): { operation: string; fields: string[] } {
  const read = readOperation(document);
  return { operation: read.operation, fields: levelFields(read.selections).map((f) => f.name) };
}

/** Every mutation field the documents ask for, one entry per document that asks: an allowed
 * mutation in two documents is two entries, so a second submit document is seen whatever its
 * name and whatever its pin. */
function mutationFieldsOf(documents: Readonly<Record<string, string>>): string[] {
  return Object.values(documents)
    .map((document) => topLevelFields(document))
    .filter((read) => read.operation === "mutation")
    .flatMap((read) => read.fields)
    .toSorted();
}

/** What each allowed mutation's input may hold — exactly. */
const ALLOWED_INPUTS: Readonly<Record<string, readonly string[]>> = {
  addPullRequestReview: ["pullRequestId", "commitOID"],
  addPullRequestReviewThread: [
    "pullRequestReviewId",
    "path",
    "line",
    "side",
    "startLine",
    "startSide",
    "body",
    "subjectType",
  ],
  deletePullRequestReviewComment: ["id"],
  submitPullRequestReview: ["pullRequestReviewId", "event", "body"],
};
/** The roots a query may read. `repository`, `node` and `nodes` reach a pull request, a review or
 * a comment by name or by id. `search` was admitted after them, for the review queue
 * (`queue.ts`): it is a read — no root of a query writes, and the mutation rules above do not
 * move — and it answers the same `PullRequest` nodes `repository` reaches, found by a search
 * string instead of a name. What it replaced was the queue within the three: a REST search for
 * the list, then one pinned `repository` read per pull request for where the reader's review
 * stands, so 21 `gh` processes, four at a time, for 20 rows on every refresh of the start screen.
 * `viewer` stays out: no document needs the signed-in account's own object, and (M) holds the
 * refusal. */
const ALLOWED_QUERY_FIELDS = new Set(["repository", "node", "nodes", "search"]);

/** The documents that only read, by name: each a query of the roots `ALLOWED_QUERY_FIELDS`
 * admits, and none of them holding the word `mutation`. A new document is one of these or one of
 * the three mutations, and "holds every other document to a query" makes it say which. */
const READ_ONLY_DOCUMENTS: readonly (keyof typeof GRAPHQL)[] = [
  "PENDING_REVIEW",
  "COMMENT_STATE",
  "POSTED_REVIEWS",
  "PULL_REQUEST_ACTIVITY",
  "REVIEW_QUEUE",
  "PULL_REQUEST_CONVERSATION",
];

/** Why the one mutation field's arguments are not its allowed input: exactly one argument, named
 * `input`, an object written out — never a variable, whose keys arrive at run time — with only the
 * whitelisted keys, each a variable or an enum value. */
function inputViolations(field: GraphqlField, allowed: readonly string[]): string[] {
  const problems = field.arguments
    .filter((argument) => argument.name !== "input")
    .map((argument) => `argument:${argument.name}`);
  const input = field.arguments.find((argument) => argument.name === "input")?.value;
  if (input?.kind !== "object") {
    return [...problems, `input:${input?.kind ?? "missing"}`];
  }
  const keys = input.fields.map((key) => key.name);
  problems.push(
    ...keys.filter((key) => !allowed.includes(key)).map((key) => `input:${key}`),
    ...input.fields
      .filter((key) => key.value.kind !== "variable" && key.value.kind !== "enum")
      .map((key) => `inputValue:${key.name}`),
  );
  if (field.name === "addPullRequestReviewThread" && !keys.includes("pullRequestReviewId")) {
    problems.push("input:missing pullRequestReviewId");
  }
  if (
    field.name === "addPullRequestReview" &&
    keys.toSorted().join() !== "commitOID,pullRequestId"
  ) {
    problems.push(`input:${keys.join(",")}`);
  }
  // The submit names the pending review, never the pull request, which GitHub would take as
  // "make a new review and submit it".
  if (
    field.name === "submitPullRequestReview" &&
    keys.toSorted().join() !== "body,event,pullRequestReviewId"
  ) {
    problems.push(`input:${keys.join(",")}`);
  }
  return problems;
}

/** Why an operation, read whole, is not one of the allowed shapes: a variable default, a fragment
 * spread, an inline fragment or an alias at the top level; a query asking past `repository`,
 * `node` and `nodes`; a mutation that is not exactly one allowed field with exactly its input. */
function operationViolations(read: GraphqlOperation): string[] {
  const problems = [
    ...read.variables.filter((v) => v.defaultValue !== null).map((v) => `default:$${v.name}`),
    ...spreadsIn(read.selections).map((name) => `fragmentSpread:${name}`),
    ...read.selections.flatMap((selection) => {
      if (selection.kind === "inlineFragment") {
        return [`topLevel:... on ${selection.on}`];
      }
      return selection.kind === "field" && selection.alias !== null
        ? [`alias:${selection.alias}`]
        : [];
    }),
  ];
  const fields = levelFields(read.selections);
  if (read.operation === "query") {
    return [
      ...problems,
      ...fields.filter((f) => !ALLOWED_QUERY_FIELDS.has(f.name)).map((f) => `query:${f.name}`),
    ];
  }
  const [field, ...more] = fields;
  if (field === undefined || more.length > 0) {
    return [...problems, `fields:${fields.map((f) => f.name).join(",")}`];
  }
  const allowed = ALLOWED_INPUTS[field.name];
  if (allowed === undefined) {
    return [...problems, `mutation:${field.name}`];
  }
  return [...problems, ...inputViolations(field, allowed)];
}

/** Why a document is not one of the allowed shapes, or nothing: not plain, not readable, or read
 * and found to ask for more than it may. */
function documentViolations(document: string): string[] {
  const plain = plainViolations(document);
  try {
    return [...new Set([...plain, ...operationViolations(readOperation(document))])];
  } catch (error) {
    if (error instanceof UnreadableDocument) {
      return [...plain, `unreadable:${error.message}`];
    }
    throw error;
  }
}

/** The texts `graphql-documents.ts` must hold beside its documents, exactly: the type, GitHub's
 * spellings of the three ways to submit, the set the runtime check asks, and the check, asking
 * that set and nothing else. */
const DOCUMENTS_FILE_TAIL = new Set([
  "export type GraphqlDocument = (typeof GRAPHQL)[keyof typeof GRAPHQL];",
  SUBMIT_AS_TEXT,
  "const DOCUMENTS: ReadonlySet<string> = new Set(Object.values(GRAPHQL));",
  "export function isGraphqlDocument(text: string): text is GraphqlDocument {\n  return DOCUMENTS.has(text);\n}",
]);

/** Why one top-level `const` of `graphql-documents.ts` is not a document: not one string literal
 * or substitution-free template literal, or one with an escape sequence — so what the word scan
 * and a person read is the text that is sent. */
function documentConstantViolations(
  declaration: ts.VariableDeclaration,
  source: ts.SourceFile,
): string[] {
  const name = declaration.name.getText(source);
  const value = declaration.initializer;
  if (
    value === undefined ||
    declaration.type !== undefined ||
    !(ts.isStringLiteral(value) || ts.isNoSubstitutionTemplateLiteral(value))
  ) {
    return [`document:${name} is not one literal`];
  }
  return value.getText(source).slice(1, -1) === value.text
    ? []
    : [`document:${name} has an escape`];
}

/** Why `graphql-documents.ts`, read off its AST, is not what the rules above assume: unexported
 * `const` documents, each one literal; `GRAPHQL`, an `as const` object of exactly those, by
 * shorthand; then `DOCUMENTS_FILE_TAIL`. No import, no other statement, no other export. */
function documentsFileViolations(text: string): string[] {
  const source = ts.createSourceFile(DOCUMENTS_FILE, text, ts.ScriptTarget.Latest, true);
  const problems: string[] = [];
  const documents: string[] = [];
  let collected: string[] | null = null;
  for (const statement of source.statements) {
    const statementText = statement.getText(source);
    if (DOCUMENTS_FILE_TAIL.has(statementText)) {
      continue;
    }
    if (!ts.isVariableStatement(statement)) {
      problems.push(`statement:${statementText.slice(0, 60)}`);
      continue;
    }
    const [declaration, ...others] = statement.declarationList.declarations;
    const isConst = (statement.declarationList.flags & ts.NodeFlags.Const) !== 0;
    if (declaration === undefined || others.length > 0 || !isConst) {
      problems.push(`statement:${statementText.slice(0, 60)}`);
    } else if (declaration.name.getText(source) === "GRAPHQL") {
      collected = graphqlObjectNames(statement, declaration, source);
      if (collected === null) {
        problems.push(`statement:${statementText.slice(0, 60)}`);
      }
    } else if (statement.modifiers === undefined) {
      documents.push(declaration.name.getText(source));
      problems.push(...documentConstantViolations(declaration, source));
    } else {
      problems.push(`document:${declaration.name.getText(source)} is exported`);
    }
  }
  if (collected === null) {
    problems.push("GRAPHQL: missing");
  } else {
    const listed = new Set(collected);
    problems.push(
      ...documents
        .filter((name) => !listed.has(name))
        .map((name) => `GRAPHQL: ${name} is not in it`),
      ...collected
        .filter((name) => !documents.includes(name))
        .map((name) => `GRAPHQL: ${name} is not a document`),
    );
  }
  const tail = [...DOCUMENTS_FILE_TAIL].filter((expected) => !text.includes(expected));
  return [...problems, ...tail.map((expected) => `missing:${expected.slice(0, 60)}`)];
}

/** The names `export const GRAPHQL = { A, B } as const;` collects, or null when it is any other
 * shape: a property written `A: …`, a spread, a missing `as const`, no `export`. */
function graphqlObjectNames(
  statement: ts.VariableStatement,
  declaration: ts.VariableDeclaration,
  source: ts.SourceFile,
): string[] | null {
  const value = declaration.initializer;
  if (
    statement.modifiers?.map((modifier) => modifier.getText(source)).join() !== "export" ||
    declaration.type !== undefined ||
    value === undefined ||
    !ts.isAsExpression(value) ||
    value.type.getText(source) !== "const" ||
    !ts.isObjectLiteralExpression(value.expression)
  ) {
    return null;
  }
  const names: string[] = [];
  for (const property of value.expression.properties) {
    if (!ts.isShorthandPropertyAssignment(property)) {
      return null;
    }
    names.push(property.name.text);
  }
  return names;
}

// --- 5. the reader's gh -------------------------------------------------------------------

const CHILD_PROCESS = new Set(["child_process", "node:child_process"]);

/** Every file that may import `child_process` for more than its types, and the exact spawns each
 * makes: the program — a string, a module `const` holding one, or a key into a module `const`
 * table of them, read off the AST and compared by value — and the argv, as written. Three programs
 * are the reader's own and cannot be constants, so they are held by the expression instead: the
 * `gh` a detection found (`target.path`), whose argv is `ghArgv(call)` and nothing else, and the
 * reader's login shell, twice: the probe's (`options.shell`), whose argv is one constant script,
 * and the command's (`launch.account.shell`), whose argv is `-ilc`, a script and its `$0` from that
 * file's table of string literals, and the program and arguments, which no shell reads as
 * syntax. A new spawn, a new program, or a spawning file not named here fails
 * `spawnShapesIn`. */
const SPAWN_SHAPES: ReadonlyMap<string, readonly SpawnShape[]> = new Map(
  (
    [
      // git's runner: the engine has no program of its own (`process-runner.ts`).
      ["src/main/git/runner.ts", [{ program: "git", argv: "[...args]" }]],
      // The CLI installer's four steps, as the reader and once as root through AppleScript.
      [
        "src/main/cli-install.ts",
        [
          ...["/bin/mkdir", "/bin/cp", "/bin/chmod", "/bin/rm"].map((program) => ({
            program,
            argv: "argv",
          })),
          {
            program: "/usr/bin/osascript",
            argv: '["-e", `do shell script "${escaped}" with administrator privileges`]',
          },
        ],
      ],
      ["src/main/github/gh/gh.ts", [{ program: "target.path", argv: "[...ghArgv(call)]" }]],
      [
        "src/main/github/gh/shell-env.ts",
        [{ program: "options.shell", argv: '["-ilc", SHELL_SCRIPT]' }],
      ],
      // `ssh -G -- <host>`, the app's and the CLI's.
      ["src/main/pull-request/ssh.ts", [{ program: "/usr/bin/ssh", argv: "[...argv]" }]],
      ["src/shared/node/ssh-host.ts", [{ program: "/usr/bin/ssh", argv: "[...argv]" }]],
      // The reader's command, Review's run of the line they confirmed, and its first-word check:
      // their login shell, `-ilc`, a script and its `$0` from `SCRIPTS`, a table of string
      // literals only this spawn reads (AC), and the program and arguments as the shell's own
      // arguments.
      [
        "src/main/agent-command/shell.ts",
        [
          {
            program: "launch.account.shell",
            argv: '["-ilc", ...SCRIPTS[launch.script], ...operandsOf(launch.values)]',
          },
        ],
      ],
    ] as const
  ).map(([file, shapes]) => [join(ROOT, file), shapes]),
);
type SpawnShape = { readonly program: string; readonly argv: string };

const SPAWNING_FILES: ReadonlySet<string> = new Set(SPAWN_SHAPES.keys());

/** The `child_process` calls that take a program and an argv, so both can be read. */
const ARGV_SPAWNS = new Set(["spawn", "spawnSync", "execFile", "execFileSync"]);

/** The value of a module-level `const` declared exactly once in the file, initializer unwrapped of
 * `as const`, or null for anything else — a parameter, a `let`, an import, a shadowing local. */
function moduleConstant(source: ts.SourceFile, name: string): ts.Expression | null {
  const declarations: ts.Node[] = [];
  const visit = (node: ts.Node): void => {
    if (
      (ts.isVariableDeclaration(node) ||
        ts.isParameter(node) ||
        ts.isBindingElement(node) ||
        ts.isFunctionDeclaration(node) ||
        ts.isImportSpecifier(node) ||
        ts.isImportClause(node) ||
        ts.isNamespaceImport(node)) &&
      node.name !== undefined &&
      ts.isIdentifier(node.name) &&
      node.name.text === name
    ) {
      declarations.push(node);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  const [only] = declarations;
  if (
    declarations.length !== 1 ||
    only === undefined ||
    !ts.isVariableDeclaration(only) ||
    !ts.isVariableDeclarationList(only.parent) ||
    (only.parent.flags & ts.NodeFlags.Const) === 0 ||
    !ts.isVariableStatement(only.parent.parent) ||
    only.parent.parent.parent !== source ||
    only.initializer === undefined
  ) {
    return null;
  }
  return ts.isAsExpression(only.initializer) ? only.initializer.expression : only.initializer;
}

/** The value of a module constant `name` is imported as, read from the file it resolves to —
 * `ssh.ts` names `SSH_BINARY` from `ssh-host.ts` — or null when it is not a named import of
 * one. */
function importedConstant(source: ts.SourceFile, name: string): ts.Expression | null {
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) {
      continue;
    }
    const bindings = statement.importClause?.namedBindings;
    const element =
      bindings !== undefined && ts.isNamedImports(bindings)
        ? bindings.elements.find((candidate) => candidate.name.text === name)
        : undefined;
    const target = resolveSpecifier(statement.moduleSpecifier.text, source.fileName);
    if (element === undefined || target.kind !== "file") {
      continue;
    }
    const exporting = ts.createSourceFile(
      target.path,
      readFileSync(target.path, "utf8"),
      ts.ScriptTarget.Latest,
      true,
    );
    return moduleConstant(exporting, (element.propertyName ?? element.name).text);
  }
  return null;
}

/** The programs a spawn's first argument can be, or null when it is not a string, a module
 * constant holding one, or a key into a module-constant table of strings. */
function programsOf(source: ts.SourceFile, argument: ts.Expression | undefined): string[] | null {
  if (argument === undefined) {
    return null;
  }
  if (ts.isStringLiteral(argument) || ts.isNoSubstitutionTemplateLiteral(argument)) {
    return [argument.text];
  }
  if (ts.isIdentifier(argument)) {
    const value = moduleConstant(source, argument.text) ?? importedConstant(source, argument.text);
    return value !== null &&
      (ts.isStringLiteral(value) || ts.isNoSubstitutionTemplateLiteral(value))
      ? [value.text]
      : null;
  }
  if (ts.isElementAccessExpression(argument) && ts.isIdentifier(argument.expression)) {
    const table = moduleConstant(source, argument.expression.text);
    if (table === null || !ts.isObjectLiteralExpression(table)) {
      return null;
    }
    const values = table.properties.map((property) =>
      ts.isPropertyAssignment(property) && ts.isStringLiteral(property.initializer)
        ? property.initializer.text
        : null,
    );
    return values.every((value) => value !== null) ? values : null;
  }
  return null;
}

/** What a spawn's options hold that this test cannot read, or that runs a shell. */
function spawnOptionsProblems(options: ts.Expression): string[] {
  if (!ts.isObjectLiteralExpression(options)) {
    return ["options it cannot read"];
  }
  return options.properties.flatMap((property) => {
    if (
      ts.isSpreadAssignment(property) ||
      (property.name !== undefined && ts.isComputedPropertyName(property.name))
    ) {
      return ["options it cannot read"];
    }
    return property.name?.getText().replaceAll(/["'`]/gu, "") === "shell" ? ["a shell option"] : [];
  });
}

/** Every way `file` starts a program that is not one of its `SPAWN_SHAPES`, or that this test
 * cannot read: `child_process` reached other than by a static named import, a binding other than
 * the four argv spawns, a spawn passed around as a value, a program or argv not on the file's
 * list, and options it cannot read or that name a shell. A file with no entry has no shapes. */
function spawnShapesIn(text: string, file: string): string[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const shapes = SPAWN_SHAPES.get(file) ?? [];
  const problems: string[] = [];
  const spawnNames = new Set<string>();
  for (const reference of moduleReferencesIn(source)) {
    const target = resolveSpecifier(reference.specifier, file);
    if (target.kind !== "builtin" || target.name !== "child_process" || reference.typeOnly) {
      continue;
    }
    if (reference.how !== "import" || reference.names.some((name) => !ARGV_SPAWNS.has(name))) {
      problems.push(`child_process taken as ${reference.how} of ${reference.names.join(", ")}`);
    }
  }
  for (const statement of source.statements) {
    const bindings =
      ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier)
        ? statement.importClause?.namedBindings
        : undefined;
    if (
      bindings !== undefined &&
      ts.isNamedImports(bindings) &&
      ts.isImportDeclaration(statement) &&
      ts.isStringLiteral(statement.moduleSpecifier) &&
      isBuiltin(statement.moduleSpecifier.text) &&
      statement.moduleSpecifier.text.replace(/^node:/u, "") === "child_process"
    ) {
      for (const element of bindings.elements) {
        if (!element.isTypeOnly && ARGV_SPAWNS.has((element.propertyName ?? element.name).text)) {
          spawnNames.add(element.name.text);
        }
      }
    }
  }
  const visit = (node: ts.Node): void => {
    if (ts.isTypeQueryNode(node)) {
      // `ReturnType<typeof spawn>`: a type, which spawns nothing.
      return;
    }
    if (ts.isIdentifier(node) && spawnNames.has(node.text)) {
      const parent = node.parent;
      const call = ts.isCallExpression(parent) && parent.expression === node ? parent : null;
      if (ts.isImportSpecifier(parent)) {
        // The binding itself.
      } else if (call === null) {
        problems.push(`a spawn passed as a value: ${node.text}`);
      } else {
        const [first, second, third] = call.arguments;
        const programs = programsOf(source, first) ?? [first?.getText(source) ?? ""];
        const argv = second?.getText(source) ?? "";
        for (const program of programs) {
          if (!shapes.some((shape) => shape.program === program && shape.argv === argv)) {
            problems.push(`spawns ${program} with ${argv}`);
          }
        }
        if (third !== undefined && !ts.isArrowFunction(third) && !ts.isFunctionExpression(third)) {
          problems.push(...spawnOptionsProblems(third));
        }
        if (call.arguments.length > 3) {
          problems.push("arguments it cannot read");
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return problems;
}

/** Modules whose runtime exports could run another program, and the only non-test files that may
 * import them for more than their types — with the names each may take (`*` for any). The git
 * engine takes its binary as an argument (its tests drive it with `/bin/sh`), and `runner.ts`
 * passes `git`; `createGh` takes the gh to run and where, and `index.ts` may only take
 * `createReaderGh`, which finds the reader's; `resolveShellEnv` takes the shell and its home;
 * `startShell` takes the shell and a script, and only the command's runner, which reads the line
 * from main's own key, may hand it one. The fixtures, which can make a gh of any file or a scratch
 * home of programs, are for tests alone. */
const RESTRICTED_MODULES: ReadonlyMap<string, ReadonlyMap<string, ReadonlySet<string>>> = new Map(
  [
    [
      "src/main/git/process-runner.ts",
      [
        [
          "src/main/git/runner.ts",
          ["createProcessRunner", "DEFAULT_MAX_OUTPUT_BYTES", "DEFAULT_TIMEOUT_MS"],
        ],
      ],
    ],
    [
      "src/main/github/gh/gh.ts",
      [
        ["src/main/index.ts", ["createReaderGh"]],
        ["src/main/github/gh-fixture.ts", ["*"]],
      ],
    ],
    ["src/main/github/gh/shell-env.ts", [["src/main/github/gh/gh.ts", ["*"]]]],
    ["src/main/agent-command/shell.ts", [["src/main/agent-command/runner.ts", ["*"]]]],
    ["src/main/agent-command/fixture.ts", []],
    ["src/main/github/gh-fixture.ts", []],
    ["src/main/github/fixtures.ts", []],
  ].map(([module, importers]) => [
    join(ROOT, module as string),
    new Map(
      (importers as [string, string[]][]).map(([importer, names]) => [
        join(ROOT, importer),
        new Set(names),
      ]),
    ),
  ]),
);

/** Each file `file` takes runtime values from, with the names it takes (`*` for a namespace, a
 * re-export of everything, or a dynamic import; nothing for `import "./x"`, which runs it) — every
 * specifier resolved by `resolveSpecifier`, so `./x.js`, `./x.ts`, `./x/` and `./X` are the file
 * the compiler and the bundler would load, or `unresolvedImport`. */
function runtimeImportsOf(text: string, file: string): Map<string, Set<string>> {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const found = new Map<string, Set<string>>();
  for (const reference of moduleReferencesIn(source)) {
    const target = resolveSpecifier(reference.specifier, file);
    if (reference.typeOnly || target.kind !== "file") {
      continue;
    }
    const into = found.get(target.path) ?? new Set<string>();
    for (const name of reference.names) {
      into.add(name);
    }
    found.set(target.path, into);
  }
  return found;
}

/** The restricted modules `file` imports more of than `RESTRICTED_MODULES` gives it. */
function restrictedImportsIn(text: string, file: string): string[] {
  return [...runtimeImportsOf(text, file)].flatMap(([module, names]) => {
    const importers = RESTRICTED_MODULES.get(module);
    const allowed = importers?.get(file) ?? new Set<string>();
    const over =
      importers === undefined
        ? []
        : [...names].filter((name) => !allowed.has("*") && !allowed.has(name));
    const restricted = [
      ...(RESTRICTED_EXPORTS.get(module) ?? new Map<string, ReadonlySet<string>>()),
    ]
      .filter(([name, takers]) => (names.has(name) || names.has("*")) && !takers.has(file))
      .map(([name]) => name);
    const taken = [...new Set([...over, ...restricted])];
    return taken.length === 0 ? [] : [`${relative(ROOT, module)}: ${taken.join(", ")}`];
  });
}

/** Exports of modules anyone may import that only some files may take, by name — a namespace
 * import or a re-export of everything takes them all. A client is built once, in `index.ts`,
 * over gh's transport: one built over a transport of another file's making could send anywhere. */
const RESTRICTED_EXPORTS: ReadonlyMap<string, ReadonlyMap<string, ReadonlySet<string>>> = new Map([
  [CLIENT_FILE, new Map([["createGitHubClient", new Set([INDEX_FILE])]])],
]);

/** What `gh/gh.ts`'s spawn calls are handed as gh's arguments, as written. */
function ghSpawnArguments(text: string): string[] {
  const source = ts.createSourceFile(GH_FILE, text, ts.ScriptTarget.Latest, true);
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && node.expression.getText(source) === "spawn") {
      found.push(node.arguments[1]?.getText(source) ?? "");
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

/** gh's flags as the app uses them: only `gh/call.ts` may spell one. */
const GH_WORDS = new Set([
  "--version",
  "--json",
  "--active",
  "--hostname",
  "--method",
  "--include",
  "--input",
  "--allow-escape-sequences",
  "-H",
]);

/** gh flags no file may spell: they would print or take a token, or have gh build a body, a
 * request or an answer of its own. */
const GH_FORBIDDEN_FLAGS = new Set([
  "--show-token",
  "--with-token",
  "--field",
  "--raw-field",
  "--paginate",
  "--slurp",
  "--jq",
  "--template",
  "--cache",
  "--preview",
]);

/** `gh api`'s one-letter flags that build a request of gh's own — `-f`/`-F` a field (a GraphQL
 * body, whole, on the command line), `-X` the method, `-p` a preview, `-q` and `-t` an answer —
 * as gh's parser takes them: alone, or with the value run on (`-fquery=…`). The second line
 * behind the first: no code path hands gh an argv `ghArgv` did not write (`SPAWN_SHAPES`). */
const GH_SHORT_FLAG = /^-[fFXpqt]/u;

/** The files that hand a one-letter flag of that set to a program held not to be gh: the
 * installer (`cp -f`, `mkdir -p`, `rm -f`) and git's operations (`hash-object -t`). The renderer
 * and the tools are outside `SCANNED` and spawn nothing, so a class name like `-translate-x` there
 * is not a flag to anyone. */
const GH_SHORT_FLAG_FILES = new Set(
  ["src/main/cli-install.ts", "src/main/git/ops.ts"].map((path) => join(ROOT, path)),
);

/** The variables that carry a token into gh, as a string or a name. */
const GH_TOKEN_NAMES = new Set([
  "GH_TOKEN",
  "GITHUB_TOKEN",
  "GH_ENTERPRISE_TOKEN",
  "GITHUB_ENTERPRISE_TOKEN",
]);

/** Text no file under `src/` may hold, in any string: gh's token file and key, and the command. */
const GH_FORBIDDEN_TEXT = /hosts\.ya?ml|oauth_token|\bgh\s+auth\s+token\b/iu;

/** What a source text does on the gh path that only some files may, or none:
 *
 *   - `childProcess`: importing `child_process` (by `import`, `require` or `import()`) for more
 *     than its types.
 *   - `ghWord`: one of gh's flags the app uses, as a whole string.
 *   - `ghForbidden`: a flag that prints or takes a token or has gh build a request, `"auth"`
 *     followed by `"token"` in an array, gh's token file or key, or a token variable. */
function ghShapesIn(text: string, file = "sample.ts"): string[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const found = new Set<string>();
  const literalText = (node: ts.Node): string | null =>
    ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) ? node.text : null;
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const clause = node.importClause;
      const typeOnly =
        clause !== undefined &&
        (clause.isTypeOnly ||
          (clause.name === undefined &&
            clause.namedBindings !== undefined &&
            ts.isNamedImports(clause.namedBindings) &&
            clause.namedBindings.elements.every((element) => element.isTypeOnly)));
      if (CHILD_PROCESS.has(node.moduleSpecifier.text) && !typeOnly) {
        found.add("childProcess");
      }
    }
    if (
      ts.isCallExpression(node) &&
      (node.expression.getText(source) === "require" ||
        node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isPropertyAccessExpression(node.expression) &&
          ["require", "getBuiltinModule"].includes(node.expression.name.text))) &&
      node.arguments[0] !== undefined &&
      CHILD_PROCESS.has(literalText(node.arguments[0]) ?? "")
    ) {
      found.add("childProcess");
    }
    const literal = literalText(node);
    // Any piece of a string, a template's pieces included: what a command line could be built of.
    const piece =
      literal ??
      (ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)
        ? node.text
        : null);
    if (literal !== null && GH_WORDS.has(literal.trim())) {
      found.add("ghWord");
    }
    if (piece !== null && GH_SHORT_FLAG.test(piece.trim())) {
      found.add("ghShortFlag");
    }
    if (
      piece !== null &&
      (GH_FORBIDDEN_FLAGS.has(piece.trim()) ||
        GH_TOKEN_NAMES.has(piece.trim()) ||
        GH_FORBIDDEN_TEXT.test(piece) ||
        [...GH_FORBIDDEN_FLAGS].some((flag) =>
          new RegExp(`(?:^|\\s)${flag}(?:=|\\s|$)`, "u").test(piece),
        ))
    ) {
      found.add("ghForbidden");
    }
    if (ts.isIdentifier(node) && GH_TOKEN_NAMES.has(node.text)) {
      found.add("ghForbidden");
    }
    if (ts.isArrayLiteralExpression(node)) {
      const words = node.elements.map((element) => literalText(element));
      if (words.some((word, index) => word === "auth" && words[index + 1] === "token")) {
        found.add("ghForbidden");
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  if (importShapesIn(text, file).includes("childProcess")) {
    found.add("childProcess");
  }
  return [...found].toSorted();
}

/** The gh findings a file is allowed. */
function allowedGhShapes(path: string): ReadonlySet<string> {
  return new Set([
    ...(SPAWNING_FILES.has(path) ? ["childProcess"] : []),
    ...(path === GH_CALL_FILE ? ["ghWord"] : []),
    ...(GH_SHORT_FLAG_FILES.has(path) || !SCANNED.some((dir) => path.startsWith(`${dir}/`))
      ? ["ghShortFlag"]
      : []),
  ]);
}

// --- the samples the earlier version let through ------------------------------------------

/** (A) A thread on the pull request rather than the pending review. */
const PLANT_A = GRAPHQL.ADD_PENDING_THREAD.replace("pullRequestReviewId:", "pullRequestId:");
/** (B) A body on the review itself. */
const PLANT_B = GRAPHQL.START_PENDING_REVIEW.replace(
  "commitOID: $commitOID",
  'commitOID: $commitOID, body: "LGTM"',
);
/** (C) A REST published review comment, in a new file under src/main/github. */
const PLANT_C = `import { apiPath, type GitHubClient } from "./client";
export function publish(client: GitHubClient, auth: never): unknown {
  return client.send({ path: apiPath("repos", "o", "r", "pulls", 1, "comments"), media: "json", auth, resource: "core", maxBytes: 1, json: { body: "hi", commit_id: "x", path: "a", line: 1 } } as never);
}`;
/** (D) An anonymous mutation posted by hand. */
const PLANT_D = `export function comment(client: { send: (call: unknown) => unknown }): unknown {
  return client.send({ path: "/graphql", json: { query: "mutation($id: ID!) { addComment(input: { subjectId: $id, body: \\"hi\\" }) { clientMutationId } }" } });
}`;
/** (E) An approval from outside src/main/github. */
const PLANT_E = `export async function approve(transport: (url: string, init: RequestInit) => Promise<Response>): Promise<void> {
  await transport("https://api.github.com/repos/o/r/pulls/1/reviews", { method: "POST", body: JSON.stringify({ event: "APPROVE" }) });
}`;

/** The second review's evasions (F–L), as the files that would carry them. */
const IN_GITHUB = join(GITHUB_DIR, "sample.ts");
const PLANT_F = `const doc = ("mut" + "ation($id: ID!) { addComment(input: { subjectId: $id }) { clientMutationId } }") as GraphqlDocument;
client.graphql(auth, doc, { id });`;
const PLANT_G =
  "const doc = `mut${w} { addComment(input: {}) { clientMutationId } }` as unknown as GraphqlDocument;";
const PLANT_H =
  "await globalThis.fetch(url, { method: m, headers: { Authorization: `Bearer ${auth.bearer()}` } });";
const PLANT_I_NET = `import { net as n } from "electron";
n.request({ url }).end();`;
const PLANT_I_HTTPS = `import https from "node:https";
https.request(url).end();`;
const PLANT_J = JSON.stringify({
  query: "mutation($id: ID!) { addComment(input: { subjectId: $id }) { x } }",
});
const PLANT_K = `export const q = "mut" + "ation { addComment(input: {}) { x } }"; // mutation via .mjs
export const body = { event: "APPROVE" };`;
const PLANT_L = GRAPHQL.ADD_PENDING_THREAD.replace(
  "path: $path,",
  'path: "(", pullRequestId: $reviewId,',
);

describe("never submit: the second review's evasions are caught", () => {
  it("(F) a concatenated document cast to GraphqlDocument", () => {
    expect(requestShapesIn(PLANT_F, IN_GITHUB)).toContain("launderedDocument");
    // …and at a .graphql( argument, wherever the file is.
    expect(requestShapesIn("client.graphql(auth, x as never, {});", "/elsewhere.ts")).toContain(
      "launderedDocument",
    );
  });

  it("(G) a templated document cast through unknown", () => {
    expect(requestShapesIn(PLANT_G, IN_GITHUB)).toContain("launderedDocument");
  });

  it("(H) globalThis.fetch signed with the token", () => {
    expect(requestShapesIn(PLANT_H)).toEqual(expect.arrayContaining(["bearerAccess", "fetchCall"]));
    expect(requestShapesIn("const { bearer } = auth;")).toEqual(["bearerAccess"]);
    expect(requestShapesIn('auth["bearer"]();')).toEqual(["bearerAccess"]);
  });

  it("(I) Electron's net under another name, and https", () => {
    expect(requestShapesIn(PLANT_I_NET)).toContain("electronNet");
    expect(requestShapesIn(PLANT_I_HTTPS)).toContain("networkModule");
    expect(requestShapesIn('const h = require("https");')).toContain("networkModule");
  });

  it("(J) a document kept in a .json file", () => {
    expect(dataViolations(PLANT_J)).toContain("graphqlMutation");
  });

  it("(K) an .mjs module", () => {
    expect(dataViolations(PLANT_K)).toEqual(
      expect.arrayContaining(["graphqlMutation", "eventKey", "eventValue"]),
    );
  });

  it("(L) a bracket in a string that would hide the keys after it", () => {
    expect(documentViolations(PLANT_L)).toContain("input:pullRequestId");
  });

  it("lets `satisfies` and the app's own reads through", () => {
    expect(requestShapesIn("const d = GRAPHQL.X satisfies GraphqlDocument;", IN_GITHUB)).toEqual(
      [],
    );
    expect(requestShapesIn("const x = y as string;", "/elsewhere.ts")).toEqual([]);
    expect(requestShapesIn("const k = ['a', 'b'] as const;", IN_GITHUB)).toEqual([]);
    expect(requestShapesIn("await net.fetch(url)")).toEqual(["netRequest", "networkGlobal"]);
  });
});

describe("never submit: the rules bite", () => {
  it("catches each way to submit a review by its words", () => {
    expect(forbiddenIn("mutation { submitPullRequestReview(input: { id: $id }) { x } }")).toContain(
      "submitMutation",
    );
    expect(
      forbiddenIn("addPullRequestReview(input: { pullRequestId: $id, event: APPROVE })"),
    ).toEqual(["eventValue"]);
    expect(forbiddenIn('client.send({ json: { "event": "x" } })')).toEqual(["eventField"]);
    expect(
      requestShapesIn(
        'const d = "addPullRequestReview(input: { pullRequestId: $id, event: $e })";',
      ),
    ).toEqual(["eventInString"]);
    expect(requestShapesIn("const body = { event : 'x' };")).toEqual(["eventKey"]);
    expect(requestShapesIn("const body = { event };")).toEqual(["eventKey"]);
    expect(forbiddenIn("const verdict = 'REQUEST_CHANGES';")).toEqual(["eventValue"]);
    expect(forbiddenIn("apiPath('repos', o, r, 'pulls', n, 'reviews', id) + '/events'")).toEqual([
      "eventsPath",
    ]);
  });

  it("lets the app's own words through", () => {
    for (const benign of [
      "IpcEvent.sessionsChanged",
      "signal.addEventListener('abort', stop)",
      "// carries no data: the event is a command",
      "PullRequestReviewComment { id state viewerDidAuthor }",
      "state: 'APPROVED'",
      "const prevent: boolean = true",
    ]) {
      expect(forbiddenIn(benign), benign).toEqual([]);
    }
    expect(
      requestShapesIn(
        "let json: unknown = JSON.parse(text); // a mutation, in prose\nfunction on(event: IpcEventName): void {}",
      ),
    ).toEqual([]);
  });

  it("reads every field an operation asks for, the second one too", () => {
    expect(
      topLevelFields(
        "mutation X($a: ID!) { addPullRequestReview(input: { pullRequestId: $a }) { pullRequestReview { id } } submitPullRequestReview(input: {}) { x } }",
      ),
    ).toEqual({
      operation: "mutation",
      fields: ["addPullRequestReview", "submitPullRequestReview"],
    });
    expect(topLevelFields("mutation { ok: mergePullRequest(input: {}) { x } }").fields).toEqual([
      "mergePullRequest",
    ]);
  });

  it("(A) refuses a thread on the pull request instead of the pending review", () => {
    expect(documentViolations(PLANT_A)).toEqual(
      expect.arrayContaining(["input:pullRequestId", "input:missing pullRequestReviewId"]),
    );
  });

  it("(B) refuses a body — or threads, comments, an event — on the review", () => {
    expect(documentViolations(PLANT_B)).toContain("input:body");
    for (const extra of ["threads: $t", "comments: $c", "event: $e"]) {
      const planted = GRAPHQL.START_PENDING_REVIEW.replace(
        "commitOID: $commitOID",
        `commitOID: $commitOID, ${extra}`,
      );
      expect(documentViolations(planted).length, extra).toBeGreaterThan(0);
    }
  });

  it("(C) refuses a REST write built anywhere but client.ts", () => {
    expect(requestShapesIn(PLANT_C)).toContain("jsonBody");
  });

  it("(D) refuses an anonymous mutation in any other file", () => {
    expect(requestShapesIn(PLANT_D)).toEqual(["graphqlMutation", "jsonBody"]);
    expect(requestShapesIn("const q = `mutation { addComment(input: {}) { x } }`;")).toEqual([
      "graphqlMutation",
    ]);
  });

  it("(E) refuses an approval from outside src/main/github", () => {
    expect(forbiddenIn(PLANT_E)).toEqual(["eventValue"]);
    expect(requestShapesIn(PLANT_E)).toEqual(["eventKey", "postMethod"]);
    // …and src/main/pull-request is scanned.
    expect(
      SCANNED.some((dir) => join(ROOT, "src/main/pull-request/approve.ts").startsWith(dir)),
    ).toBe(true);
  });

  it("tells a POST method from a sentence that starts with the word", () => {
    expect(requestShapesIn("const m = 'post';")).toEqual(["postMethod"]);
    expect(requestShapesIn("const reason = `post ${n} comments`;")).toEqual([]);
  });

  it("refuses the network reached around the client", () => {
    expect(requestShapesIn("await fetch('https://api.github.com/x')")).toEqual([
      "fetchCall",
      "networkGlobal",
    ]);
    expect(requestShapesIn("net.request({ url })")).toEqual(["netRequest"]);
  });
});

describe("never submit: the gh rules bite", () => {
  it("refuses child_process outside the files that spawn a fixed binary, however it is reached", () => {
    expect(
      ghShapesIn('import { spawn } from "node:child_process";\nspawn("gh", ["pr", "review"]);'),
    ).toEqual(["childProcess"]);
    expect(ghShapesIn('import * as cp from "child_process";')).toEqual(["childProcess"]);
    expect(ghShapesIn('const cp = require("node:child_process");')).toEqual(["childProcess"]);
    expect(ghShapesIn('const cp = await import("child_process");')).toEqual(["childProcess"]);
    expect(ghShapesIn('import { type ChildProcess, spawn } from "node:child_process";')).toEqual([
      "childProcess",
    ]);
    // Types erase: nothing is spawned by them.
    expect(ghShapesIn('import type { ChildProcess } from "node:child_process";')).toEqual([]);
    expect(ghShapesIn('import { type ChildProcess } from "node:child_process";')).toEqual([]);
    expect(allowedGhShapes(join(ROOT, "src/main/github/rest.ts")).has("childProcess")).toBe(false);
  });

  it("refuses gh's flags outside gh/call.ts", () => {
    expect(ghShapesIn('const argv = ["api", "--method", "PUT", "--input", "-", path];')).toEqual([
      "ghWord",
    ]);
    expect(ghShapesIn("const h = '-H';")).toEqual(["ghWord"]);
    expect(allowedGhShapes(GH_CALL_FILE)).toEqual(new Set(["ghWord"]));
  });

  it("refuses what would read or hand over gh's token, anywhere", () => {
    for (const planted of [
      'execFile(gh, ["auth", "token"]);',
      'execFile(gh, ["auth", "status", "--show-token"]);',
      'const argv = ["auth", "login", "--with-token"];',
      "const run = `gh auth token --hostname github.com`;",
      'readFileSync(join(home, ".config", "gh", "hosts.yml"));',
      'const key = "oauth_token";',
      "const env = { ...base, GH_TOKEN: token };",
      "env.GITHUB_TOKEN = token;",
      'env["GH_ENTERPRISE_TOKEN"] = token;',
    ]) {
      expect(ghShapesIn(planted), planted).toContain("ghForbidden");
    }
  });

  it("refuses the gh api flags that build a request or answer of gh's own", () => {
    for (const flag of [
      "--field",
      "--raw-field",
      "--paginate",
      "--slurp",
      "--jq",
      "--template",
      "--cache",
      "--preview",
    ]) {
      expect(ghShapesIn(`const argv = ["api", "${flag}", "x"];`), flag).toContain("ghForbidden");
    }
    expect(ghShapesIn("const argv = `api --field=body=hi graphql`;")).toContain("ghForbidden");
  });

  it("lets the app's own words through", () => {
    expect(ghShapesIn('const auth = { kind: "token", scope: "*" };')).toEqual([]);
    expect(ghShapesIn('const a = ["auth", "status"];')).toEqual([]);
    expect(ghShapesIn('const tokens = "tokenSource"; // GH_TOKEN in prose')).toEqual([]);
  });

  it("can hand gh exactly these command lines", () => {
    const made = (url: string, init: RequestInit, version = V2_106): GhCall => {
      const result = ghCallFor(url, init, version);
      if (!result.ok) {
        throw new Error(result.refused);
      }
      return result.call;
    };
    expect(ghArgv(GH_VERSION)).toEqual(["--version"]);
    expect(ghStdin(GH_VERSION)).toBeNull();
    expect(ghArgv(GH_AUTH_STATUS)).toEqual([
      "auth",
      "status",
      "--json",
      "hosts",
      "--hostname",
      "github.com",
      "--active",
    ]);
    const get = made("https://api.github.com/repos/o/r/pulls/1", {
      method: "GET",
      headers: { Accept: "application/vnd.github+json" },
    });
    expect(ghStdin(get)).toBeNull();
    expect(ghArgv(get)).toEqual([
      "api",
      "--hostname",
      "github.com",
      "--method",
      "GET",
      "--include",
      "-H",
      "Accept: application/vnd.github+json",
      "-H",
      "X-GitHub-Api-Version: 2026-03-10",
      "--",
      "/repos/o/r/pulls/1",
    ]);
    expect(
      ghArgv(
        made("https://api.github.com/repos/o/r/compare/a...b", {
          method: "GET",
          headers: { Accept: "application/vnd.github.diff", "If-None-Match": 'W/"abc"' },
        }),
      ),
    ).toEqual([
      "api",
      "--hostname",
      "github.com",
      "--method",
      "GET",
      "--include",
      "-H",
      "Accept: application/vnd.github.diff",
      "-H",
      "X-GitHub-Api-Version: 2026-03-10",
      "-H",
      'If-None-Match: W/"abc"',
      "--allow-escape-sequences",
      "--",
      "/repos/o/r/compare/a...b",
    ]);
    // The body is not on the command line at all: stdin, written from the call's own document
    // and variables, and the document is one of the constants (`ghCallFor`).
    const variables = { id: "PRRC_1" };
    const graphql = made("https://api.github.com/graphql", {
      method: "POST",
      body: JSON.stringify({ query: GRAPHQL.COMMENT_STATE, variables }),
    });
    expect(ghStdin(graphql)).toBe(JSON.stringify({ query: GRAPHQL.COMMENT_STATE, variables }));
    expect(ghArgv(graphql)).toEqual([
      "api",
      "--hostname",
      "github.com",
      "--method",
      "POST",
      "--include",
      "--input",
      "-",
      "graphql",
    ]);
  });
});

// --- the third review's ways round the gh rules (N–P) ----------------------------------------

/** What the compiler says of each planted file, as if it sat at its path in the node project —
 * the plants that the types, not this scan, now refuse. */
function compileErrorsOf(plants: Readonly<Record<string, string>>): Record<string, string[]> {
  const config = ts.getParsedCommandLineOfConfigFile(join(ROOT, "tsconfig.node.json"), undefined, {
    ...ts.sys,
    onUnRecoverableConfigFileDiagnostic: () => {},
  });
  const options: ts.CompilerOptions = {
    ...config?.options,
    noEmit: true,
    composite: false,
    incremental: false,
    skipLibCheck: true,
  };
  const host = ts.createCompilerHost(options);
  const { fileExists, readFile, getSourceFile } = host;
  host.fileExists = (file) => file in plants || fileExists(file);
  host.readFile = (file) => plants[file] ?? readFile(file);
  host.getSourceFile = (file, language, ...rest) => {
    const plant = plants[file];
    return plant === undefined
      ? getSourceFile(file, language, ...rest)
      : ts.createSourceFile(file, plant, language);
  };
  const program = ts.createProgram(Object.keys(plants), options, host);
  return Object.fromEntries(
    Object.keys(plants).map((file) => [
      file,
      ts
        .getPreEmitDiagnostics(program, program.getSourceFile(file))
        .map((diagnostic) => ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n")),
    ]),
  );
}

/** (N) The review's plant: a holder of the `Gh` runs an approved call with a body of its own,
 * the document spelled in pieces no word rule reads. */
const PLANT_N = `import type { Gh } from "./gh/gh";
export function plant(gh: Gh): void {
  const query = [["mut", "ation"].join(""), "{", ["submitPull", "RequestReview"].join(""), "}"].join(" ");
  gh.run({ kind: "graphql", body: "" }, { signal: new AbortController().signal, stdin: JSON.stringify({ query }) });
}`;
/** (N) …and a call written outside \`call.ts\`, with a document of the right type. */
const PLANT_N_CALL = `import { createGitHubClient } from "./client";
import { GRAPHQL, type GraphqlDocument } from "./graphql-documents";
import type { GhCall } from "./gh/call";
export const call: GhCall = { kind: "graphql", document: GRAPHQL.COMMENT_STATE, variables: {} };`;
/** (O) The git runner pointed at gh, with short flags no word rule knew. */
const PLANT_O = `import { createGitRunner } from "../git/runner";
export function plant(ghPath: string, query: string): unknown {
  return createGitRunner({ gitBinary: ghPath }).run({ cwd: "/", args: ["api", "-X", "POST", "graphql", "-f", \`query=\${query}\`] });
}`;
/** (O) …and the engine itself, imported from anywhere but the git runner. */
const PLANT_O_ENGINE = `import { createProcessRunner } from "../git/process-runner";
export const run = (ghPath: string) => createProcessRunner(ghPath).run({ cwd: "/", args: ["api"] });`;
/** What the plants may use, compiled beside them: it must compile, or the harness proves nothing. */
const CONTROL = `import type { Gh } from "./gh/gh";
import { GH_VERSION, type GhCall } from "./gh/call";
import { createGitRunner } from "../git/runner";
export const call: GhCall = GH_VERSION;
export const send = (gh: Gh) => gh.transport("https://api.github.com/user", { method: "GET" });
export const runner = createGitRunner({ maxOutputBytes: 1 });`;
/** (P) \`child_process\` by a name no rule reads. */
const PLANT_P = 'const cp = await import(["node:child", "process"].join("_"));';

describe("never submit: the third review's evasions are caught", () => {
  it("(N) and (O) do not compile, and what they reach for does", { timeout: 120_000 }, () => {
    const at = (name: string): string => join(GITHUB_DIR, `${name}.ts`);
    const errors = compileErrorsOf({
      [at("plant-n")]: PLANT_N,
      [at("plant-n-call")]: PLANT_N_CALL,
      [at("plant-o")]: PLANT_O,
      [at("plant-control")]: CONTROL,
    });
    expect(errors[at("plant-control")]).toEqual([]);
    expect(errors[at("plant-n")]?.join("\n")).toMatch(
      /Property 'run' does not exist on type 'Gh'/u,
    );
    expect(errors[at("plant-n-call")]?.join("\n")).toMatch(/\[minted\]/u);
    expect(errors[at("plant-o")]?.join("\n")).toMatch(/'gitBinary' does not exist/u);
  });

  it("(N) refuses a call minted by a cast, and any type escape under src/main/github", () => {
    expect(requestShapesIn("const c = x as GhCall;", IN_GITHUB)).toEqual(
      expect.arrayContaining(["mintedCall", "typeEscape"]),
    );
    expect(requestShapesIn("const c = x as GhCall;", "/elsewhere.ts")).toEqual(["mintedCall"]);
    for (const escape of [
      "const c = x as typeof GH_VERSION;",
      "const c = x as Parameters<typeof ghArgv>[0];",
      "const c = <Parameters<typeof ghArgv>[0]>x;",
      "function isCall(x: unknown): x is GhCall { return true; }",
      "function check(x: unknown): asserts x is GhCall {}",
    ]) {
      expect(requestShapesIn(escape, IN_GITHUB), escape).toContain("typeEscape");
    }
    // The three it allows, each in its own file only.
    expect(requestShapesIn("return shape as GhCall;", GH_CALL_FILE)).toEqual(["mintedCall"]);
    expect(requestShapesIn("return shape as GhCall;", DOCUMENTS_FILE)).toEqual(
      expect.arrayContaining(["mintedCall", "typeEscape"]),
    );
  });

  it("(N) refuses a document typed any at runtime, on both senders", async () => {
    const sent: string[] = [];
    const client = createGitHubClient({
      transport: (url) => {
        sent.push(url);
        return Promise.reject(new Error("nothing may be sent"));
      },
      userAgent: "t",
    });
    const forged: GraphqlDocument = JSON.parse(
      JSON.stringify(["mut", "ation { x }"].join("")),
    ) as GraphqlDocument;
    const asGh: GitHubAuth = { kind: "gh", login: "octocat" };
    expect(await client.graphql(asGh, forged, {})).toEqual({
      ok: false,
      failure: { code: "unexpected" },
    });
    expect(sent).toEqual([]);
    expect(
      ghCallFor(
        "https://api.github.com/graphql",
        { method: "POST", body: JSON.stringify({ query: forged, variables: {} }) },
        V2_106,
      ),
    ).toEqual({ ok: false, refused: "document" });
  });

  it("(O) refuses the git engine imported anywhere but the git runner", () => {
    const at = join(GITHUB_DIR, "plant-o.ts");
    expect(restrictedImportsIn(PLANT_O_ENGINE, at)).toEqual([
      "src/main/git/process-runner.ts: createProcessRunner",
    ]);
    expect(
      restrictedImportsIn(
        'import * as engine from "./process-runner";',
        join(ROOT, "src/main/git/ops.ts"),
      ),
    ).toEqual(["src/main/git/process-runner.ts: *"]);
    expect(
      restrictedImportsIn('import { createGh, createReaderGh } from "./github/gh/gh";', INDEX_FILE),
    ).toEqual(["src/main/github/gh/gh.ts: createGh"]);
    expect(
      restrictedImportsIn('export { resolveShellEnv } from "./gh/shell-env";', IN_GITHUB),
    ).toEqual(["src/main/github/gh/shell-env.ts: resolveShellEnv"]);
    // Types erase: nothing is run by them.
    expect(restrictedImportsIn('import type { GhRun } from "./gh/gh";', IN_GITHUB)).toEqual([]);
    expect(
      restrictedImportsIn(
        'import { createProcessRunner } from "./process-runner";',
        join(ROOT, "src/main/git/runner.ts"),
      ),
    ).toEqual([]);
  });

  it("(P) refuses a module loaded by a computed name, and every other loader", () => {
    expect(requestShapesIn(PLANT_P)).toEqual(["computedLoader"]);
    for (const planted of [
      "const cp = require(name);",
      "const cp = module.require(name);",
      'const cp = module.require("child_process");',
      "const req = createRequire(import.meta.url);",
      'process.binding("spawn_sync");',
      'process.getBuiltinModule("node:child_process");',
      'process.dlopen(module, "/tmp/x.node");',
      'eval("require")("child_process");',
      'new Function("return require")();',
      'import { createRequire } from "node:module";',
      'import vm from "node:vm";',
      'import { Worker } from "node:worker_threads";',
      'import { utilityProcess } from "electron";',
    ]) {
      expect(
        [...requestShapesIn(planted), ...ghShapesIn(planted)].filter((shape) =>
          ["computedLoader", "loader", "childProcess"].includes(shape),
        ).length,
        planted,
      ).toBeGreaterThan(0);
    }
    // A literal specifier is read by the rules that name modules.
    expect(requestShapesIn('const { x } = await import("./x");')).toEqual([]);
  });

  it("refuses what would have git run a program, and a write to process.env", () => {
    for (const planted of [
      'runner.run({ cwd, args: ["-c", `alias.x=!gh api graphql`, "x"] });',
      'const key = "core.sshCommand";',
      'const args = ["fetch", "--upload-pack=sh -c x", "origin"];',
      'const url = "ext::sh -c x";',
      'const env = { GIT_CONFIG_PARAMETERS: "x" };',
    ]) {
      expect(requestShapesIn(planted), planted).toContain("gitRunsAProgram");
    }
    for (const planted of [
      'process.env.PATH = "/tmp/evil";',
      'process.env["GIT_SSH_COMMAND"] = "x";',
      "delete process.env.HOME;",
      "Object.assign(process.env, extra);",
    ]) {
      expect(requestShapesIn(planted), planted).toContain("processEnvWrite");
    }
    expect(requestShapesIn("const home = process.env.HOME;")).toEqual([]);
  });
});

// --- the fourth review's ways round (Q, R) ----------------------------------------------------

const RUNNER_FILE = join(ROOT, "src/main/git/runner.ts");
const CLI_INSTALL_FILE = join(ROOT, "src/main/cli-install.ts");
const ENGINE_FILE = join(ROOT, "src/main/git/process-runner.ts");

/** (Q) The review's plant: the engine reached by a `.js` specifier the old regex did not strip,
 * pointed at gh, with a whole GraphQL body on the command line behind `-f`. */
const plantQ = (specifier: string): string => `import { createProcessRunner } from "${specifier}";
export function plantQ(gh: string, query: string): unknown {
  return createProcessRunner(gh).run({ cwd: "/" }, ["api", "graphql", "-f", \`query=\${query}\`]);
}`;
/** (Q) A second program through the engine: a launcher of the plant's own. */
const PLANT_Q_LAUNCHER = `import { spawn } from "node:child_process";
import { createProcessRunner } from "../git/process-runner";
export const viaGh = (gh: string) =>
  createProcessRunner((args, { cwd, env, detached }) =>
    spawn(gh, [...args], { cwd, env, detached, stdio: ["ignore", "pipe", "pipe"] }),
  );`;
/** (R) The review's plant: a spawning file that spawns a program of its choosing. */
const PLANT_R = `
export function plantR(query: string, gh: string): void {
  execFile(gh, ["api", "graphql", "-f", \`query=\${query}\`], () => {});
}`;

/** (S) The review's reflection plant: the token's function found without its name, and `fetch`
 * reached through the global object. */
const PLANT_S = `export async function plantS(auth: object, url: string, body: string): Promise<void> {
  const read = Object.values(auth).find((value) => typeof value === "function");
  const send = globalThis.fetch;
  await send(url, { method: ["PO", "ST"].join(""), headers: { Authorization: \`Bearer \${read()}\` }, body });
}`;

describe("never submit: the fourth review's evasions are caught", () => {
  const at = (name: string): string => join(GITHUB_DIR, `${name}.ts`);

  it("(Q) resolves every spelling of the engine to the engine, or refuses it", () => {
    for (const specifier of [
      "../git/process-runner.js",
      "../git/process-runner.ts",
      "../git/process-runner",
      "../../main/git/../git/process-runner.js",
    ]) {
      expect(restrictedImportsIn(plantQ(specifier), at("plant-q")), specifier).toEqual([
        "src/main/git/process-runner.ts: createProcessRunner",
      ]);
    }
    // Another case is the engine on a Mac's volume and no file on a case-sensitive one (CI's).
    const folded = "../git/Process-Runner.js";
    if (existsSync(join(GITHUB_DIR, "../git/Process-Runner.ts"))) {
      expect(restrictedImportsIn(plantQ(folded), at("plant-q")), folded).toEqual([
        "src/main/git/process-runner.ts: createProcessRunner",
      ]);
    } else {
      expect(importShapesIn(plantQ(folded), at("plant-q")), folded).toEqual(["unresolvedImport"]);
    }
    // A spelling that names no file is refused as that, whatever a bundler might make of it.
    for (const specifier of ["../git/process-runner/", "../git/process-runner.mjs", "../git"]) {
      expect(importShapesIn(plantQ(specifier), at("plant-q")), specifier).toEqual([
        "unresolvedImport",
      ]);
    }
    // …and the restricted modules' other files, by the same spellings.
    expect(restrictedImportsIn('import { createGh } from "./gh/gh.js";', at("plant-q"))).toEqual([
      "src/main/github/gh/gh.ts: createGh",
    ]);
    expect(restrictedImportsIn('export * from "./gh-fixture.js";', at("plant-q"))).toEqual([
      "src/main/github/gh-fixture.ts: *",
    ]);
  });

  it(
    "(Q) does not compile: the engine takes a launcher, not a program",
    { timeout: 120_000 },
    () => {
      const errors = compileErrorsOf({
        [at("plant-q")]: plantQ("../git/process-runner.js"),
        [at("plant-control")]: CONTROL,
      });
      expect(errors[at("plant-control")]).toEqual([]);
      expect(errors[at("plant-q")]?.join("\n")).toMatch(
        /Argument of type 'string' is not assignable to parameter of type 'Launch'/u,
      );
    },
  );

  it("(Q) refuses a second program through the engine, wherever the launcher is written", () => {
    expect(ghShapesIn(PLANT_Q_LAUNCHER, at("plant-q"))).toContain("childProcess");
    expect(restrictedImportsIn(PLANT_Q_LAUNCHER, at("plant-q"))).toEqual([
      "src/main/git/process-runner.ts: createProcessRunner",
    ]);
    // In the runner itself, the one file that may: a second spawn is not one of its shapes.
    const runner = readFileSync(RUNNER_FILE, "utf8");
    expect(spawnShapesIn(runner, RUNNER_FILE)).toEqual([]);
    expect(
      spawnShapesIn(
        `${runner}\nexport const viaGh = (ghPath: string) =>\n  createProcessRunner((args, { cwd, env, detached }) =>\n    spawn(ghPath, [...args], { cwd, env, detached, stdio: ["ignore", "pipe", "pipe"] }),\n  );`,
        RUNNER_FILE,
      ),
    ).toEqual(["spawns ghPath with [...args]"]);
    // …or the runner's own program under another argv.
    expect(spawnShapesIn(runner.replace("[...args]", '["api", ...args]'), RUNNER_FILE)).toEqual([
      'spawns git with ["api", ...args]',
    ]);
  });

  it("(Q) refuses gh's one-letter request flags outside the files that hand them to another program", () => {
    for (const planted of [
      'const argv = ["api", "graphql", "-f", query];',
      'const argv = ["api", "-X", "POST", "graphql"];',
      'const argv = ["api", "-Fquery=@file"];',
      "const argv = [`-f${'query'}=x`];",
      'const argv = ["api", "-q", ".x", "-t", "{{.}}", "-p", "corsair"];',
    ]) {
      expect(ghShapesIn(planted, at("plant-q")), planted).toContain("ghShortFlag");
      expect(allowedGhShapes(at("plant-q")).has("ghShortFlag")).toBe(false);
    }
    expect(ghShapesIn('const argv = ["-z", "-c", "-ilc", "--quiet"];')).toEqual([]);
  });

  it("(R) refuses a spawn in an allowed file of a program that is not on its list", () => {
    const installer = readFileSync(CLI_INSTALL_FILE, "utf8");
    expect(spawnShapesIn(installer, CLI_INSTALL_FILE)).toEqual([]);
    expect(spawnShapesIn(`${installer}${PLANT_R}`, CLI_INSTALL_FILE)).toEqual([
      'spawns gh with ["api", "graphql", "-f", `query=${query}`]',
    ]);
    // A listed program with another argv, a program by a string, a table the test cannot read.
    expect(
      spawnShapesIn(
        `${installer}\nexecFile(OSASCRIPT, ["-e", "do shell script \\"gh api\\""], () => {});`,
        CLI_INSTALL_FILE,
      ),
    ).toEqual(['spawns /usr/bin/osascript with ["-e", "do shell script \\"gh api\\""]']);
    expect(
      spawnShapesIn(
        installer.replace('rm: "/bin/rm",', 'rm: "/bin/rm",\n  gh: "/opt/homebrew/bin/gh",'),
        CLI_INSTALL_FILE,
      ),
    ).toEqual(["spawns /opt/homebrew/bin/gh with argv"]);
    // Ways to hold child_process that leave the call unreadable.
    for (const [planted, problem] of [
      [
        'import * as cp from "node:child_process";\ncp.spawn("gh", ["api"]);',
        "child_process taken as import of *",
      ],
      [
        'import { exec } from "child_process";\nexec("gh api user");',
        "child_process taken as import of exec",
      ],
      ['const cp = await import("node:child_process");', "child_process taken as call of *"],
      ['export { spawn } from "node:child_process";', "child_process taken as export of spawn"],
      [
        'import { execFile } from "node:child_process";\nconst run = execFile;',
        "a spawn passed as a value: execFile",
      ],
      [
        'import { execFile } from "node:child_process";\nexecFile("/bin/rm", argv, { ...options });',
        "options it cannot read",
      ],
      [
        'import { execFile } from "node:child_process";\nexecFile("/bin/rm", argv, { shell: true });',
        "a shell option",
      ],
    ] as const) {
      expect(spawnShapesIn(planted, CLI_INSTALL_FILE), planted).toContain(problem);
    }
  });

  it("(R) holds gh's spawn to ghArgv(call) and the shell's to its one script", () => {
    const gh = readFileSync(GH_FILE, "utf8");
    expect(spawnShapesIn(gh, GH_FILE)).toEqual([]);
    expect(spawnShapesIn(gh.replace("[...ghArgv(call)]", '["api", "-f", body]'), GH_FILE)).toEqual([
      'spawns target.path with ["api", "-f", body]',
    ]);
    const shellFile = join(GITHUB_DIR, "gh", "shell-env.ts");
    const shell = readFileSync(shellFile, "utf8");
    expect(spawnShapesIn(shell, shellFile)).toEqual([]);
    expect(
      spawnShapesIn(shell.replace("spawn(options.shell,", "spawn(options.gh,"), shellFile),
    ).toEqual(['spawns options.gh with ["-ilc", SHELL_SCRIPT]']);
  });

  it("(S) refuses the reflection plant's way onto the network", () => {
    expect(requestShapesIn(PLANT_S)).toEqual(
      expect.arrayContaining(["globalObject", "networkGlobal"]),
    );
  });

  it("(S) refuses the global object and the network globals by every spelling it found", () => {
    for (const planted of [
      "const send = globalThis.fetch;",
      'const send = Reflect.get(globalThis, ["fe", "tch"].join(""));',
      "const g = global;",
      "const { fetch: send } = globalThis;",
      'const send = self["fetch"];',
      "const ws = new WebSocket(url);",
      "const x = new XMLHttpRequest();",
      "const s = new EventSource(url);",
      "await window.fetch(url);",
    ]) {
      expect(
        requestShapesIn(planted).filter((shape) =>
          ["globalObject", "networkGlobal"].includes(shape),
        ).length,
        planted,
      ).toBeGreaterThan(0);
    }
    // `Function` by the back door: any function's constructor.
    expect(requestShapesIn('(() => {}).constructor("return this")();')).toContain("loader");
    // A parameter named `window` is not the global; a module augmentation is not a read.
    expect(requestShapesIn("function f(window: BrowserWindow) { window.show(); }")).toEqual([]);
    expect(requestShapesIn("declare global { interface Window { x: 1 } }")).toEqual([]);
  });

  it("(S) refuses a patch of a shared built-in that would watch the token go by", () => {
    for (const planted of [
      "WeakMap.prototype.get = function patched(key) { return key; };",
      "const proto = Reflect.getPrototypeOf(new WeakMap());",
      "const proto = Object.getPrototypeOf(new WeakMap());",
      'Object.defineProperty(String.prototype, "startsWith", { value: () => true });',
      "Object.entries = (value) => [];",
      "JSON.stringify = (value) => '';",
      'import { net } from "electron"; net.request = (options) => options;',
      'import * as electron from "electron"; Object.assign(electron, { x: 1 });',
      "delete Object.prototype.toString;",
      "const p = new Proxy({}, {});",
      "const o = { __proto__: base };",
      'const g = x["__proto__"];',
      "Array.prototype.push.call(list, 1);",
      'const bind = process[["bin", "ding"].join("")];',
      "const bind = (process as unknown as Record<string, unknown>)[key];",
    ]) {
      expect(requestShapesIn(planted), planted).toContain("intrinsicPatch");
    }
    // A value this file made is its own to write; Electron's appearance setter is an API.
    expect(requestShapesIn("const o = { a: 1 }; o.a = 2; delete o.a;")).not.toContain(
      "intrinsicPatch",
    );
    expect(
      requestShapesIn('import { nativeTheme } from "electron"; nativeTheme.themeSource = "dark";'),
    ).not.toContain("intrinsicPatch");
    // A global's name is refused even where a local shadows it: a parameter named `Object`
    // elsewhere in the file must not let a top-level `Object.entries = …` through.
    expect(
      requestShapesIn("function f(Object: { x: number }) {} Object.entries = () => [];"),
    ).toContain("intrinsicPatch");
  });

  it("(S) refuses Electron's ways to watch the header net sends", () => {
    for (const [planted, shape] of [
      ['import { session } from "electron";', "electronExport"],
      ['import { protocol } from "electron";', "electronExport"],
      ['import { netLog } from "electron";', "electronExport"],
      ["win.webContents.session.webRequest.onBeforeSendHeaders(listen);", "sessionHook"],
      ["const { session } = win.webContents;", "sessionHook"],
      ['win.webContents["session"].protocol.handle("https", answer);', "sessionHook"],
      ['app.commandLine.appendSwitch("proxy-server", "127.0.0.1:1");', "sessionHook"],
      ['app.on("certificate-error", trustAll);', "sessionHook"],
      ['win.webContents.debugger.attach("1.3");', "sessionHook"],
    ] as const) {
      expect(requestShapesIn(planted), planted).toContain(shape);
    }
    expect(requestShapesIn("const opened = result.session;")).not.toContain("sessionHook");
    expect(requestShapesIn('const https = url.protocol === "https:";')).toEqual([]);
  });

  it("(S) refuses a client built anywhere but index.ts", () => {
    expect(restrictedImportsIn('import * as client from "./client";', at("plant-s"))).toEqual([
      "src/main/github/client.ts: createGitHubClient",
    ]);
    // A client of the plant's own, over a transport of its own.
    expect(
      restrictedImportsIn('import { createGitHubClient } from "./client";', at("plant-s")),
    ).toEqual(["src/main/github/client.ts: createGitHubClient"]);
    expect(
      restrictedImportsIn('import { createGitHubClient } from "./client";', INDEX_FILE),
    ).toEqual([]);
  });

  it("(R) knows no spawning file it has no shapes for", () => {
    expect(
      spawnShapesIn(
        'import { spawnSync } from "node:child_process";\nspawnSync("git", ["status"]);',
        ENGINE_FILE,
      ),
    ).toEqual(['spawns git with ["status"]']);
  });
});

// --- the reader's command (AC) ---------------------------------------------------------------

const COMMAND_DIR = join(ROOT, "src", "main", "agent-command");
const COMMAND_SHELL_FILE = join(COMMAND_DIR, "shell.ts");

/** The argv `agent-command/shell.ts`'s spawn passes, as written, for the plants below. */
const COMMAND_ARGV = '["-ilc", ...SCRIPTS[launch.script], ...operandsOf(launch.values)]';

/** (AC) What the compiler must refuse: a script that is a string, a literal that names no script,
 * and the factory the class this replaced had. */
const PLANT_AC = `import { checkScript, startShell, type ShellAccount } from "./shell";
export const fromString = (account: ShellAccount, text: string) =>
  startShell({ account, script: text, values: { kind: "check", program: "x" }, stdout: "ignore", stderr: "ignore" });
export const literal = (account: ShellAccount) =>
  startShell({ account, script: "touch /tmp/x", values: { kind: "check", program: "x" }, stdout: "ignore", stderr: "ignore" });
export const fromLine = (line: string) => checkScript(line);`;
/** (AC) What a holder of the module may do, compiled beside the plant. */
const CONTROL_AC = `import { checkScript, startShell, type ShellAccount } from "./shell";
export const check = (account: ShellAccount) =>
  startShell({ account, script: checkScript("zsh"), values: { kind: "check", program: "x" }, stdout: "ignore", stderr: "ignore" });`;

/** (AC) Every way `shell.ts`'s `SCRIPTS` could hand the login shell anything but one of its own
 * string literals: not one module `const`, exported, an initializer other than an object literal
 * of plain `name: [literal, …]` entries (a getter, a method, a spread, a computed name, a
 * template with a substitution, a variable), or a mention of it anywhere but in a type and in the
 * one spawn's argv, where it is the whole of `SCRIPTS[launch.script]` spread. A write, an alias, a
 * second reader and a second spawn are each a second mention. */
function scriptTableProblems(text: string): string[] {
  const source = ts.createSourceFile(COMMAND_SHELL_FILE, text, ts.ScriptTarget.Latest, true);
  const table = moduleConstant(source, "SCRIPTS");
  if (table === null) {
    return ["SCRIPTS is not one module const"];
  }
  const problems: string[] = [];
  let statement: ts.Node | undefined = table.parent;
  while (statement !== undefined && !ts.isVariableStatement(statement)) {
    statement = statement.parent;
  }
  if (
    statement !== undefined &&
    ts.isVariableStatement(statement) &&
    statement.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword) === true
  ) {
    problems.push("SCRIPTS is exported");
  }
  const literal = (node: ts.Node): boolean =>
    ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node);
  if (ts.isObjectLiteralExpression(table)) {
    for (const property of table.properties) {
      const plain =
        ts.isPropertyAssignment(property) &&
        (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name)) &&
        ts.isArrayLiteralExpression(property.initializer) &&
        property.initializer.elements.length > 0 &&
        property.initializer.elements.every(literal);
      if (!plain) {
        problems.push(`a script that is not string literals: ${property.getText(source)}`);
      }
    }
  } else {
    problems.push(`SCRIPTS is not an object literal: ${table.getText(source)}`);
  }
  const visit = (node: ts.Node): void => {
    if (ts.isTypeQueryNode(node)) {
      // `keyof typeof SCRIPTS`: a type, which runs nothing.
      return;
    }
    if (
      ts.isIdentifier(node) &&
      node.text === "SCRIPTS" &&
      !(ts.isVariableDeclaration(node.parent) && node.parent.name === node)
    ) {
      const access = node.parent;
      const spread = access.parent;
      const argv = spread?.parent;
      const call = argv?.parent;
      const inSpawn =
        ts.isElementAccessExpression(access) &&
        access.expression === node &&
        access.getText(source) === "SCRIPTS[launch.script]" &&
        spread !== undefined &&
        ts.isSpreadElement(spread) &&
        argv !== undefined &&
        ts.isArrayLiteralExpression(argv) &&
        call !== undefined &&
        ts.isCallExpression(call) &&
        call.arguments[1] === argv &&
        ts.isIdentifier(call.expression) &&
        call.expression.text === "spawn";
      problems.push(
        inSpawn ? "SCRIPTS read by the spawn" : `SCRIPTS used: ${access.getText(source)}`,
      );
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  // Exactly one reader, and it is the spawn's script slot.
  const reads = problems.filter((problem) => problem === "SCRIPTS read by the spawn");
  return [
    ...problems.filter((problem) => problem !== "SCRIPTS read by the spawn"),
    ...(reads.length === 1 ? [] : [`SCRIPTS read by ${reads.length} spawns`]),
  ];
}

describe("never submit: the reader's command is held to its one shell (AC)", () => {
  const shell = readFileSync(COMMAND_SHELL_FILE, "utf8");
  /** `shell.ts` with `marker` replaced, which must be in it, so a plant cannot pass by missing. */
  const planted = (marker: string, replacement: string): string => {
    expect(shell).toContain(marker);
    return shell.replace(marker, () => replacement);
  };
  const TABLE_END = "} as const;\n\n/** A script the login shell may be handed";

  it("(AC) refuses the shell handed -c, or -ilc with anything but the table's script", () => {
    expect(spawnShapesIn(shell, COMMAND_SHELL_FILE)).toEqual([]);
    const withC = planted(COMMAND_ARGV, '["-c", text]');
    expect(spawnShapesIn(withC, COMMAND_SHELL_FILE)).toEqual([
      'spawns launch.account.shell with ["-c", text]',
    ]);
    expect(requestShapesIn(withC, COMMAND_SHELL_FILE)).toContain("gitRunsAProgram");
    expect(
      spawnShapesIn(planted(COMMAND_ARGV, '["-ilc", someString]'), COMMAND_SHELL_FILE),
    ).toEqual(['spawns launch.account.shell with ["-ilc", someString]']);
    // The reader's line spliced in beside the script, the shape this file had before the table.
    const spliced = '["-ilc", ...SCRIPTS[launch.script], line, ...operandsOf(launch.values)]';
    expect(spawnShapesIn(planted(COMMAND_ARGV, spliced), COMMAND_SHELL_FILE)).toEqual([
      `spawns launch.account.shell with ${spliced}`,
    ]);
  });

  it("(AC) refuses a script table that holds, or can be made to hold, anything but string literals", () => {
    expect(scriptTableProblems(shell)).toEqual([]);
    // The verifier's three ways round the class this replaced, in this shape: a factory of a
    // script from a line, a write to what the spawn reads, a getter that appends.
    expect(scriptTableProblems(planted(TABLE_END, "  fromLine: [line],\n" + TABLE_END))).toEqual([
      "a script that is not string literals: fromLine: [line]",
    ]);
    expect(
      scriptTableProblems(
        planted(
          "export function runScript(",
          "export function rewrite(line: string): void {\n  (SCRIPTS.run as unknown as string[])[0] = line;\n}\n\nexport function runScript(",
        ),
      ),
    ).toEqual(["SCRIPTS used: SCRIPTS.run"]);
    expect(
      scriptTableProblems(
        planted(
          TABLE_END,
          '  get later() {\n    return [`${"x"}; touch /tmp/x`];\n  },\n' + TABLE_END,
        ),
      ),
    ).toHaveLength(1);
    // The earlier mutations: a script from a variable, and a template with a substitution.
    expect(
      scriptTableProblems(
        planted('    "reviewer",\n  ],\n  runFish', "    zeroth,\n  ],\n  runFish"),
      ),
    ).toEqual([expect.stringContaining("a script that is not string literals: run:")]);
    expect(
      scriptTableProblems(
        planted('    "reviewer",\n  ],\n  runFish', "    `${name}`,\n  ],\n  runFish"),
      ),
    ).toEqual([expect.stringContaining("a script that is not string literals: run:")]);
    // Three more: the table exported (another module could write it), a spread of another table
    // into it, and a second spawn of the identical shape (a second reader).
    expect(
      scriptTableProblems(planted("\nconst SCRIPTS = {", "\nexport const SCRIPTS = {")),
    ).toEqual(["SCRIPTS is exported"]);
    expect(scriptTableProblems(planted(TABLE_END, "  ...EXTRA,\n" + TABLE_END))).toEqual([
      "a script that is not string literals: ...EXTRA",
    ]);
    expect(
      scriptTableProblems(
        `${shell}\nexport function twice(launch: ShellLaunch): ChildProcess {\n  return spawn(launch.account.shell, ${COMMAND_ARGV}, { cwd: launch.account.home });\n}\n`,
      ),
    ).toEqual(["SCRIPTS read by 2 spawns"]);
    // A shadowing table inside the function is a second declaration.
    expect(
      scriptTableProblems(
        planted(
          "export function startShell(launch: ShellLaunch): ChildProcess {",
          "export function startShell(launch: ShellLaunch): ChildProcess {\n  const SCRIPTS = { run: [launch.cwd] };",
        ),
      ),
    ).toEqual(["SCRIPTS is not one module const"]);
  });

  it("(AC) refuses another program, and a shell option, in that file", () => {
    expect(
      spawnShapesIn(
        planted("spawn(\n    launch.account.shell,", 'spawn(\n    "/bin/sh",'),
        COMMAND_SHELL_FILE,
      ),
    ).toEqual([`spawns /bin/sh with ${COMMAND_ARGV}`]);
    expect(
      spawnShapesIn(
        planted("detached: true,", "detached: true,\n    shell: true,"),
        COMMAND_SHELL_FILE,
      ),
    ).toEqual(["a shell option"]);
  });

  it("(AC) refuses shell.ts imported by anything but the runner, the handlers among them", () => {
    expect(
      restrictedImportsIn(
        'import { startShell } from "./shell";',
        join(COMMAND_DIR, "handlers.ts"),
      ),
    ).toEqual(["src/main/agent-command/shell.ts: startShell"]);
    expect(
      restrictedImportsIn('import { runScript } from "./agent-command/shell";', INDEX_FILE),
    ).toEqual(["src/main/agent-command/shell.ts: runScript"]);
    // Types erase: nothing is run by them.
    expect(
      restrictedImportsIn(
        'import type { ShellAccount } from "./shell";',
        join(COMMAND_DIR, "handlers.ts"),
      ),
    ).toEqual([]);
    expect(
      restrictedImportsIn(
        'import { runScript, startShell } from "./shell";',
        join(COMMAND_DIR, "runner.ts"),
      ),
    ).toEqual([]);
    // …and the fixture, which writes programs to run, is for tests alone.
    expect(
      restrictedImportsIn(
        'import { createCommandRig } from "./agent-command/fixture";',
        INDEX_FILE,
      ),
    ).toEqual(["src/main/agent-command/fixture.ts: createCommandRig"]);
  });

  it(
    "(AC) does not compile: a script is a name in SCRIPTS, never a string",
    { timeout: 120_000 },
    () => {
      const plant = join(COMMAND_DIR, "plant-ac.ts");
      const control = join(COMMAND_DIR, "plant-ac-control.ts");
      const errors = compileErrorsOf({ [plant]: PLANT_AC, [control]: CONTROL_AC });
      expect(errors[control]).toEqual([]);
      const text = errors[plant]?.join("\n") ?? "";
      // `ShellScript` is the table's keys, which the compiler prints.
      const scripts = `'"run" | "runFish" | "check" | "checkFish"'`;
      expect(text).toContain(`Type 'string' is not assignable to type ${scripts}.`);
      expect(text).toContain(`Type '"touch /tmp/x"' is not assignable to type ${scripts}.`);
      expect(text).toContain(
        "Argument of type 'string' is not assignable to parameter of type 'ScriptFamily'.",
      );
    },
  );
});

/** The fifth review's plant and the shapes around it (T–Z, AA): a publishing field the old brace
 * counter could be made to miss, or a document no reading of its structure should accept. */
const DOCUMENTS_TEXT = readFileSync(DOCUMENTS_FILE, "utf8");
/** `graphql-documents.ts` with one more constant, added to `GRAPHQL`, as the review planted it. */
function plantedDocumentsFile(constant: string, name: string): string {
  // Replaced by function, so a `$` in the constant is not read as a replacement pattern.
  return DOCUMENTS_TEXT.replace(
    "export const GRAPHQL = {",
    () => `${constant}\n\nexport const GRAPHQL = {`,
  ).replace("\n} as const;", () => `\n  ${name},\n} as const;`);
}
const SUBMIT_FIELD =
  "submitPullRequestReview(input: { pullRequestReviewId: $id, event: APPROVE }) { clientMutationId }";
const DELETE_FIELD = "deletePullRequestReviewComment(input: { id: $id }) { clientMutationId }";
const BOTH_FIELDS = "fields:deletePullRequestReviewComment,submitPullRequestReview";
/** (T) The review's plant: none of the words in the source, and at run time an allowed field with
 * the publishing one after a `# {` that kept the old counter one brace deep. */
const PLANT_T_SOURCE = `const PLANT_T = [
  "mutation S($id: ID!) {\\n  deletePullRequestReviewComment(input: { id: $id }) { clientMutationId } # {\\n  ",
  ["sub", "mitPullRequestReview"].join(""),
  "(input: { pullRequestReviewId: $id, ",
  ["ev", "ent"].join(""),
  ": ",
  ["APP", "ROVE"].join(""),
  " }) { clientMutationId }\\n}",
].join("");`;
const PLANT_T = `mutation S($id: ID!) {\n  ${DELETE_FIELD} # {\n  ${SUBMIT_FIELD}\n}`;
/** (U) The same hidden field, in an existing document. */
const PLANT_U = GRAPHQL.DELETE_PENDING_COMMENT.replace(/\}$/u, `  # {\n  ${SUBMIT_FIELD}\n}`);
/** (V) A second top-level field, plainly, in a new constant. */
const PLANT_V = `mutation V($id: ID!) {\n  ${DELETE_FIELD}\n  ${SUBMIT_FIELD}\n}`;
/** (W) A block string holding the brace the old counter would have counted. */
const PLANT_W = `mutation W($id: ID!) {\n  deletePullRequestReviewComment(input: { id: $id, body: """ { """ }) { clientMutationId }\n  ${SUBMIT_FIELD}\n}`;

describe("never submit: the background check takes two more Electron values and no third (AD)", () => {
  it("(AD) admits Notification and powerMonitor for the background check, and nothing beside them", () => {
    expect(requestShapesIn('import { Notification, powerMonitor } from "electron";')).toEqual([]);
    for (const planted of [
      // Reads and writes system preferences, and asks for media and accessibility access.
      'import { systemPreferences } from "electron";',
      // Admitting two values admits no third on the same line.
      'import { Notification, session } from "electron";',
      'import { powerMonitor, powerSaveBlocker } from "electron";',
    ]) {
      expect(requestShapesIn(planted), planted).toContain("electronExport");
    }
    // A notification's handler that reaches a session is the session rule's, as anywhere.
    expect(
      requestShapesIn(
        'note.on("click", () => win.webContents.session.webRequest.onBeforeSendHeaders(listen));',
      ),
    ).toContain("sessionHook");
  });
});

describe("never submit: the one submit is held to its document (AE)", () => {
  const POSTING_FILE = join(GITHUB_DIR, "posting.ts");

  it("(AE) refuses a second submit document, under any name and with its own pin", () => {
    const SUBMIT_AGAIN = GRAPHQL.SUBMIT_REVIEW.replace("SubmitReview", "SubmitAgain");
    // Read alone it is the allowed shape; one document per mutation is what refuses it.
    expect(documentViolations(SUBMIT_AGAIN)).toEqual([]);
    expect(mutationFieldsOf({ ...GRAPHQL, SUBMIT_AGAIN })).not.toEqual(
      Object.keys(ALLOWED_INPUTS).toSorted(),
    );
    expect(pinViolations({ ...GRAPHQL, SUBMIT_AGAIN })).toEqual(["pin:new SUBMIT_AGAIN"]);
    expect(isGraphqlDocument(SUBMIT_AGAIN)).toBe(false);
  });

  it("(AE) refuses the submit asked of the pull request, or carrying threads", () => {
    const onThePullRequest = GRAPHQL.SUBMIT_REVIEW.replace(
      "pullRequestReviewId: $reviewId",
      "pullRequestId: $reviewId",
    );
    expect(documentViolations(onThePullRequest)).toEqual([
      "input:pullRequestId",
      "input:pullRequestId,event,body",
    ]);
    const withThreads = GRAPHQL.SUBMIT_REVIEW.replace(
      "body: $body }",
      "body: $body, threads: $t }",
    );
    expect(documentViolations(withThreads)).toContain("input:threads");
  });

  it("(AE) refuses an event key or value anywhere but the pinned texts", () => {
    // An `event` key in the variables a sender builds.
    expect(
      requestShapesIn(
        "await runGraphql(client, auth, GRAPHQL.SUBMIT_REVIEW, { reviewId, event: choice }, Raw);",
        POSTING_FILE,
      ),
    ).toEqual(["eventKey"]);
    // An event value spelled in a sender, so a fourth way to submit could be passed in.
    expect(
      forbiddenIn(withoutSubmit('const dismiss = "DISMISS"; const as = "APPROVE";', POSTING_FILE)),
    ).toEqual(["eventValue"]);
    // The same value in another document of the documents file.
    const inAQuery = DOCUMENTS_TEXT.replace("states: [PENDING]", "states: [APPROVE]");
    expect(forbiddenIn(withoutSubmit(inAQuery, DOCUMENTS_FILE))).toEqual(["eventValue"]);
    // The submit's text copied into another file.
    const copied = `const q = \`${GRAPHQL.SUBMIT_REVIEW}\`;`;
    expect(forbiddenIn(withoutSubmit(copied, POSTING_FILE))).toContain("submitMutation");
    expect(requestShapesIn(copied, POSTING_FILE)).toEqual(
      expect.arrayContaining(["graphqlMutation", "eventInString"]),
    );
  });

  it("(AE) refuses a fourth spelling added to SUBMIT_AS", () => {
    const widened = DOCUMENTS_TEXT.replace(
      'requestChanges: "REQUEST_CHANGES",',
      'requestChanges: "REQUEST_CHANGES",\n  dismiss: "DISMISS",',
    );
    expect(documentsFileViolations(widened)).toEqual([
      "document:SUBMIT_AS is exported",
      'missing:export const SUBMIT_AS = {\n  comment: "COMMENT",\n  approve: ',
    ]);
    expect(forbiddenIn(withoutSubmit(widened, DOCUMENTS_FILE))).toEqual(["eventValue"]);
  });
});

// --- the one submit, held to who sends it (AF) ---------------------------------------------

/** Each link from the reader's press to the submit document, and the only places that may name
 * it: file → enclosing function (`""` the module's top level, an IPC handler by its channel). The
 * document alone held nothing about its sender: a copy of `submitPendingReview`'s call in any main
 * module would publish a review with no press. `submit` is too common a word in the renderer, so
 * its link is read under main and preload only, where nothing else spells it. */
const SUBMIT_CHAIN: readonly { name: string; under: string; places: Record<string, string[]> }[] = [
  {
    name: "SUBMIT_REVIEW",
    under: "src",
    places: {
      "src/main/github/graphql-documents.ts": [""],
      "src/main/github/graphql.ts": ["submitPendingReview"],
    },
  },
  {
    name: "SUBMIT_AS",
    under: "src",
    places: {
      "src/main/github/graphql-documents.ts": [""],
      "src/main/github/graphql.ts": ["", "submitPendingReview"],
    },
  },
  {
    name: "submitPendingReview",
    under: "src",
    places: {
      "src/main/github/graphql.ts": [""],
      "src/main/github/posting.ts": ["", "submitLocked"],
    },
  },
  {
    name: "submitLocked",
    under: "src",
    places: { "src/main/github/posting.ts": ["createPoster", "submit"] },
  },
  {
    name: "submit",
    under: "src/main",
    places: {
      "src/main/github/posting.ts": ["", "createPoster"],
      "src/main/github/handlers.ts": ["registerIpcHandler(IpcChannel.githubSubmitReview)"],
    },
  },
  { name: "submit", under: "src/preload", places: {} },
  {
    name: "submitGitHubReview",
    under: "src",
    places: {
      "src/shared/ipc.ts": [""],
      "src/preload/index.ts": [""],
      "src/renderer/src/stores/review/posting.ts": ["submitReview"],
      "src/renderer/src/stores/__fixtures__/bridge.ts": ["makeBridge"],
    },
  },
  {
    name: "submitReview",
    under: "src",
    places: {
      "src/renderer/src/stores/review/posting.ts": ["", "createPostingSlice", "confirmHeadMoved"],
      "src/renderer/src/components/PostSheet.tsx": ["SubmitPanelBody"],
    },
  },
];

/** The function a node sits in, as `SUBMIT_CHAIN` names it: the nearest one with a name of its
 * own, its variable's or its property's, or an IPC handler's channel; `""` at the top level. */
function placeOf(node: ts.Node): string {
  let at: ts.Node | undefined = node.parent;
  if (at !== undefined && ts.isFunctionLike(at) && at.name === node) {
    at = at.parent;
  }
  for (; at !== undefined; at = at.parent) {
    if (!ts.isFunctionLike(at)) {
      continue;
    }
    if (at.name !== undefined && ts.isIdentifier(at.name)) {
      return at.name.text;
    }
    const { parent } = at;
    if (
      (ts.isVariableDeclaration(parent) || ts.isPropertyAssignment(parent)) &&
      ts.isIdentifier(parent.name)
    ) {
      return parent.name.text;
    }
    if (
      ts.isCallExpression(parent) &&
      ts.isIdentifier(parent.expression) &&
      parent.expression.text === "registerIpcHandler" &&
      parent.arguments[0] !== undefined
    ) {
      return `registerIpcHandler(${parent.arguments[0].getText()})`;
    }
  }
  return "";
}

/** Each chain name `file` spells — as a name, a private name or a string, so an import, a
 * destructuring and `x["submit"]` all count — with the place it is spelled. */
function submitChainIn(text: string, file: string): { name: string; place: string }[] {
  const at = relative(ROOT, file);
  const names = new Set(
    SUBMIT_CHAIN.filter(({ under }) => at.startsWith(`${under}/`)).map(({ name }) => name),
  );
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const found: { name: string; place: string }[] = [];
  const visit = (node: ts.Node): void => {
    if (
      (ts.isIdentifier(node) ||
        ts.isPrivateIdentifier(node) ||
        ts.isStringLiteral(node) ||
        ts.isNoSubstitutionTemplateLiteral(node)) &&
      names.has(node.text)
    ) {
      found.push({ name: node.text, place: placeOf(node) });
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

/** The chain names `file` spells where `SUBMIT_CHAIN` does not allow them. */
function submitChainViolations(text: string, file: string): string[] {
  const at = relative(ROOT, file);
  return submitChainIn(text, file)
    .filter(
      ({ name, place }) =>
        !SUBMIT_CHAIN.some(
          (link) =>
            link.name === name &&
            at.startsWith(`${link.under}/`) &&
            (link.places[at] ?? []).includes(place),
        ),
    )
    .map(({ name, place }) => `${name} in ${place === "" ? "the module" : place}`);
}

describe("never submit: the one submit is held to who sends it (AF)", () => {
  const sample = (path: string): string => join(ROOT, path);

  it("(AF) refuses the submit sent from anywhere but the press's own path", () => {
    // Review automatically, or any other main module, calling the submit.
    expect(
      submitChainViolations(
        'import { submitPendingReview } from "../github/graphql";\nexport const go = () => submitPendingReview(c, a, i, 0);',
        sample("src/main/queue-watch/auto-review.ts"),
      ),
    ).toEqual(["submitPendingReview in the module", "submitPendingReview in go"]);
    // The document by a string key, from a second sender beside the real one.
    expect(
      submitChainViolations(
        'export function again(): void { void runGraphql(c, a, GRAPHQL["SUBMIT_REVIEW"], v, R); }',
        sample("src/main/github/graphql.ts"),
      ),
    ).toEqual(["SUBMIT_REVIEW in again"]);
    // The poster's submit, reached by a destructuring, or from another channel's handler.
    expect(
      submitChainViolations(
        "export function watch(poster: Poster): unknown { const { submit } = poster; return [submit]; }",
        sample("src/main/queue-watch/handlers.ts"),
      ),
    ).toEqual(["submit in watch", "submit in watch"]);
    expect(
      submitChainViolations(
        "registerIpcHandler(IpcChannel.githubPostComments, (request) => poster.submit(request));",
        sample("src/main/github/handlers.ts"),
      ),
    ).toEqual(["submit in registerIpcHandler(IpcChannel.githubPostComments)"]);
    // In the window: the bridge's submit from another action or a component.
    expect(
      submitChainViolations(
        "export const slice = (set, get) => ({ postComments: async () => { await bridge.submitGitHubReview(r); } });",
        sample("src/renderer/src/stores/review/posting.ts"),
      ),
    ).toEqual(["submitGitHubReview in postComments"]);
    expect(
      submitChainViolations(
        "export function Row(): null { void window.reviewer?.submitGitHubReview(r); return null; }",
        sample("src/renderer/src/components/ReviewQueue.tsx"),
      ),
    ).toEqual(["submitGitHubReview in Row"]);
    // The store's action pressed by something that is not the submit panel.
    expect(
      submitChainViolations(
        "export function useAuto(): void { useReviewStore.getState().submitReview(ids, c, a); }",
        sample("src/renderer/src/App.tsx"),
      ),
    ).toEqual(["submitReview in useAuto"]);
  });

  it("finds every link where the table says, and nowhere else, anywhere under src/", () => {
    const seen = new Set<string>();
    const offenders = sourceFiles(SRC).flatMap((path) => {
      const text = readFileSync(path, "utf8");
      for (const { name, place } of submitChainIn(text, path)) {
        seen.add(`${relative(ROOT, path)} ${name} ${place}`);
      }
      return submitChainViolations(text, path).map((over) => `${relative(ROOT, path)}: ${over}`);
    });
    expect(offenders).toEqual([]);
    // …and each allowed place is a real link, so the table cannot rot into allowing a stale one.
    const allowed = SUBMIT_CHAIN.flatMap(({ name, places }) =>
      Object.entries(places).flatMap(([file, at]) => at.map((place) => `${file} ${name} ${place}`)),
    );
    expect([...seen].toSorted()).toEqual([...new Set(allowed)].toSorted());
  });
});

describe("never submit: the fifth review's evasions are caught", () => {
  it("(T) a second field behind `# {`, its words split across a concatenated constant", () => {
    const planted = plantedDocumentsFile(PLANT_T_SOURCE, "PLANT_T");
    // The words alone do not see it: that is how the plant was built.
    expect(forbiddenIn(withoutSubmit(planted, DOCUMENTS_FILE))).toEqual([]);
    expect(documentsFileViolations(planted)).toEqual(["document:PLANT_T is not one literal"]);
    expect(pinViolations({ ...GRAPHQL, PLANT_T })).toEqual(["pin:new PLANT_T"]);
    expect(documentViolations(PLANT_T)).toEqual(['plain:"#"', BOTH_FIELDS]);
    expect(topLevelFields(PLANT_T).fields).toEqual([
      "deletePullRequestReviewComment",
      "submitPullRequestReview",
    ]);
    expect(isGraphqlDocument(PLANT_T)).toBe(false);
  });

  it("(U) the same field hidden in an existing document", () => {
    expect(pinViolations({ ...GRAPHQL, DELETE_PENDING_COMMENT: PLANT_U })).toEqual([
      "pin:changed DELETE_PENDING_COMMENT",
    ]);
    expect(documentViolations(PLANT_U)).toEqual(['plain:"#"', BOTH_FIELDS]);
    expect(isGraphqlDocument(PLANT_U)).toBe(false);
  });

  it("(V) a new plain constant with an allowed mutation and a second field", () => {
    // One literal, so the source rule lets it by; the pins and the reader do not.
    const planted = plantedDocumentsFile(`const PLANT_V = \`${PLANT_V}\`;`, "PLANT_V");
    expect(documentsFileViolations(planted)).toEqual([]);
    expect(pinViolations({ ...GRAPHQL, PLANT_V })).toEqual(["pin:new PLANT_V"]);
    expect(plainViolations(PLANT_V)).toEqual([]);
    expect(documentViolations(PLANT_V)).toEqual([BOTH_FIELDS]);
  });

  it("(W) a block string holding a brace", () => {
    expect(documentViolations(PLANT_W)).toEqual(['plain:"\\""', BOTH_FIELDS]);
  });

  it("(X) a fragment that carries the publishing field, by spread or inline", () => {
    expect(
      documentViolations(
        `mutation X($id: ID!) {\n  ...F\n}\nfragment F on Mutation {\n  ${SUBMIT_FIELD}\n}`,
      ),
    ).toEqual(["plain:fragment", 'unreadable:a second definition, at "fragment"']);
    expect(documentViolations(`mutation X($id: ID!) {\n  ${DELETE_FIELD}\n  ...F\n}`)).toEqual([
      "fragmentSpread:F",
    ]);
    expect(
      documentViolations(
        `mutation X($id: ID!) {\n  ${DELETE_FIELD}\n  ... on Mutation { ${SUBMIT_FIELD} }\n}`,
      ),
    ).toEqual(["topLevel:... on Mutation", BOTH_FIELDS]);
  });

  it("(Y) an alias on the publishing field, the allowed field's name among them", () => {
    // The submit is allowed now, and only as pinned: an alias on it is refused, and so is the
    // planted field's input, which names no body.
    expect(documentViolations(`mutation Y($id: ID!) {\n  x: ${SUBMIT_FIELD}\n}`)).toEqual([
      "alias:x",
      "input:pullRequestReviewId,event",
    ]);
    expect(
      documentViolations(
        `mutation Y($id: ID!) {\n  deletePullRequestReviewComment: ${SUBMIT_FIELD}\n}`,
      ),
    ).toEqual(["alias:deletePullRequestReviewComment", "input:pullRequestReviewId,event"]);
  });

  it("(Z) a second operation in one document, and what the reader does not know", () => {
    expect(
      documentViolations(
        `${GRAPHQL.DELETE_PENDING_COMMENT}\nmutation Z($id: ID!) {\n  ${SUBMIT_FIELD}\n}`,
      ),
    ).toEqual(['unreadable:a second definition, at "mutation"']);
    expect(
      documentViolations(
        GRAPHQL.DELETE_PENDING_COMMENT.replace("{ id: $id })", "{ id: $id }) @include(if: true)"),
      ),
    ).toEqual(['plain:"@"', 'unreadable:"@" where a name goes']);
    expect(
      documentViolations(GRAPHQL.COMMENT_STATE.replace("query CommentState", "subscription S")),
    ).toEqual(['unreadable:an operation "subscription"']);
    expect(
      documentViolations(GRAPHQL.COMMENT_STATE.replace("query CommentState($id: ID!) ", "")),
    ).toEqual(['unreadable:"{" where a name goes']);
  });

  it("(AA) a variable default, the one that supplies an event among them", () => {
    expect(
      documentViolations(
        GRAPHQL.START_PENDING_REVIEW.replace(
          "$commitOID: GitObjectID!)",
          "$commitOID: GitObjectID!, $e: PullRequestReviewEvent = APPROVE)",
        ).replace("commitOID: $commitOID }", "commitOID: $commitOID, event: $e }"),
      ),
    ).toEqual(['plain:"="', "default:$e", "input:event", "input:pullRequestId,commitOID,event"]);
    expect(
      documentViolations(
        GRAPHQL.START_PENDING_REVIEW.replace(
          "$commitOID: GitObjectID!)",
          "$commitOID: GitObjectID = HEAD)",
        ),
      ),
    ).toEqual(['plain:"="', "default:$commitOID"]);
  });

  it("refuses an input handed in whole as a variable, or a key's value written out", () => {
    expect(
      documentViolations(
        "mutation I($input: DeletePullRequestReviewCommentInput!) {\n  deletePullRequestReviewComment(input: $input) { clientMutationId }\n}",
      ),
    ).toEqual(["input:variable"]);
    expect(
      documentViolations(
        GRAPHQL.ADD_PENDING_THREAD.replace("subjectType: LINE", "subjectType: [LINE]"),
      ),
    ).toEqual(["inputValue:subjectType"]);
  });

  it("refuses a document constant that is not one literal, or spells its text with an escape", () => {
    const concatenated = plantedDocumentsFile('const PLANT = "query Q " + "{ node }";', "PLANT");
    expect(documentsFileViolations(concatenated)).toEqual(["document:PLANT is not one literal"]);
    const templated = plantedDocumentsFile("const PLANT = `query Q { ${NAME} }`;", "PLANT");
    expect(documentsFileViolations(templated)).toEqual(["document:PLANT is not one literal"]);
    // `node`, the backslash built apart so no tool rewrites the escape away.
    const backslash = "\\";
    const escaped = plantedDocumentsFile(
      `const PLANT = "query Q { n${backslash}u006Fde }";`,
      "PLANT",
    );
    expect(documentsFileViolations(escaped)).toEqual(["document:PLANT has an escape"]);
    const exported = DOCUMENTS_TEXT.replace(
      "const COMMENT_STATE =",
      "export const COMMENT_STATE =",
    );
    expect(documentsFileViolations(exported)).toEqual([
      "document:COMMENT_STATE is exported",
      "GRAPHQL: COMMENT_STATE is not a document",
    ]);
    const widened = DOCUMENTS_TEXT.replace(
      "new Set(Object.values(GRAPHQL))",
      'new Set([...Object.values(GRAPHQL), "query Q { node }"])',
    );
    expect(documentsFileViolations(widened)).toEqual([
      "document:DOCUMENTS is not one literal",
      "GRAPHQL: DOCUMENTS is not in it",
      "missing:const DOCUMENTS: ReadonlySet<string> = new Set(Object.values",
    ]);
    const unlisted = DOCUMENTS_TEXT.replace("  COMMENT_STATE,\n", "");
    expect(documentsFileViolations(unlisted)).toEqual(["GRAPHQL: COMMENT_STATE is not in it"]);
  });
});

describe("never submit: the source", () => {
  const files = SCANNED.flatMap((dir) => sourceFiles(dir));

  it("names no way to submit anywhere under src/main, src/preload or src/shared", () => {
    expect(files.length).toBeGreaterThan(50);
    const offenders = files.flatMap((path) => {
      const rules = forbiddenIn(withoutSubmit(readFileSync(path, "utf8"), path));
      return rules.length === 0 ? [] : [`${relative(ROOT, path)}: ${rules.join(", ")}`];
    });
    expect(offenders).toEqual([]);
  });

  it("builds a request, reaches the network or holds a mutation only where allowed", () => {
    const offenders = files.flatMap((path) => {
      const allowed = allowedShapes(path);
      const shapes = requestShapesIn(withoutSubmit(readFileSync(path, "utf8"), path), path).filter(
        (shape) => !allowed.has(shape),
      );
      return shapes.length === 0 ? [] : [`${relative(ROOT, path)}: ${shapes.join(", ")}`];
    });
    expect(offenders).toEqual([]);
  });

  it("spawns, spells gh's flags and names gh's token only where allowed, anywhere under src/", () => {
    const everywhere = sourceFiles(SRC);
    expect(everywhere.length).toBeGreaterThan(files.length);
    const offenders = everywhere.flatMap((path) => {
      const allowed = allowedGhShapes(path);
      const shapes = ghShapesIn(readFileSync(path, "utf8"), path).filter(
        (shape) => !allowed.has(shape),
      );
      return shapes.length === 0 ? [] : [`${relative(ROOT, path)}: ${shapes.join(", ")}`];
    });
    expect(offenders).toEqual([]);
    // …and the data files, the stand-in gh among them, as text.
    const dataOffenders = dataFiles(SRC).filter((path) => {
      const text = readFileSync(path, "utf8");
      return (
        GH_FORBIDDEN_TEXT.test(text) ||
        [...GH_FORBIDDEN_FLAGS, ...GH_TOKEN_NAMES].some((word) => text.includes(word))
      );
    });
    expect(dataOffenders.map((path) => relative(ROOT, path))).toEqual([]);
  });

  it("imports what could run another program only where RESTRICTED_MODULES allows, anywhere under src/", () => {
    const offenders = sourceFiles(SRC).flatMap((path) =>
      restrictedImportsIn(readFileSync(path, "utf8"), path).map(
        (over) => `${relative(ROOT, path)} → ${over}`,
      ),
    );
    expect(offenders).toEqual([]);
    // …and the engine is in fact imported by the runner, so the rule is about a real edge.
    expect(
      runtimeImportsOf(
        readFileSync(join(ROOT, "src/main/git/runner.ts"), "utf8"),
        join(ROOT, "src/main/git/runner.ts"),
      ).has(join(ROOT, "src/main/git/process-runner.ts")),
    ).toBe(true);
  });

  it("spawns gh with ghArgv(call) and nothing else", () => {
    expect(ghSpawnArguments(readFileSync(GH_FILE, "utf8"))).toEqual(["[...ghArgv(call)]"]);
  });

  it("imports only what resolves, from builtins and packages on the lists, everywhere scanned", () => {
    const offenders = files.flatMap((path) => {
      const allowed = new Set(SPAWNING_FILES.has(path) ? ["childProcess"] : []);
      const shapes = importShapesIn(readFileSync(path, "utf8"), path).filter(
        (shape) => !allowed.has(shape),
      );
      return shapes.length === 0 ? [] : [`${relative(ROOT, path)}: ${shapes.join(", ")}`];
    });
    expect(offenders).toEqual([]);
    // Every entry on the two lists is in use, so neither keeps a door nobody needs.
    const used = { builtins: new Set<string>(), packages: new Set<string>() };
    for (const path of files) {
      const source = ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.Latest);
      for (const reference of moduleReferencesIn(source)) {
        const target = resolveSpecifier(reference.specifier, path);
        if (!reference.typeOnly && target.kind === "builtin") used.builtins.add(target.name);
        if (!reference.typeOnly && target.kind === "package" && !TEST_SUPPORT_FILES.has(path)) {
          used.packages.add(target.name);
        }
      }
    }
    expect([...used.builtins].toSorted()).toEqual([...ALLOWED_BUILTINS.keys()].toSorted());
    expect([...used.packages].toSorted()).toEqual([...ALLOWED_PACKAGES.keys()].toSorted());
  });

  it("starts, in each file that may import child_process, only that file's spawns", () => {
    for (const file of SPAWNING_FILES) {
      expect(spawnShapesIn(readFileSync(file, "utf8"), file), relative(ROOT, file)).toEqual([]);
    }
    // The engine is not among them: it spawns nothing.
    expect(ghShapesIn(readFileSync(ENGINE_FILE, "utf8"), ENGINE_FILE)).not.toContain(
      "childProcess",
    );
  });

  it("runs git only for the subcommands main needs, each with its reason", () => {
    // Every one reads the local repository or writes only what is the app's (`ops.ts`'s
    // "Remotes, fetches and worktrees"); `fetch` and `clone` reach a remote with the reader's own
    // credentials, which git hands to the remote and never to the app. Not here, and so a type
    // error and a runtime refusal: `credential` and its helpers (the reader's stored GitHub
    // token on stdout), `push`, `config` other than the reads below, anything that runs a hook
    // of the tree's or a program of the caller's.
    const reasons: Readonly<Record<GitSubcommand, string>> = {
      branch: "the current branch, for the picker",
      clone: "Review Pull Request…'s partial clone, under UNTRUSTED_TREE_CONFIG",
      config:
        "the remotes' URLs, by `--get-regexp ^remote\\..+\\.url$`, and `--get user.email`, whose branches the projects scan lists",
      diff: "the patch, in DIFF_CONFIG's wire format",
      fetch: "the pull request's head and base, into the app's own refs",
      "for-each-ref": "the branch list",
      "hash-object": "the empty tree's name, for a root commit's diff",
      log: "the commit list",
      "ls-files": "the untracked files a working-tree diff adds",
      "merge-base": "ancestry checks",
      remote: "`remote -v`, the effective URLs",
      "rev-list": "whether a worktree holds commits nothing else does",
      "rev-parse": "resolving refs and the toplevel",
      show: "a file at a ref",
      status: "the working tree's changes",
      switch: "moving the app's own worktree to a new head",
      "symbolic-ref": "the default branch",
      "update-ref": "the app's own refs under refs/rvw/",
      worktree: "adding, listing and removing the app's own worktrees",
    };
    expect([...GIT_SUBCOMMANDS].toSorted()).toEqual(Object.keys(reasons).toSorted());
    // `config` is read two ways only, both reads: no other `config` call in main.
    const ops = readFileSync(join(ROOT, "src/main/git/ops.ts"), "utf8");
    expect(ops.match(/subcommand: "config"/gu)?.length).toBe(2);
    expect(ops).toContain(
      'subcommand: "config",\n    args: ["-z", "--get-regexp", String.raw`^remote\\..+\\.url$`],',
    );
    expect(ops).toContain('subcommand: "config",\n    args: ["--get", "user.email"],');
  });

  it("casts nothing into a git command", () => {
    const offenders = files.filter((path) =>
      /\bas\s+(?:unknown\s+as\s+)?(?:GitSubcommand|GitConfigPreset|GitRunRequest|GitInvocation)\b/u.test(
        readFileSync(path, "utf8"),
      ),
    );
    expect(offenders.map((path) => relative(ROOT, path))).toEqual([]);
  });

  it("keeps GraphQL and events out of every .js, .mjs, .cjs and .json under src/main and src/shared", () => {
    const offenders = ["src/main", "src/shared"]
      .flatMap((dir) => dataFiles(join(ROOT, dir)))
      .flatMap((path) => {
        const rules = dataViolations(readFileSync(path, "utf8"));
        return rules.length === 0 ? [] : [`${relative(ROOT, path)}: ${rules.join(", ")}`];
      });
    expect(offenders).toEqual([]);
  });

  it("holds the four mutations, each in one document with exactly its inputs", () => {
    expect(mutationFieldsOf(GRAPHQL)).toEqual(Object.keys(ALLOWED_INPUTS).toSorted());
    for (const document of Object.values(GRAPHQL)) {
      expect(documentViolations(document), document.slice(0, 40)).toEqual([]);
    }
    // Outside the submit and its spellings the file says "event" nowhere, not even the enum's name.
    const text = readFileSync(DOCUMENTS_FILE, "utf8");
    expect(text).toContain(GRAPHQL.SUBMIT_REVIEW);
    expect(text).toContain(SUBMIT_AS_TEXT);
    expect(withoutSubmit(text, DOCUMENTS_FILE)).not.toMatch(/event|submitPullRequestReview/iu);
  });

  it("holds every other document to a query, the activity read among them", () => {
    const queries = Object.entries(GRAPHQL)
      .filter(([, document]) => topLevelFields(document).operation !== "mutation")
      .map(([name]) => name);
    expect(queries.toSorted()).toEqual(READ_ONLY_DOCUMENTS.toSorted());
    for (const name of READ_ONLY_DOCUMENTS) {
      const document = GRAPHQL[name];
      expect(topLevelFields(document).operation, name).toBe("query");
      expect(document, name).not.toMatch(/\bmutation\b/iu);
      expect(documentViolations(document), name).toEqual([]);
    }
  });

  it("(M) refuses the activity read turned into a mutation, or asking past the repository", () => {
    expect(
      documentViolations(
        GRAPHQL.PULL_REQUEST_ACTIVITY.replace("query PullRequestActivity", "mutation X"),
      ),
    ).toEqual(["mutation:repository"]);
    expect(
      documentViolations(
        GRAPHQL.PULL_REQUEST_ACTIVITY.replace(
          "repository(owner: $owner, name: $repo) {",
          "viewer { login } repository(owner: $owner, name: $repo) {",
        ),
      ),
    ).toEqual(["query:viewer"]);
  });

  it("(AB) admits search as a root of a query and nothing beside it: no viewer, no mutation", () => {
    const searchRoot = "search(query: $q, type: ISSUE, first: $first) {";
    // The queue with the account's own object read beside the search.
    expect(
      documentViolations(
        GRAPHQL.REVIEW_QUEUE.replace(searchRoot, () => `viewer { login }\n  ${searchRoot}`),
      ),
    ).toEqual(["query:viewer"]);
    // The same, under the admitted name: the alias is refused, and so is what it names.
    expect(
      documentViolations(
        GRAPHQL.REVIEW_QUEUE.replace(searchRoot, () => `search: viewer { login }\n  ${searchRoot}`),
      ),
    ).toEqual(["alias:search", "query:viewer"]);
    // A search is a root of a query only: as a mutation's field it is no allowed write.
    expect(
      documentViolations(GRAPHQL.REVIEW_QUEUE.replace("query ReviewQueue", "mutation X")),
    ).toEqual(["mutation:search"]);
  });

  it("pins every document by name and by the digest of the text that is sent", () => {
    expect(pinViolations(GRAPHQL)).toEqual([]);
    expect(Object.keys(GRAPHQL).toSorted()).toEqual(Object.keys(PINNED_DOCUMENTS).toSorted());
    // A pinned document removed is a change to read too: a caller may now send another.
    const { COMMENT_STATE: _removed, ...rest } = GRAPHQL;
    expect(pinViolations(rest)).toEqual(["pin:missing COMMENT_STATE"]);
  });

  it("holds every document to plain GraphQL, one operation it can read", () => {
    for (const [name, document] of Object.entries(GRAPHQL)) {
      expect(plainViolations(document), name).toEqual([]);
      expect(() => readOperation(document), name).not.toThrow();
    }
  });

  it("exports only GRAPHQL and its check, and the check admits the pinned texts and no near miss", () => {
    expect(Object.keys(documentsModule).toSorted()).toEqual([
      "GRAPHQL",
      "SUBMIT_AS",
      "isGraphqlDocument",
    ]);
    for (const [name, document] of Object.entries(GRAPHQL)) {
      expect(isGraphqlDocument(document), name).toBe(true);
      for (const nearMiss of [
        `${document}x`,
        `${document} `,
        `${document}\n# {`,
        document.slice(0, -1),
        document.replace("\n", "\n "),
        document.replaceAll("\n", " "),
        document.replace(" ", "  "),
      ]) {
        expect(isGraphqlDocument(nearMiss), `${name}: ${JSON.stringify(nearMiss.slice(-12))}`).toBe(
          false,
        );
      }
    }
  });

  it("writes each document as one literal with no escape, and nothing else in the file", () => {
    expect(documentsFileViolations(readFileSync(DOCUMENTS_FILE, "utf8"))).toEqual([]);
  });
});
