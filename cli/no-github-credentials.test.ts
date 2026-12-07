import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

// `rvw` never holds, reads or forwards a GitHub credential, and has no way to reach GitHub at all
// (`next-features.md`, Decisions and C4). `rvw` is what the reader's agents run, so this is the
// line the threat model draws: whatever an agent can make `rvw` do, talking to GitHub is not among
// it. The app posts; the CLI records which pull request a review is of (`--pr`) and stays offline.
//
// Asserted against the source, in the form of `src/renderer/src/dom-ids.test.ts`, because nothing
// else can see it: an `api.github.com` in a URL string, an `env["GITHUB_TOKEN"]` read or a
// `spawnSync("gh", ["api", …])` typechecks like anything else. Four rules, each proved to bite on
// planted samples below:
//
//   1. **The words.** Every file under `cli/` — tests included, since a test helper that read a
//      token from the environment would be the same leak one step removed — except this one,
//      which has to spell what it forbids, names no `api.github.com`, `GITHUB_TOKEN` or
//      `GH_TOKEN`.
//   2. **Every process `rvw` can start is named.** The reader's `gh` is signed in with a `repo`
//      token and signs whatever it is asked to send, so a `gh` spawn is a way to GitHub that
//      writes no token and no API host. The rule reads the TypeScript AST of every module `rvw`
//      ships — the import graph from `cli/index.ts`, followed through every relative import into
//      `src/shared/` and `src/tools/`, not a hand-kept list — and requires each `child_process`
//      call to name its program as a string literal (or a module-level `const` holding one) from
//      `SHIPPED_COMMANDS`: `git`, `/usr/bin/ssh` and `/usr/bin/open`. `child_process` may be
//      bound only by name, and only to the four calls that take a program and an argv
//      (`spawn`, `spawnSync`, `execFile`, `execFileSync`): `exec` and `execSync` hand a whole
//      command line to a shell, `fork` runs a module path, and a namespace binding or a spawn
//      passed around as a value is a call this rule cannot read. No `shell` option, no options
//      it cannot read (a spread of anything but object literals), and no other way to reach
//      `child_process` (`require`, `import()`, `createRequire`, a re-export: any other string
//      naming it). The suite's own helpers under `cli/` that ship nowhere (`fixtures.ts`,
//      `bundle.setup.ts`) are held to the same rule with `node` and `bun` added.
//   3. **The bundle that ships**, `dist/rvw.js` (built once for the suite by `bundle.setup.ts`),
//      for what the graph does not cover: dependencies. It is held to rule 1's words plus what a
//      credential path or a `gh` call would leave in it: an `Authorization` header, `gh auth
//      token`, `hosts.yml` (where `gh` keeps its token), a string that is `gh` or a path ending
//      `/gh`, a `gh <subcommand>` command line, and `graphql`. These are string contents, which a
//      minifier keeps, quotes aside — the rules accept all three quote characters for that reason.
//      It must not name `src/main/` either: `bun build` marks each module with a `// <path>`
//      comment, so a module of the app's GitHub code bundled into `rvw` names itself (this one
//      would not survive a `--minify`, which `build:cli` does not pass). And it may mention
//      `child_process` no more times than the graph's modules import it, so a dependency that
//      starts spawning is a failure here.
//   4. **What none of this holds.** The arguments. `git` and ssh can each be told to run another
//      program — a `git -c alias.x='!gh api …'`, an `ssh -o ProxyCommand=…`, a `GIT_SSH_COMMAND`
//      in the environment — and the AST rule does not read argv or env. A `gh` named that way
//      still leaves `gh api` or `"gh"` in the bundle, which rule 3 refuses; a program named
//      another way is for the reader of the diff that adds it. Prose in `src/shared/` that names
//      `api.github.com` in a comment is not in the bundle: the bundler drops comments.

const CLI_ROOT = __dirname;
const THIS_FILE = __filename;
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
type SpawnScan = { readonly commands: readonly string[]; readonly problems: readonly string[] };

/** The source text of a module, or null when there is no such file. */
type ReadSource = (path: string) => string | null;

const CODE_EXTENSIONS = [".ts", ".tsx", ".mts", ".mjs", ".js"];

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

/** The file a relative specifier names, or null for data (`../package.json`), which holds no
 * code. An import that resolves to nothing throws, so a module of a new kind cannot fall out of
 * the graph unseen. */
function resolveModule(from: string, specifier: string, read: ReadSource): string | null {
  const base = resolve(dirname(from), specifier);
  if (base.endsWith(".json")) {
    return null;
  }
  const candidates = [
    base,
    ...CODE_EXTENSIONS.map((extension) => `${base}${extension}`),
    ...CODE_EXTENSIONS.map((extension) => join(base, `index${extension}`)),
  ];
  const found = candidates.find(
    (candidate) =>
      CODE_EXTENSIONS.some((extension) => candidate.endsWith(extension)) &&
      read(candidate) !== null,
  );
  if (found === undefined) {
    throw new Error(`${from} imports ${specifier}, which resolves to no module`);
  }
  return found;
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
  return { commands: command === null ? [] : [command], problems };
}

/** The programs one module starts and the calls this test cannot read (rule 2 of the header). */
function spawnsIn(text: string, file = "sample.ts"): SpawnScan {
  const source = parse(text, file);
  const commands: string[] = [];
  const problems: string[] = [];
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
    } else {
      problems.push(`a spawn passed as a value: ${node.text}`);
    }
  });
  return { commands, problems };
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
});
