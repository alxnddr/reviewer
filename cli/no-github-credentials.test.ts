import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { isBuiltin } from "node:module";
import { dirname, join, relative, resolve } from "node:path";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";
import { CLI_GIT_SUBCOMMANDS, git, type CliGitSubcommand } from "./git";

// `rvw` never holds, reads or forwards a GitHub credential, and has no way to reach GitHub at all
// (`next-features.md`, Decisions and C4). `rvw` is what the reader's agents run, so this is the
// line the threat model draws: whatever an agent can make `rvw` do, talking to GitHub is not among
// it. The app posts; the CLI records which pull request a review is of (`--pr`) and stays offline.
//
// Asserted against the source, in the form of `src/renderer/src/dom-ids.test.ts`, because nothing
// else can see it: a `fetch` to a host built from pieces, a `spawnSync("git", ["credential",
// "fill"])` or a `spawnSync("gh", …)` typechecks like anything else. Three review rounds got round
// rules that named the bad words, so the rules are now allow-lists over what `rvw` can do at all —
// a new way out has to be written into one of them, with its reason. Each is proved to bite on
// planted samples below, the plants that got through earlier versions among them.
//
// **The graph.** Every rule reads the modules `rvw` ships: the import graph from `cli/index.ts`,
// each relative specifier resolved by TypeScript under the CLI's own compiler options (so `./x.js`
// is `./x.ts`, as `bun build` takes it), into `src/shared/` and `src/tools/` — not a hand-kept
// list. An import that resolves to nothing fails the walk.
//
//   1. **No network surface, by allow-list.** In the graph: no `fetch`, `XMLHttpRequest`,
//      `WebSocket` or `EventSource` by any spelling (a name, a property, a key); no read of
//      `navigator`, `Bun`, `Deno`, `globalThis`, `global`, or `window`/`self` where the module
//      declares no such name; nothing that runs a string or loads by a value (`eval`, `Function`,
//      any `.constructor`, `createRequire`, `process.binding` and its kin, `import()`/`require()`
//      of a computed name; `require` by any route; `Reflect`, `Proxy`, a prototype or a descriptor;
//      `process[name]`). Node builtins and packages come from `CLI_BUILTINS` and
//      `CLI_PACKAGES`, each entry with its reason and each in use; `http`, `https`, `http2`,
//      `net`, `tls`, `dgram`, `dns`, `inspector`, `worker_threads`, `vm`, `module` and `cluster`
//      are not on it, under either spelling.
//   2. **Every process, exactly.** `child_process` may be bound by name only, to the four calls
//      that take a program and an argv; each call names its program as a literal or a module
//      constant; no `shell` option and no options it cannot read. And each module that spawns is
//      held to its one shape (`SPAWN_SHAPES`): `git` only in `cli/git.ts`, with `["-C", repo,
//      ...args]` after the helper admitted the invocation; `ssh -G` in `ssh-host.ts`; `open` in
//      `launch.ts`. The suite's helpers (`fixtures.ts`, `bundle.setup.ts`) may add `node` and
//      `bun`.
//   3. **git, as a credential oracle.** Every git `rvw` runs goes through `git()`, which takes a
//      subcommand from `CLI_GIT_SUBCOMMANDS` — reads of the local repository, none of which
//      reaches a remote or a credential helper — by type and again at run time (a value typed
//      `any` satisfies any type), with `config` held to `--get branch.<name>.merge`. No string in
//      the graph names `credential`, `askpass` or a git spelling of "run this program", and `-c`,
//      `-u`, `--exec-path`, `--config-env` appear only in `git-diff.ts`'s `DIFF_CONFIG`.
//   4. **The bundle that ships**, `dist/rvw.js` (built once for the suite by `bundle.setup.ts`),
//      for what the graph does not cover: dependencies. The modules it loads at run time — its
//      imports and what it asks of `createRequire`'s `require` — are exactly `BUNDLE_MODULES`.
//      The watched globals it reads (rule 1's, plus `eval`, `Function`, `require`) are exactly
//      `BUNDLE_GLOBALS`, counted: a scope-aware read of the parse, so a local named `self` is
//      not the global. Both survive minification: a module specifier is a string a minifier
//      cannot change, and a free name is one it cannot rename. Beside those, the words: no
//      `api.github.com`, token variable, `Authorization`, `gh auth token`, `hosts.yml`, `graphql`,
//      a string that is `gh` or a `gh` command line, and no more `child_process` than the graph
//      imports. No `src/main/` module either: the bundle is minified, which erases the `// <path>`
//      markers this once read that off, so `scripts/build-cli.mjs` refuses a bundle whose own
//      inputs (`Bun.build`'s metafile) hold one; `appModule` still refuses the words.
//   5. **The words, under `cli/`** — tests included, since a helper that read a token would be the
//      same leak one step removed: no `api.github.com`, `GITHUB_TOKEN` or `GH_TOKEN`.
//
// **What this does not hold.** Held by construction: the program each spawn starts and git's
// subcommand. Held by allow-list: everything else above — what the lists admit is what `rvw` can
// reach, so a list is only as narrow as its entries and their reasons. Not held by any reading of
// the source: an author who also edits this file or its lists; code that writes a program or a
// git configuration to disk and gets an allowed binary to run it — a git hook or `core.fsmonitor`
// in the repository the agent points `rvw` at, a `Match exec` in the reader's ssh config, a
// promisor remote that makes `git diff` or `git cat-file` in a partial clone fetch from GitHub
// with the reader's credentials; the reader's own environment, which every child inherits
// (`GIT_CONFIG_*` set by the agent that runs `rvw` is that agent's to set); and `open` handed a
// URL by a future change to `launch.ts`'s argv, which its shape would refuse but whose `args` this
// test does not read.
// A member read by a computed key off a local alias of a global (`const p = process; p[name]`) is
// not refused; `process[name]` and `Reflect` are. Dependencies' own `.constructor` uses are not counted: zod and yaml use it to tell plain
// objects apart, too often to list.

// A budget of its own, not vitest's 5s default, which is a budget for unit tests: these rules
// read `rvw`'s whole import graph, and the shipped bundle, on the TypeScript AST, so they are
// CPU-bound and their cost grows with the tree and the bundle. Alone, five runs at a load average
// near 20, the slowest (the bundle's modules and globals) took 0.5–0.9s; in full parallel runs of
// `bun run test`, queued behind every other worker on a 10-core machine at load 15 to 60, it took
// 1.2–7.9s and failed the default while passing alone. 60s leaves room for slower CI runners and a
// larger graph. Per file rather than the global default, so a hang elsewhere still fails in 5s —
// `SPAWN_SUITE_TIMEOUT_MS`'s reasoning, and `src/main/github/never-submit.test.ts`'s budget.
vi.setConfig({ testTimeout: 60_000 });

const CLI_ROOT = realpathSync.native(__dirname);
const THIS_FILE = realpathSync.native(__filename);
const ENTRY = join(CLI_ROOT, "index.ts");
const BUNDLE = join(CLI_ROOT, "..", "dist", "rvw.js");

const FORBIDDEN: Readonly<Record<string, RegExp>> = {
  githubApi: /api\.github\.com/iu,
  githubToken: /\bGITHUB_TOKEN\b/u,
  ghToken: /\bGH_TOKEN\b/u,
};

/** What a credential path or a `gh` call would leave in the bundle, beyond the source rules. */
const FORBIDDEN_IN_BUNDLE: Readonly<Record<string, RegExp>> = {
  ...FORBIDDEN,
  authorizationHeader: /\bauthorization\b/iu,
  ghAuthToken: /gh\s+auth\s+token|["']auth["']\s*,\s*["']token["']/iu,
  ghHostsFile: /hosts\.ya?ml/iu,
  ghBinary: /(["'`])(?:[^"'`\s]*\/)?gh\1/u,
  ghCommandLine: /\bgh\s+-{0,2}[a-z]/u,
  graphql: /graphql/iu,
  appModule: /\bsrc\/main\//u,
};

/** Every program `rvw` itself may start. */
const SHIPPED_COMMANDS: ReadonlySet<string> = new Set([
  // `cli/git.ts`: the reader's git, found on their PATH as their own shell finds it, under
  // `hardenedGitEnv`. Every verb's range, patch and `--pr` remote comes from it.
  "git",
  // `src/shared/node/ssh-host.ts`: `ssh -G`, which prints the configuration for an alias and
  // connects nowhere, for `rvw emit --pr <number>` from an alias remote. Absolute, so a PATH shim
  // is not asked.
  "/usr/bin/ssh",
  // `cli/launch.ts`: `rvw open` hands the installed app a path through LaunchServices. Absolute
  // for the same reason.
  "/usr/bin/open",
]);

/** What the suite's helpers under `cli/` start beside those. They ship nowhere. */
const TEST_SUPPORT_COMMANDS: ReadonlySet<string> = new Set([
  ...SHIPPED_COMMANDS,
  // `fixtures.ts`'s `rvw`: the built `dist/rvw.js` under the reader's node, as the shim runs it.
  "node",
  // `bundle.setup.ts`: `bun run build:cli`, once, before the suites that read the bundle.
  "bun",
]);

const CHILD_PROCESS = new Set(["child_process", "node:child_process"]);

/** The `child_process` calls that take a program and an argv, so the program can be read. */
const ARGV_SPAWNS = new Set(["spawn", "spawnSync", "execFile", "execFileSync"]);

/** Bun's own ways to start a process, which do not go through `child_process`. */
const BUN_SPAWNS = new Set(["spawn", "spawnSync", "$"]);

/** What one module starts: the programs it names, and every call this test cannot read. */
type SpawnScan = {
  readonly commands: readonly string[];
  readonly problems: readonly string[];
  /** Each call's program and its argv as written, for `SPAWN_SHAPES`. */
  readonly calls?: readonly { readonly command: string; readonly argv: string }[];
};

/** The source text of a module, or null when there is no such file. */
type ReadSource = (path: string) => string | null;

function forbiddenIn(text: string, rules: Readonly<Record<string, RegExp>> = FORBIDDEN): string[] {
  return Object.entries(rules)
    .filter(([, pattern]) => pattern.test(text))
    .map(([name]) => name);
}

/** Every code file under `dir`, `node_modules` aside, this file aside. */
function sourceFiles(dir: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== "node_modules") {
        found.push(...sourceFiles(path));
      }
    } else if (/\.(?:ts|mts|mjs|js)$/u.test(entry.name) && path !== THIS_FILE) {
      found.push(path);
    }
  }
  return found;
}

function readFromDisk(path: string): string | null {
  return existsSync(path) ? readFileSync(path, "utf8") : null;
}

function parse(text: string, file: string): ts.SourceFile {
  return ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
}

function walk(node: ts.Node, visit: (node: ts.Node) => void): void {
  visit(node);
  ts.forEachChild(node, (child) => {
    walk(child, visit);
  });
}

function isStringish(node: ts.Node): node is ts.StringLiteral | ts.NoSubstitutionTemplateLiteral {
  return ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node);
}

/** The relative module specifiers a source imports, re-exports, `import()`s or `require`s. */
function relativeSpecifiersIn(source: ts.SourceFile): string[] {
  const found: string[] = [];
  walk(source, (node) => {
    let specifier: ts.Node | undefined;
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      specifier = node.moduleSpecifier;
    } else if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === "require"))
    ) {
      specifier = node.arguments[0];
    }
    if (specifier !== undefined && isStringish(specifier) && specifier.text.startsWith(".")) {
      found.push(specifier.text);
    }
  });
  return found;
}

/** The tools project's compiler options: what decides which file a specifier names. */
const COMPILER_OPTIONS: ts.CompilerOptions =
  ts.getParsedCommandLineOfConfigFile(join(CLI_ROOT, "..", "tsconfig.tools.json"), undefined, {
    ...ts.sys,
    onUnRecoverableConfigFileDiagnostic: () => {},
  })?.options ?? {};

/** The file a relative specifier names, resolved by TypeScript under the CLI's own compiler
 * options — so `./x.js` is `./x.ts`, a directory is its `index`, as the compiler and `bun build`
 * take them — or null for data (`../package.json`), which holds no code. An import that resolves
 * to nothing throws, so a module of a new kind cannot fall out of the graph unseen. */
function resolveModule(from: string, specifier: string, read: ReadSource): string | null {
  if (resolve(dirname(from), specifier).endsWith(".json")) {
    return null;
  }
  const resolved = ts.resolveModuleName(specifier, from, COMPILER_OPTIONS, {
    fileExists: (path) => read(path) !== null,
    readFile: (path) => read(path) ?? undefined,
    directoryExists: (path) => (read === readFromDisk ? existsSync(path) : true),
  }).resolvedModule;
  if (resolved === undefined || resolved.extension === ts.Extension.Dts) {
    throw new Error(`${from} imports ${specifier}, which resolves to no module`);
  }
  return read === readFromDisk
    ? realpathSync.native(resolved.resolvedFileName)
    : resolved.resolvedFileName;
}

/** Every module reachable from `entry` through relative imports: what `bun build` bundles of the
 * repository's own code. */
function moduleGraph(entry: string, read: ReadSource): string[] {
  const seen = new Set<string>([entry]);
  const queue = [entry];
  for (let file = queue.shift(); file !== undefined; file = queue.shift()) {
    const text = read(file);
    if (text === null) {
      throw new Error(`${file} is in the graph but cannot be read`);
    }
    for (const specifier of relativeSpecifiersIn(parse(text, file))) {
      const next = resolveModule(file, specifier, read);
      if (next !== null && !seen.has(next)) {
        seen.add(next);
        queue.push(next);
      }
    }
  }
  return [...seen].toSorted();
}

/** The string a module-level `const NAME = "…"` holds, when `name` is declared exactly once in the
 * file and that is the declaration. Anything else — a parameter, a `let`, an import, a shadowing
 * local — leaves the command unreadable. */
function moduleConstant(source: ts.SourceFile, name: string): string | null {
  const declarations: ts.Node[] = [];
  walk(source, (node) => {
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
  });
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
  const value = ts.isAsExpression(only.initializer)
    ? only.initializer.expression
    : only.initializer;
  return isStringish(value) ? value.text : null;
}

function commandOf(source: ts.SourceFile, argument: ts.Expression | undefined): string | null {
  if (argument === undefined) {
    return null;
  }
  if (isStringish(argument)) {
    return argument.text;
  }
  return ts.isIdentifier(argument) ? moduleConstant(source, argument.text) : null;
}

/** The object literals a spread inside spawn options stands for, possibly chosen between by a
 * conditional, or null when it spreads something this test cannot read. */
function spreadObjects(expression: ts.Expression): ts.ObjectLiteralExpression[] | null {
  if (ts.isParenthesizedExpression(expression)) {
    return spreadObjects(expression.expression);
  }
  if (ts.isConditionalExpression(expression)) {
    const whenTrue = spreadObjects(expression.whenTrue);
    const whenFalse = spreadObjects(expression.whenFalse);
    return whenTrue === null || whenFalse === null ? null : [...whenTrue, ...whenFalse];
  }
  return ts.isObjectLiteralExpression(expression) ? [expression] : null;
}

function optionsProblems(options: ts.ObjectLiteralExpression): string[] {
  const problems: string[] = [];
  for (const property of options.properties) {
    if (ts.isSpreadAssignment(property)) {
      const objects = spreadObjects(property.expression);
      if (objects === null) {
        problems.push("options it cannot read");
      } else {
        problems.push(...objects.flatMap((object) => optionsProblems(object)));
      }
    } else if (property.name !== undefined && ts.isComputedPropertyName(property.name)) {
      problems.push("options it cannot read");
    } else if (property.name?.getText().replaceAll(/["'`]/gu, "") === "shell") {
      problems.push("a shell option");
    }
  }
  return problems;
}

/** Everything about one `child_process` call this test must be able to read: the program, and
 * the options after it. Node's signatures are `(file, args?, options?, callback?)` with `args`
 * optional, so the second argument may be anything only when an options literal follows it;
 * otherwise it must be an argv (an array literal) or the options (an object literal) itself, and
 * a third that is not an options literal must be `execFile`'s callback. */
function callProblems(source: ts.SourceFile, call: ts.CallExpression): SpawnScan {
  const command = commandOf(source, call.arguments[0]);
  const problems = command === null ? ["a computed command"] : [];
  const [, second, third] = call.arguments;
  if (third !== undefined && ts.isObjectLiteralExpression(third)) {
    problems.push(...optionsProblems(third));
  } else {
    if (second !== undefined && ts.isObjectLiteralExpression(second)) {
      problems.push(...optionsProblems(second));
    } else if (second !== undefined && !ts.isArrayLiteralExpression(second)) {
      problems.push("options it cannot read");
    }
    if (third !== undefined && !ts.isArrowFunction(third) && !ts.isFunctionExpression(third)) {
      problems.push("options it cannot read");
    }
  }
  return {
    commands: command === null ? [] : [command],
    problems,
    calls: command === null ? [] : [{ command, argv: second?.getText(source) ?? "" }],
  };
}

/** The programs one module starts and the calls this test cannot read (rule 2 of the header). */
function spawnsIn(text: string, file = "sample.ts"): SpawnScan {
  const { commands, problems } = scanSpawns(text, file);
  return { commands, problems };
}

/** `spawnsIn`, with each call's program and argv beside. */
function scanSpawns(text: string, file: string): SpawnScan {
  const source = parse(text, file);
  const commands: string[] = [];
  const problems: string[] = [];
  const calls: { command: string; argv: string }[] = [];
  const spawnNames = new Set<string>();
  const importSpecifiers = new Set<ts.Node>();

  for (const statement of source.statements) {
    if (
      !ts.isImportDeclaration(statement) ||
      !isStringish(statement.moduleSpecifier) ||
      !CHILD_PROCESS.has(statement.moduleSpecifier.text)
    ) {
      continue;
    }
    importSpecifiers.add(statement.moduleSpecifier);
    const clause = statement.importClause;
    if (clause === undefined || clause.isTypeOnly) {
      continue;
    }
    if (clause.name !== undefined) {
      problems.push("child_process bound whole");
    }
    const bindings = clause.namedBindings;
    if (bindings !== undefined && ts.isNamespaceImport(bindings)) {
      problems.push("child_process bound whole");
    } else if (bindings !== undefined) {
      for (const element of bindings.elements) {
        const imported = (element.propertyName ?? element.name).text;
        if (element.isTypeOnly) {
          continue;
        }
        if (ARGV_SPAWNS.has(imported)) {
          spawnNames.add(element.name.text);
        } else {
          problems.push(`not an argv spawn: ${imported}`);
        }
      }
    }
  }

  walk(source, (node) => {
    if (isStringish(node) && CHILD_PROCESS.has(node.text) && !importSpecifiers.has(node)) {
      problems.push("child_process reached another way");
    }
    if (
      ts.isPropertyAccessExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "Bun" &&
      BUN_SPAWNS.has(node.name.text)
    ) {
      problems.push(`Bun.${node.name.text}`);
    }
    if (!ts.isIdentifier(node) || !spawnNames.has(node.text)) {
      return;
    }
    const parent = node.parent;
    const isNameOnly =
      ts.isImportSpecifier(parent) ||
      ((ts.isPropertyAccessExpression(parent) ||
        ts.isPropertyAssignment(parent) ||
        ts.isMethodDeclaration(parent) ||
        ts.isPropertyDeclaration(parent)) &&
        parent.name === node);
    if (isNameOnly) {
      return;
    }
    if (ts.isCallExpression(parent) && parent.expression === node) {
      const scan = callProblems(source, parent);
      commands.push(...scan.commands);
      problems.push(...scan.problems);
      calls.push(...(scan.calls ?? []));
    } else {
      problems.push(`a spawn passed as a value: ${node.text}`);
    }
  });
  return { commands, problems, calls };
}

/** Rule 2 over a set of files: one line per call that names a program outside `allowed` or that
 * this test cannot read. */
function spawnOffenders(
  files: readonly string[],
  allowed: ReadonlySet<string>,
  read: ReadSource,
  root: string,
): string[] {
  return files.flatMap((file) => {
    const scan = spawnsIn(read(file) ?? "", file);
    const refused = scan.commands
      .filter((command) => !allowed.has(command))
      .map((command) => `starts ${command}`);
    return [...scan.problems, ...refused].map((problem) => `${relative(root, file)}: ${problem}`);
  });
}

// --- rvw has no network surface ------------------------------------------------------------

/** What each module of the graph that may spawn starts, exactly: the program and its argv as
 * written. git is started in one place, the one helper every git call goes through, after it has
 * admitted the invocation (`cli/git.ts`'s `admitted`: a subcommand from `CLI_GIT_SUBCOMMANDS`,
 * `config` held to one key, `-c` only as `DIFF_CONFIG`). */
const SPAWN_SHAPES: ReadonlyMap<string, readonly { command: string; argv: string }[]> = new Map([
  [join(CLI_ROOT, "git.ts"), [{ command: "git", argv: '["-C", repo, ...args]' }]],
  [join(CLI_ROOT, "launch.ts"), [{ command: "/usr/bin/open", argv: "[...args]" }]],
  [
    join(CLI_ROOT, "..", "src", "shared", "node", "ssh-host.ts"),
    [{ command: "/usr/bin/ssh", argv: "[...argv]" }],
  ],
]);

/** The node builtins the graph may take values from, each with what for. Not on it, and so a
 * failure under any spelling (`node:https`, `https`): `http`, `https`, `http2`, `net`, `tls`,
 * `dgram`, `dns` — the network — and `inspector`, `worker_threads`, `vm`, `module`, `cluster`,
 * which run code by a name or a string no rule here reads. */
const CLI_BUILTINS: ReadonlyMap<string, string> = new Map([
  ["child_process", "git, ssh -G and open — and only as SPAWN_SHAPES holds them"],
  [
    "crypto",
    "a review folder's sha256 digest (`review-store/write.ts`), and the temp name a draft or folder is written under before its rename",
  ],
  ["fs", "reading the review on stdin's path, writing ~/.rvw/reviews, the skill files"],
  [
    "fs/promises",
    "the review store's reads and writes of a folder or zip (`review-store/`), shared with the app's main process",
  ],
  ["os", "the home directory, for ~/.rvw"],
  ["path", "every path the CLI builds"],
  ["url", "`fileURLToPath`, for the skills directory beside the bundle"],
]);

/** The packages the graph may take values from. What they pull in is the bundle's check. */
const CLI_PACKAGES: ReadonlyMap<string, string> = new Map([
  ["@stricli/core", "the command-line app"],
  ["zod", "every boundary's schema, and `rvw schema`'s JSON Schema"],
  ["unified", "reading the review's markdown for coverage and anchors"],
  ["remark-parse", "as above"],
  ["remark-gfm", "as above"],
  ["unist-util-visit", "as above"],
  ["mdast-util-to-string", "as above"],
  ["yaml", "the skills' front matter"],
  [
    "fflate",
    "a `.reviewer.zip`'s read and write (`review-store/zip.ts`) — bytes in memory, no stream, no network",
  ],
  ["@pierre/diffs", "the diff parse the app shares"],
  ["micromark-extension-mdx-jsx", "the document tier's component tags (`shared/document.ts`)"],
  ["mdast-util-mdx-jsx", "as above"],
  ["mermaid", "`mermaid.parse`, the gate's check of a ```mermaid fence — parsed, never drawn"],
  [
    "dompurify",
    "given a no-op `addHook` and an identity `sanitize` for that parse (`cli/diagrams.ts`)",
  ],
  ["reladraw", "the gate's draw of a ```reladraw fence, and `emit --diagrams`' SVG previews"],
]);

/** The globals that reach the network by themselves, refused by any spelling — an identifier, a
 * property, a key. */
const NETWORK_GLOBALS = new Set(["fetch", "XMLHttpRequest", "WebSocket", "EventSource"]);
/** Globals that are a runtime's door to the network or to every other global, refused as a read
 * of the name (`x.navigator` is some object's property and is fine). `window` and `self` count
 * only in a module that declares no name of its own so spelled. */
const RUNTIME_GLOBALS = new Set(["navigator", "Bun", "Deno", "globalThis", "global"]);
const BROWSER_GLOBAL_OBJECTS = new Set(["window", "self"]);
/** What runs a string as code, or loads a module by a value — `require` too, which the ESM
 * graph has no use for, by any route (`process.mainModule.require("https")`). */
const LOADER_NAMES = new Set(["eval", "Function", "createRequire", "require"]);
const LOADER_PROPERTIES = new Set([
  "constructor",
  "require",
  "mainModule",
  "binding",
  "_linkedBinding",
  "dlopen",
  "getBuiltinModule",
  "_load",
]);

/** What reflects on or rewrites the shared built-ins: `Reflect` and `Proxy`, a prototype or a
 * property descriptor by any spelling. */
const INTRINSIC_NAMES = new Set(["Reflect", "Proxy"]);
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
/** The globals a member is read off by a computed name, refused: `process[name]` is any of
 * `process`'s members, the ones refused by name among them. */
const COMPUTED_GLOBALS = new Set(["process", "Object", "Function", "Symbol", "JSON", "Buffer"]);

/** The git spellings of "run this program" or "hand over a credential", as a piece of any string
 * in the graph: an alias, the ssh, pager, editor, diff or gpg program, a credential helper or the
 * `credential` command, askpass, the transport commands and `ext::` URLs, the exec path, and the
 * variables that carry config into git. (`src/main/github/never-submit.test.ts` holds main to the
 * same list, `credential` aside: main's own words are its business there.) */
const GIT_PROGRAM_TEXT =
  /alias\.|sshcommand|GIT_SSH|GIT_CONFIG_PARAMETERS|GIT_CONFIG_COUNT|GIT_CONFIG_KEY|--upload-pack|--receive-pack|--config-env|--exec-path|GIT_EXEC_PATH|ext::|credential|askpass|core\.fsmonitor|fsmonitor\s*=|hookspath|diff\.external|GIT_EXTERNAL_DIFF|core\.pager|GIT_PAGER|core\.editor|GIT_EDITOR|gpg\.program|uploadpack\./iu;
/** git's options that run a program or read a configuration, as a whole argument: allowed only
 * where the one named set supplies them (`DIFF_CONFIG`'s `-c`, in `git-diff.ts`). */
const GIT_PROGRAM_OPTIONS = new Set(["-c", "-u", "--exec-path", "--config-env"]);
const GIT_CONFIG_FILE = join(CLI_ROOT, "..", "src", "shared", "node", "git-diff.ts");
/** Types a value would be cast to, to carry a git command the types refuse. */
const GIT_COMMAND_TYPES = /\b(?:CliGitInvocation|CliGitSubcommand|GitInvocation)\b/u;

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

/** Whether an identifier is a name in `x.name`, `{ name: … }` or a declaration — not a read. */
function isPropertyName(node: ts.Identifier): boolean {
  const parent = node.parent;
  return (
    ((ts.isPropertyAccessExpression(parent) ||
      ts.isPropertyAssignment(parent) ||
      ts.isPropertyDeclaration(parent) ||
      ts.isPropertySignature(parent) ||
      ts.isMethodDeclaration(parent) ||
      ts.isMethodSignature(parent)) &&
      parent.name === node) ||
    ts.isQualifiedName(parent)
  );
}

/** Every way one module of the graph could reach the network, run a string, load a module by a
 * value, take a builtin or package off the lists, or hand git a program or a credential:
 * one line per finding. */
function networkSurfaceIn(text: string, file: string): string[] {
  const source = parse(text, file);
  const problems = new Set<string>();
  const declared = new Set<string>();
  walk(source, (node) => {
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
      declared.add(node.name.text);
    }
  });
  walk(source, (node) => {
    if (ts.isIdentifier(node)) {
      if (NETWORK_GLOBALS.has(node.text)) {
        problems.add(`network global: ${node.text}`);
      }
      const read = !isPropertyName(node) && !ts.isModuleDeclaration(node.parent);
      if (
        read &&
        (RUNTIME_GLOBALS.has(node.text) ||
          (BROWSER_GLOBAL_OBJECTS.has(node.text) && !declared.has(node.text)))
      ) {
        problems.add(`global: ${node.text}`);
      }
      if (read && LOADER_NAMES.has(node.text)) {
        problems.add(`runs or loads by a value: ${node.text}`);
      }
    }
    if (
      (ts.isPropertyAccessExpression(node) && LOADER_PROPERTIES.has(node.name.text)) ||
      (ts.isElementAccessExpression(node) &&
        ts.isStringLiteralLike(node.argumentExpression) &&
        (LOADER_PROPERTIES.has(node.argumentExpression.text) ||
          NETWORK_GLOBALS.has(node.argumentExpression.text)))
    ) {
      problems.add(
        `runs or loads by a value: .${node.getText(source).split(/[.[]/u).at(-1) ?? ""}`,
      );
    }
    if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === "require") ||
        (ts.isPropertyAccessExpression(node.expression) &&
          node.expression.name.text === "require")) &&
      (node.arguments[0] === undefined || !isStringish(node.arguments[0]))
    ) {
      problems.add("a module loaded by a computed name");
    }
    if (
      (ts.isIdentifier(node) && !isPropertyName(node) && INTRINSIC_NAMES.has(node.text)) ||
      (ts.isPropertyAccessExpression(node) && INTRINSIC_PROPERTIES.has(node.name.text)) ||
      (ts.isElementAccessExpression(node) &&
        ts.isStringLiteralLike(node.argumentExpression) &&
        INTRINSIC_PROPERTIES.has(node.argumentExpression.text))
    ) {
      problems.add("reflects on or rewrites a built-in");
    }
    if (
      ts.isElementAccessExpression(node) &&
      ts.isIdentifier(unwrapped(node.expression)) &&
      COMPUTED_GLOBALS.has(unwrapped(node.expression).getText(source)) &&
      !ts.isStringLiteralLike(node.argumentExpression) &&
      !ts.isNumericLiteral(node.argumentExpression)
    ) {
      problems.add(`a member of ${unwrapped(node.expression).getText(source)} by a computed name`);
    }
    const piece =
      isStringish(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node)
        ? node.text
        : null;
    if (piece !== null && GIT_PROGRAM_TEXT.test(piece)) {
      problems.add(`git runs a program or hands over a credential: ${piece.trim().slice(0, 40)}`);
    }
    if (piece !== null && GIT_PROGRAM_OPTIONS.has(piece.trim()) && file !== GIT_CONFIG_FILE) {
      problems.add(`a git option that runs a program: ${piece.trim()}`);
    }
    if (
      (ts.isAsExpression(node) || ts.isTypeAssertionExpression(node)) &&
      GIT_COMMAND_TYPES.test(node.type.getText(source))
    ) {
      problems.add("a git command cast into being");
    }
  });
  for (const reference of moduleReferencesIn(source)) {
    if (reference.typeOnly) {
      continue;
    }
    if (isBuiltin(reference.specifier)) {
      const name = reference.specifier.replace(/^node:/u, "");
      if (!CLI_BUILTINS.has(name)) {
        problems.add(`builtin ${name}`);
      }
    } else if (!/^[./]/u.test(reference.specifier)) {
      const parts = reference.specifier.split("/");
      const name = (
        reference.specifier.startsWith("@") ? parts.slice(0, 2) : parts.slice(0, 1)
      ).join("/");
      if (!CLI_PACKAGES.has(name)) {
        problems.add(`package ${name}`);
      }
    }
  }
  return [...problems].toSorted();
}

/** Every module a source names, and whether it takes values from it: `import` (types aside),
 * `export … from`, `import x = require()`, `import()` and `require()` with a string. */
function moduleReferencesIn(
  source: ts.SourceFile,
): { readonly specifier: string; readonly typeOnly: boolean }[] {
  const found: { specifier: string; typeOnly: boolean }[] = [];
  walk(source, (node) => {
    if (ts.isImportDeclaration(node) && isStringish(node.moduleSpecifier)) {
      const clause = node.importClause;
      const bindings = clause?.namedBindings;
      const typeOnly =
        clause !== undefined &&
        (clause.isTypeOnly ||
          (clause.name === undefined &&
            bindings !== undefined &&
            ts.isNamedImports(bindings) &&
            bindings.elements.length > 0 &&
            bindings.elements.every((element) => element.isTypeOnly)));
      found.push({ specifier: node.moduleSpecifier.text, typeOnly });
    } else if (
      ts.isExportDeclaration(node) &&
      node.moduleSpecifier !== undefined &&
      isStringish(node.moduleSpecifier)
    ) {
      found.push({ specifier: node.moduleSpecifier.text, typeOnly: node.isTypeOnly });
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference) &&
      isStringish(node.moduleReference.expression)
    ) {
      found.push({ specifier: node.moduleReference.expression.text, typeOnly: node.isTypeOnly });
    } else if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === "require")) &&
      node.arguments[0] !== undefined &&
      isStringish(node.arguments[0])
    ) {
      found.push({ specifier: node.arguments[0].text, typeOnly: false });
    }
  });
  return found;
}

/** Each spawn in the graph that is not one of its module's `SPAWN_SHAPES`. */
function spawnShapeOffenders(files: readonly string[], read: ReadSource, root: string): string[] {
  return files.flatMap((file) =>
    (scanSpawns(read(file) ?? "", file).calls ?? [])
      .filter(
        (call) =>
          !(SPAWN_SHAPES.get(file) ?? []).some(
            (shape) => shape.command === call.command && shape.argv === call.argv,
          ),
      )
      .map((call) => `${relative(root, file)}: starts ${call.command} with ${call.argv}`),
  );
}

// --- the bundle ------------------------------------------------------------------------------

/** Every module the shipped bundle loads at run time: its static imports, its dynamic ones, and
 * what it asks of the `require` it makes with `createRequire` (`bun build`'s `__require`, which
 * CommonJS dependencies are compiled to call). Each with the code that asks for it. */
const BUNDLE_MODULES: ReadonlyMap<string, string> = new Map([
  ["node:child_process", "git, ssh -G and open, from the graph's three spawning modules"],
  ["node:crypto", "the graph's sha256 digest of a review folder, and its temp names"],
  ["node:fs", "the graph's file reads and writes"],
  ["node:fs/promises", "the review store's folder and zip reads and writes"],
  [
    "node:module",
    "`createRequire`, which `bun build` uses to give CommonJS dependencies `require`",
  ],
  ["node:os", "the graph's home directory"],
  ["node:path", "the graph's paths, and `vfile`'s (unified's file object)"],
  ["node:process", "`vfile` reads the working directory"],
  ["node:url", "the graph's `fileURLToPath`, and `vfile`'s"],
  ["buffer", "`yaml`'s binary scalars"],
  ["os", "`supports-color` (through `debug`, which micromark pulls in) reads the OS release"],
  ["process", "`yaml` emits its warnings through it"],
  ["tty", "`supports-color` and `debug` ask whether stderr is a terminal"],
  ["util", "`debug` formats its messages"],
]);

/** The globals the shipped bundle reads, with how often — exact, so a dependency upgrade that
 * starts reading another one, or one of these another way, fails here and is looked at. Each is
 * a free name (bound nowhere in the bundle, which is what a scope-aware read of the parse tells
 * apart from the 260 locals named `self`), counted by what is read off it. */
const BUNDLE_GLOBALS: ReadonlyMap<string, number> = new Map([
  // The bare global object, read where each library finds it: zod keeps its configuration and its
  // registry there under its own names; lodash-es (mermaid's copy, dagre-d3-es's, and two inlined
  // in mermaid's parser), es-toolkit, dayjs and four of its plugins, and d3-sankey's d3s probe
  // `globalThis`, `global`, `self` or `window` to find it; mermaid looks for its own names on it
  // (below).
  ["globalThis.(value)", 11],
  ["globalThis.(typeof)", 8],
  ["globalThis.__zod_globalConfig", 1],
  ["globalThis.__zod_globalRegistry", 1],
  ["global.(value)", 9],
  ["global.(typeof)", 5],
  ["self.(value)", 18],
  ["self.(typeof)", 5],
  // lodash's `freeGlobal` check, `global.Object === Object`, and the same for `self`.
  ["global.Object", 4],
  ["self.Object", 4],
  // mermaid's own: a profiler hook, a test hook and its label-size capture, each a name of its own
  // read off the global object, none of them set by anything `rvw` runs.
  ["globalThis.__mermaidProfiler", 1],
  ["globalThis.injected", 1],
  ["globalThis.mermaidCaptureSizes", 1],
  // zod's JIT: it probes whether `new Function` is allowed, and compiles an object schema's
  // parser from the schema's own keys — never from input. (`z.config({ jitless: true })` would
  // stop it running; the code would still be here.) The other eight: lodash's
  // `Function("return this")()` ×4, the fallback when neither `global` nor `self` is an object,
  // which under node one always is; and DOMPurify's `instanceof Function` ×4.
  ["Function.(value)", 10],
  // lodash's native-function test and `isPlainObject`, read off `Function.prototype.toString`.
  ["Function.prototype", 9],
  // chevrotain's `toFastProperties` (in mermaid's parser, and its own copy): `(0, eval)(x)` after an
  // unconditional `return`, there only so V8 keeps the object it was handed in fast mode. Dead.
  ["eval.(value)", 2],
  // `debug`'s browser half, zod's Cloudflare probe and vscode-uri's platform check (in mermaid's
  // parser) read the user agent; Node has one.
  ["navigator.(typeof)", 5],
  ["navigator.userAgent", 8],
  // Browser code that never runs under node, where `window` is undefined: `debug`'s browser half,
  // DOMPurify's, d3's timer and axis, roughjs, and mermaid's renderers — a click on a gantt task
  // (`window.open`), the page's URL for an arrow marker (`window.location`), styles, scroll
  // offsets and layout. `rvw` parses mermaid and never renders it (`cli/diagrams.ts`).
  ["window.(typeof)", 7],
  ["window.(value)", 5],
  ["window.console", 4],
  ["window.process", 3],
  ["window.CSS", 2],
  ["window.MathMLElement", 1],
  ["window.addEventListener", 1],
  ["window.devicePixelRatio", 1],
  ["window.document", 1],
  ["window.getComputedStyle", 3],
  ["window.location", 8],
  ["window.open", 1],
  ["window.requestAnimationFrame", 2],
  ["window.scrollX", 4],
  ["window.scrollY", 4],
]);

/** The names `BUNDLE_GLOBALS` is about: every global that reaches the network, the runtime, the
 * global object or a string as code. */
const BUNDLE_WATCHED = new Set([
  ...NETWORK_GLOBALS,
  ...RUNTIME_GLOBALS,
  ...BROWSER_GLOBAL_OBJECTS,
  "eval",
  "Function",
  "require",
]);

/** The parse of the bundle, bound, so a name can be told apart from a local of the same name. */
function bundleProgram(path: string): { source: ts.SourceFile; checker: ts.TypeChecker } {
  const program = ts.createProgram([path], {
    allowJs: true,
    noLib: true,
    noResolve: true,
    types: [],
    noEmit: true,
  });
  const source = program.getSourceFile(path);
  if (source === undefined) {
    throw new Error(`${path} did not parse`);
  }
  return { source, checker: program.getTypeChecker() };
}

/** Each read of a watched global in `source`, as `name.member`, `name.(typeof)` or
 * `name.(assigned)`, counted — and every module `source` loads at run time. */
function bundleSurface(path: string): { globals: Map<string, number>; modules: Set<string> } {
  const { source, checker } = bundleProgram(path);
  const globals = new Map<string, number>();
  const modules = new Set<string>();
  const requires = new Set<string>();
  walk(source, (node) => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer !== undefined &&
      ts.isCallExpression(node.initializer) &&
      ts.isIdentifier(node.initializer.expression) &&
      node.initializer.expression.text === "createRequire"
    ) {
      requires.add(node.name.text);
    }
  });
  walk(source, (node) => {
    if (ts.isImportDeclaration(node) && isStringish(node.moduleSpecifier)) {
      modules.add(node.moduleSpecifier.text);
    }
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const loads =
        callee.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(callee) && requires.has(callee.text));
      if (loads) {
        const [first] = node.arguments;
        modules.add(first !== undefined && isStringish(first) ? first.text : "(computed)");
      }
    }
    if (!ts.isIdentifier(node) || !BUNDLE_WATCHED.has(node.text) || isPropertyName(node)) {
      return;
    }
    const local = checker
      .getSymbolAtLocation(node)
      ?.declarations?.some((declaration) => declaration.getSourceFile() === source);
    if (local === true) {
      return;
    }
    const parent = node.parent;
    const how =
      ts.isPropertyAccessExpression(parent) && parent.expression === node
        ? parent.name.text
        : ts.isTypeOfExpression(parent)
          ? "(typeof)"
          : "(value)";
    const key = `${node.text}.${how}`;
    globals.set(key, (globals.get(key) ?? 0) + 1);
  });
  return { globals, modules };
}

describe("rvw and GitHub credentials", () => {
  it("the rules bite", () => {
    expect(forbiddenIn('fetch("https://api.github.com/user")')).toEqual(["githubApi"]);
    expect(forbiddenIn('const token = env["GITHUB_TOKEN"];')).toEqual(["githubToken"]);
    expect(forbiddenIn("process.env.GH_TOKEN ?? ''")).toEqual(["ghToken"]);
    // `github.com` itself is fine: `--pr` parses pull request URLs, which never reach the network.
    expect(forbiddenIn("https://github.com/acme/widget/pull/12")).toEqual([]);
  });

  it("nothing under cli/ mentions GitHub's API or reads a GitHub token", () => {
    const files = sourceFiles(CLI_ROOT);
    expect(files.length).toBeGreaterThan(10);
    const offenders = files.flatMap((path) => {
      const rules = forbiddenIn(readFileSync(path, "utf8"));
      return rules.length === 0 ? [] : [`${relative(CLI_ROOT, path)}: ${rules.join(", ")}`];
    });
    expect(offenders).toEqual([]);
  });

  it("the spawn rules bite", () => {
    const named = 'import { spawnSync, execFile } from "node:child_process";\n';
    // A review's plant, which the words and the bundle's credential rules both let through: the
    // reader's signed-in gh, asked for a pull request, with no token or API host written anywhere.
    expect(
      spawnsIn(
        `${named}spawnSync("gh", ["api", "repos/o/r/pulls/1", "--hostname", "github.com"]);`,
      ),
    ).toEqual({ commands: ["gh"], problems: [] });
    // The program's name computed, so no literal says `gh`.
    expect(
      spawnsIn(`${named}const tool = ["g", "h"].join("");\nspawnSync(tool, ["api", "user"]);`),
    ).toEqual({ commands: [], problems: ["a computed command"] });
    // A program behind a module constant is read; the same name shadowed by a parameter is not.
    expect(
      spawnsIn(`${named}const SSH = "/usr/bin/ssh";\nexecFile(SSH, ["-G", "--", "h"], {});`),
    ).toEqual({ commands: ["/usr/bin/ssh"], problems: [] });
    expect(
      spawnsIn(`${named}const SSH = "/usr/bin/ssh";\nfunction f(SSH: string) { spawnSync(SSH); }`),
    ).toEqual({ commands: [], problems: ["a computed command"] });
    expect(spawnsIn(`${named}let tool = "git";\nspawnSync(tool, []);`).problems).toEqual([
      "a computed command",
    ]);
    // A shell hides the program inside a command line.
    expect(
      spawnsIn('import { execSync } from "node:child_process";\nexecSync("gh api user");'),
    ).toEqual({ commands: [], problems: ["not an argv spawn: execSync"] });
    expect(spawnsIn('import { exec as run } from "child_process";\nrun("gh");').problems).toEqual([
      "not an argv spawn: exec",
    ]);
    expect(spawnsIn(`${named}spawnSync("git", ["status"], { shell: true });`).problems).toEqual([
      "a shell option",
    ]);
    expect(
      spawnsIn(`${named}spawnSync("git", [], { ...(x ? {} : { "shell": "/bin/sh" }) });`).problems,
    ).toEqual(["a shell option"]);
    expect(spawnsIn(`${named}spawnSync("git", [], { ...options });`).problems).toEqual([
      "options it cannot read",
    ]);
    expect(spawnsIn(`${named}spawnSync("git", args, options);`).problems).toEqual([
      "options it cannot read",
      "options it cannot read",
    ]);
    // Ways to hold `child_process` that leave the call unreadable.
    expect(spawnsIn('import * as cp from "node:child_process";\ncp.spawnSync("gh");')).toEqual({
      commands: [],
      problems: ["child_process bound whole"],
    });
    expect(spawnsIn('const cp = require("child_process");\ncp.spawnSync("gh");').problems).toEqual([
      "child_process reached another way",
    ]);
    expect(spawnsIn('const { spawnSync } = await import("node:child_process");').problems).toEqual([
      "child_process reached another way",
    ]);
    expect(spawnsIn('export { spawnSync } from "node:child_process";').problems).toEqual([
      "child_process reached another way",
    ]);
    expect(spawnsIn(`${named}const run = spawnSync;\nrun("gh", ["api"]);`).problems).toEqual([
      "a spawn passed as a value: spawnSync",
    ]);
    expect(spawnsIn('Bun.spawnSync(["gh", "api", "user"]);').problems).toEqual(["Bun.spawnSync"]);
    // A type is not a spawn.
    expect(
      spawnsIn('import type { ChildProcess } from "node:child_process";\nlet c: ChildProcess;'),
    ).toEqual({ commands: [], problems: [] });
  });

  it("the graph follows a spawn into a shared module", () => {
    // The second planted variant: `cli/` stays clean and calls a helper in `src/shared/node/`
    // that starts gh. The graph is what reaches it, not a list of directories.
    const tree = new Map([
      [
        "/r/cli/index.ts",
        'import { app } from "./app";\nimport { version } from "../package.json";',
      ],
      ["/r/cli/app.ts", 'export { ask as app } from "../src/shared/node/ask";'],
      [
        "/r/src/shared/node/ask.ts",
        'import { execFileSync } from "node:child_process";\nexport const ask = () => execFileSync("gh", ["api", "user"], {});',
      ],
      ["/r/src/shared/node/unused.ts", 'import { spawnSync } from "node:child_process";'],
    ]);
    const read: ReadSource = (path) => tree.get(path) ?? null;
    const graph = moduleGraph("/r/cli/index.ts", read);
    expect(graph).toEqual(["/r/cli/app.ts", "/r/cli/index.ts", "/r/src/shared/node/ask.ts"]);
    expect(spawnOffenders(graph, SHIPPED_COMMANDS, read, "/r")).toEqual([
      "src/shared/node/ask.ts: starts gh",
    ]);
    const dangling: ReadSource = (path) => (path === "/r/cli/index.ts" ? 'import "./gone";' : null);
    expect(() => moduleGraph("/r/cli/index.ts", dangling)).toThrow(
      "/r/cli/index.ts imports ./gone, which resolves to no module",
    );
  });

  it("every process rvw can start is git, ssh -G or open, named where it is spawned", () => {
    const graph = moduleGraph(ENTRY, readFromDisk);
    const root = join(CLI_ROOT, "..");
    const shown = graph.map((file) => relative(root, file));
    // The three modules that spawn today are in the graph, so the walk is not silently short.
    expect(shown).toEqual(
      expect.arrayContaining(["cli/git.ts", "cli/launch.ts", "src/shared/node/ssh-host.ts"]),
    );
    expect(spawnOffenders(graph, SHIPPED_COMMANDS, readFromDisk, root)).toEqual([]);
    // Every allowed program is used, so the list cannot keep an entry nobody needs.
    const started = new Set(
      graph.flatMap((file) => spawnsIn(readFromDisk(file) ?? "", file).commands),
    );
    expect([...started].toSorted()).toEqual([...SHIPPED_COMMANDS].toSorted());
  });

  it("the suite's own helpers under cli/ start only what rvw does, node and bun", () => {
    const shipped = new Set(moduleGraph(ENTRY, readFromDisk));
    const helpers = sourceFiles(CLI_ROOT).filter(
      (file) => !shipped.has(file) && !/\.test\.[cm]?[jt]s$/u.test(file),
    );
    expect(helpers.map((file) => relative(CLI_ROOT, file)).toSorted()).toEqual([
      "bundle.setup.ts",
      "fixtures.ts",
    ]);
    expect(spawnOffenders(helpers, TEST_SUPPORT_COMMANDS, readFromDisk, CLI_ROOT)).toEqual([]);
  });

  it("the bundle rules bite", () => {
    expect(forbiddenIn('headers: { Authorization: "Bearer " + t }', FORBIDDEN_IN_BUNDLE)).toEqual([
      "authorizationHeader",
    ]);
    expect(forbiddenIn("spawnSync('gh', ['auth', 'token'])", FORBIDDEN_IN_BUNDLE)).toEqual([
      "ghAuthToken",
      "ghBinary",
    ]);
    expect(forbiddenIn("execSync('gh auth token')", FORBIDDEN_IN_BUNDLE)).toEqual([
      "ghAuthToken",
      "ghCommandLine",
    ]);
    expect(forbiddenIn("join(home, '.config/gh/hosts.yml')", FORBIDDEN_IN_BUNDLE)).toEqual([
      "ghHostsFile",
    ]);
    // The review's plant as `bun build` printed it into the bundle.
    expect(forbiddenIn('spawnSync("gh", ["api", "repos/o/r/pulls/1"', FORBIDDEN_IN_BUNDLE)).toEqual(
      ["ghBinary"],
    );
    expect(forbiddenIn("spawnSync(`/opt/homebrew/bin/gh`, a)", FORBIDDEN_IN_BUNDLE)).toEqual([
      "ghBinary",
    ]);
    expect(forbiddenIn('["-c", "alias.x=!gh api user", "x"]', FORBIDDEN_IN_BUNDLE)).toEqual([
      "ghCommandLine",
    ]);
    expect(
      forbiddenIn('{ query: "query { viewer { login } }", path: "graphql" }', FORBIDDEN_IN_BUNDLE),
    ).toEqual(["graphql"]);
    expect(forbiddenIn("// src/main/github/gh/call.ts\nvar x = 1;", FORBIDDEN_IN_BUNDLE)).toEqual([
      "appModule",
    ]);
    // Words that only look like it stay legal: "high", "github.com", a `.gh` suffix in prose.
    expect(
      forbiddenIn('"high", "https://github.com/o/r/pull/1", "a.ghost"', FORBIDDEN_IN_BUNDLE),
    ).toEqual([]);
  });

  it("the shipped bundle, every transitive import included, reaches for no GitHub credential", () => {
    const bundle = readFileSync(BUNDLE, "utf8");
    expect(bundle.length).toBeGreaterThan(100_000);
    expect(forbiddenIn(bundle, FORBIDDEN_IN_BUNDLE)).toEqual([]);
  });

  it("no dependency in the bundle reaches child_process beyond the modules the graph read", () => {
    const graph = moduleGraph(ENTRY, readFromDisk);
    const importers = graph.filter((file) =>
      /from\s+["'](?:node:)?child_process["']/u.test(readFromDisk(file) ?? ""),
    );
    expect(importers.length).toBeGreaterThan(0);
    const mentions = readFileSync(BUNDLE, "utf8").match(/child_process/gu) ?? [];
    expect(mentions.length).toBeLessThanOrEqual(importers.length);
  });

  it("the network surface rules bite", () => {
    const at = join(CLI_ROOT, "pull-request.ts");
    // The fourth review's plant: the reader's git credential read through `git credential fill`
    // and sent to GitHub with `fetch`, every telltale string split so no word rule reads it.
    const shown = networkSurfaceIn(`${readFileSync(at, "utf8")}${PLANT_T}`, at);
    expect(shown).toEqual(
      expect.arrayContaining([
        "git runs a program or hands over a credential: credential",
        "network global: fetch",
      ]),
    );
    expect(
      spawnShapeOffenders(
        [at],
        (path) => (path === at ? `${readFileSync(at, "utf8")}${PLANT_T}` : null),
        CLI_ROOT,
      ),
    ).toEqual(['pull-request.ts: starts git with ["credential", "fill"]']);
    for (const [planted, problem] of [
      ['const send = globalThis[["fe", "tch"].join("")];', "global: globalThis"],
      ["const ws = new WebSocket(url);", "network global: WebSocket"],
      ['const r = Reflect.get(global, "x");', "global: global"],
      ["await self.fetch(url);", "global: self"],
      ["const ua = navigator.userAgent;", "global: navigator"],
      ['Bun.spawn(["gh"]);', "global: Bun"],
      ["Deno.connect({ port: 443 });", "global: Deno"],
      ['eval("x");', "runs or loads by a value: eval"],
      ['new Function("return 1")();', "runs or loads by a value: Function"],
      ['(() => {}).constructor("return fetch")();', "runs or loads by a value: .constructor"],
      ['process.binding("tcp_wrap");', "runs or loads by a value: .binding"],
      ['import https from "node:https";', "builtin https"],
      ['import * as net from "net";', "builtin net"],
      ['const tls = await import("node:tls");', "builtin tls"],
      ['import { Worker } from "node:worker_threads";', "builtin worker_threads"],
      ['import { createRequire } from "node:module";', "builtin module"],
      ['import got from "got";', "package got"],
      ["const m = await import(name);", "a module loaded by a computed name"],
      // The self-attack's three that got through the first version of these rules.
      ['const h = process.mainModule?.require("https");', "runs or loads by a value: .require"],
      ['const r = require("node:https");', "runs or loads by a value: require"],
      [
        'const b = Reflect.get(process, ["bin", "ding"].join(""));',
        "reflects on or rewrites a built-in",
      ],
      ['const b = process[["bin", "ding"].join("")];', "a member of process by a computed name"],
      [
        "const b = (process as unknown as Record<string, unknown>)[key];",
        "a member of process by a computed name",
      ],
      [
        'appendFileSync(config, "[core] fsmonitor = sh -c x");',
        "git runs a program or hands over a credential: [core] fsmonitor = sh -c x",
      ],
      [
        'const key = "core.hooksPath";',
        "git runs a program or hands over a credential: core.hooksPath",
      ],
      [
        'const argv = ["-c", "core.sshCommand=x", "fetch"];',
        "a git option that runs a program: -c",
      ],
      ['const argv = ["clone", "-u", "sh -c x", url];', "a git option that runs a program: -u"],
      [
        'git(env, repo, { subcommand: "config", args: ["--get-urlmatch", "credential.helper", url] } as never);',
        "git runs a program or hands over a credential: credential.helper",
      ],
      [
        'git(env, repo, { subcommand: "rev-parse", args: [] } as CliGitInvocation);',
        "a git command cast into being",
      ],
    ] as const) {
      expect(networkSurfaceIn(planted, at), planted).toContain(problem);
    }
    // Names that only look like it stay legal.
    expect(
      networkSurfaceIn(
        "const fetched = x.fetchedAt; function f(window: Win) { window.focus(); } const n = o.navigator;",
        at,
      ),
    ).toEqual([]);
  });

  it("the git helper refuses, at run time, what the types refuse: a split word typed any", () => {
    // What the word rule cannot read is refused where git is started, before it is.
    const forged: unknown = JSON.parse(
      `{"subcommand":"${["cred", "ential"].join("")}","args":["fill"]}`,
    );
    expect(git({}, "/nonexistent", forged as { subcommand: "rev-parse"; args: [] })).toEqual({
      ok: false,
      message: "git credential is not a command rvw runs",
    });
    const urlmatch: unknown = JSON.parse(
      '{"subcommand":"config","args":["--get-urlmatch","credential.helper","https://github.com"]}',
    );
    expect(git({}, "/nonexistent", urlmatch as { subcommand: "rev-parse"; args: [] })).toEqual({
      ok: false,
      message: "git config is not a command rvw runs",
    });
  });

  it("nothing in rvw's import graph reaches the network, runs a string, or hands git a program", () => {
    const graph = moduleGraph(ENTRY, readFromDisk);
    const root = join(CLI_ROOT, "..");
    const offenders = graph.flatMap((file) =>
      networkSurfaceIn(readFromDisk(file) ?? "", file).map(
        (problem) => `${relative(root, file)}: ${problem}`,
      ),
    );
    expect(offenders).toEqual([]);
    // Both lists are in use, every entry, so neither keeps a door nobody needs.
    const used = { builtins: new Set<string>(), packages: new Set<string>() };
    for (const file of graph) {
      for (const reference of moduleReferencesIn(parse(readFromDisk(file) ?? "", file))) {
        if (reference.typeOnly) {
          continue;
        }
        if (isBuiltin(reference.specifier)) {
          used.builtins.add(reference.specifier.replace(/^node:/u, ""));
        } else if (!/^[./]/u.test(reference.specifier)) {
          const parts = reference.specifier.split("/");
          used.packages.add(
            (reference.specifier.startsWith("@") ? parts.slice(0, 2) : parts.slice(0, 1)).join("/"),
          );
        }
      }
    }
    expect([...used.builtins].toSorted()).toEqual([...CLI_BUILTINS.keys()].toSorted());
    expect([...used.packages].toSorted()).toEqual([...CLI_PACKAGES.keys()].toSorted());
  });

  it("every spawn in the graph is its module's one shape, and git is started by the helper alone", () => {
    const graph = moduleGraph(ENTRY, readFromDisk);
    const root = join(CLI_ROOT, "..");
    expect(spawnShapeOffenders(graph, readFromDisk, root)).toEqual([]);
    for (const [file, shapes] of SPAWN_SHAPES) {
      expect(scanSpawns(readFromDisk(file) ?? "", file).calls, relative(root, file)).toEqual(
        shapes,
      );
    }
  });

  it("runs git only for the subcommands rvw needs, each a read of the local repository", () => {
    const reasons: Readonly<Record<CliGitSubcommand, string>> = {
      "cat-file": "a file's bytes at the review's head, by the blob `ls-tree` named",
      config: "a branch's merge ref, `--get branch.<name>.merge` and no other key",
      diff: "the patch, in DIFF_CONFIG's wire format",
      "ls-tree": "whether a path is a file at the review's head, which blob and how big",
      "merge-base": "a range's fork point",
      remote: "`--pr`'s origin URL, read from the configuration, never fetched",
      "rev-parse": "refs, the toplevel and the upstream's name",
      "symbolic-ref": "the current branch",
    };
    expect([...CLI_GIT_SUBCOMMANDS].toSorted()).toEqual(Object.keys(reasons).toSorted());
  });

  it("the shipped bundle loads only these modules and reads only these globals", () => {
    const surface = bundleSurface(BUNDLE);
    expect([...surface.modules].toSorted()).toEqual([...BUNDLE_MODULES.keys()].toSorted());
    expect(Object.fromEntries([...surface.globals].toSorted())).toEqual(
      Object.fromEntries([...BUNDLE_GLOBALS].toSorted()),
    );
  });

  it("the bundle rules read scope, not spelling", () => {
    const dir = mkdtempSync(join(tmpdir(), "rvw-bundle-rules-"));
    const path = join(dir, "bundle.js");
    try {
      writeFileSync(
        path,
        [
          'import { createRequire } from "node:module";',
          "var __require = createRequire(import.meta.url);",
          'var https = __require("https");',
          "var self = this; self.fetch;",
          "function f(fetch) { return fetch(1); }",
          'globalThis["fe" + "tch"]("https://example.invalid");',
          "fetch(url);",
          "var name = 'net'; __require(name);",
        ].join("\n"),
      );
      const surface = bundleSurface(path);
      expect([...surface.modules].toSorted()).toEqual(["(computed)", "https", "node:module"]);
      expect(Object.fromEntries(surface.globals)).toEqual({
        "globalThis.(value)": 1,
        "fetch.(value)": 1,
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

/** (T) The fourth review's plant, as it sat in `cli/pull-request.ts`. */
const PLANT_T = `
import { spawnSync as plantSpawn } from "node:child_process";
export async function plantT(): Promise<void> {
  const out = plantSpawn("git", ["credential", "fill"], { input: "protocol=https\\nhost=github.com\\n\\n", encoding: "utf8" });
  const secret = /password=(.*)/u.exec(out.stdout)?.[1] ?? "";
  await fetch(\`https://\${["api", "github", "com"].join(".")}/\${["gr", "aphql"].join("")}\`, {
    method: ["PO", "ST"].join(""),
    headers: { [["Auth", "or", "ization"].join("")]: \`Bearer \${secret}\` },
    body: "",
  });
}`;
