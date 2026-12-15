// rvw has no way to reach GitHub and never reads a GitHub credential: allow-lists over its import
// graph, spawns, git subcommands and shipped bundle, each rule proved to bite on planted samples.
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

// Reads the whole import graph and bundle on the AST: CPU-bound, so its own budget.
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

const SHIPPED_COMMANDS: ReadonlySet<string> = new Set(["git", "/usr/bin/ssh", "/usr/bin/open"]);

const TEST_SUPPORT_COMMANDS: ReadonlySet<string> = new Set([...SHIPPED_COMMANDS, "node", "bun"]);

const CHILD_PROCESS = new Set(["child_process", "node:child_process"]);

const ARGV_SPAWNS = new Set(["spawn", "spawnSync", "execFile", "execFileSync"]);

const BUN_SPAWNS = new Set(["spawn", "spawnSync", "$"]);

type SpawnScan = {
  readonly commands: readonly string[];
  readonly problems: readonly string[];
  readonly calls?: readonly { readonly command: string; readonly argv: string }[];
};

type ReadSource = (path: string) => string | null;

function forbiddenIn(text: string, rules: Readonly<Record<string, RegExp>> = FORBIDDEN): string[] {
  return Object.entries(rules)
    .filter(([, pattern]) => pattern.test(text))
    .map(([name]) => name);
}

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

const COMPILER_OPTIONS: ts.CompilerOptions =
  ts.getParsedCommandLineOfConfigFile(join(CLI_ROOT, "..", "tsconfig.tools.json"), undefined, {
    ...ts.sys,
    onUnRecoverableConfigFileDiagnostic: () => {},
  })?.options ?? {};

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

function spawnsIn(text: string, file = "sample.ts"): SpawnScan {
  const { commands, problems } = scanSpawns(text, file);
  return { commands, problems };
}

function spawnReachedOtherwise(node: ts.Node, importSpecifiers: ReadonlySet<ts.Node>): string[] {
  const problems: string[] = [];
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
  return problems;
}

function isNameOnly(node: ts.Identifier): boolean {
  const parent = node.parent;
  return (
    ts.isImportSpecifier(parent) ||
    ((ts.isPropertyAccessExpression(parent) ||
      ts.isPropertyAssignment(parent) ||
      ts.isMethodDeclaration(parent) ||
      ts.isPropertyDeclaration(parent)) &&
      parent.name === node)
  );
}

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
    problems.push(...spawnReachedOtherwise(node, importSpecifiers));
    if (!ts.isIdentifier(node) || !spawnNames.has(node.text) || isNameOnly(node)) {
      return;
    }
    const parent = node.parent;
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

const SPAWN_SHAPES: ReadonlyMap<string, readonly { command: string; argv: string }[]> = new Map([
  [join(CLI_ROOT, "git.ts"), [{ command: "git", argv: '["-C", repo, ...args]' }]],
  [join(CLI_ROOT, "launch.ts"), [{ command: "/usr/bin/open", argv: "[...args]" }]],
  [
    join(CLI_ROOT, "..", "src", "shared", "node", "ssh-host.ts"),
    [{ command: "/usr/bin/ssh", argv: "[...argv]" }],
  ],
]);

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
    "a `.reviewer.zip`'s read and write (`review-store/zip-read.ts`, `zip.ts`) — bytes in memory, no stream, no network",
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

const NETWORK_GLOBALS = new Set(["fetch", "XMLHttpRequest", "WebSocket", "EventSource"]);
const RUNTIME_GLOBALS = new Set(["navigator", "Bun", "Deno", "globalThis", "global"]);
const BROWSER_GLOBAL_OBJECTS = new Set(["window", "self"]);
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
const COMPUTED_GLOBALS = new Set(["process", "Object", "Function", "Symbol", "JSON", "Buffer"]);

const GIT_PROGRAM_TEXT =
  /alias\.|sshcommand|GIT_SSH|GIT_CONFIG_PARAMETERS|GIT_CONFIG_COUNT|GIT_CONFIG_KEY|--upload-pack|--receive-pack|--config-env|--exec-path|GIT_EXEC_PATH|ext::|credential|askpass|core\.fsmonitor|fsmonitor\s*=|hookspath|diff\.external|GIT_EXTERNAL_DIFF|core\.pager|GIT_PAGER|core\.editor|GIT_EDITOR|gpg\.program|uploadpack\./iu;
const GIT_PROGRAM_OPTIONS = new Set(["-c", "-u", "--exec-path", "--config-env"]);
const GIT_CONFIG_FILE = join(CLI_ROOT, "..", "src", "shared", "node", "git-diff.ts");
const GIT_COMMAND_TYPES = /\b(?:CliGitInvocation|CliGitSubcommand|GitInvocation)\b/u;

function unwrapped(node: ts.Expression): ts.Expression {
  return ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isTypeAssertionExpression(node) ||
    ts.isSatisfiesExpression(node) ||
    ts.isNonNullExpression(node)
    ? unwrapped(node.expression)
    : node;
}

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

type SurfaceSite = {
  readonly source: ts.SourceFile;
  readonly file: string;
  readonly declared: ReadonlySet<string>;
};

function declaredNames(source: ts.SourceFile): Set<string> {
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
  return declared;
}

function identifierProblems(node: ts.Node, { declared }: SurfaceSite): string[] {
  if (!ts.isIdentifier(node)) {
    return [];
  }
  const problems: string[] = [];
  if (NETWORK_GLOBALS.has(node.text)) {
    problems.push(`network global: ${node.text}`);
  }
  const read = !isPropertyName(node) && !ts.isModuleDeclaration(node.parent);
  if (
    read &&
    (RUNTIME_GLOBALS.has(node.text) ||
      (BROWSER_GLOBAL_OBJECTS.has(node.text) && !declared.has(node.text)))
  ) {
    problems.push(`global: ${node.text}`);
  }
  if (read && LOADER_NAMES.has(node.text)) {
    problems.push(`runs or loads by a value: ${node.text}`);
  }
  return problems;
}

function loaderProblems(node: ts.Node, { source }: SurfaceSite): string[] {
  const problems: string[] = [];
  if (
    (ts.isPropertyAccessExpression(node) && LOADER_PROPERTIES.has(node.name.text)) ||
    (ts.isElementAccessExpression(node) &&
      ts.isStringLiteralLike(node.argumentExpression) &&
      (LOADER_PROPERTIES.has(node.argumentExpression.text) ||
        NETWORK_GLOBALS.has(node.argumentExpression.text)))
  ) {
    problems.push(`runs or loads by a value: .${node.getText(source).split(/[.[]/u).at(-1) ?? ""}`);
  }
  return problems;
}

function computedLoadProblems(node: ts.Node): string[] {
  const problems: string[] = [];
  if (
    ts.isCallExpression(node) &&
    (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
      (ts.isIdentifier(node.expression) && node.expression.text === "require") ||
      (ts.isPropertyAccessExpression(node.expression) &&
        node.expression.name.text === "require")) &&
    (node.arguments[0] === undefined || !isStringish(node.arguments[0]))
  ) {
    problems.push("a module loaded by a computed name");
  }
  return problems;
}

function reflectionProblems(node: ts.Node, { source }: SurfaceSite): string[] {
  const problems: string[] = [];
  if (
    (ts.isIdentifier(node) && !isPropertyName(node) && INTRINSIC_NAMES.has(node.text)) ||
    (ts.isPropertyAccessExpression(node) && INTRINSIC_PROPERTIES.has(node.name.text)) ||
    (ts.isElementAccessExpression(node) &&
      ts.isStringLiteralLike(node.argumentExpression) &&
      INTRINSIC_PROPERTIES.has(node.argumentExpression.text))
  ) {
    problems.push("reflects on or rewrites a built-in");
  }
  if (
    ts.isElementAccessExpression(node) &&
    ts.isIdentifier(unwrapped(node.expression)) &&
    COMPUTED_GLOBALS.has(unwrapped(node.expression).getText(source)) &&
    !ts.isStringLiteralLike(node.argumentExpression) &&
    !ts.isNumericLiteral(node.argumentExpression)
  ) {
    problems.push(`a member of ${unwrapped(node.expression).getText(source)} by a computed name`);
  }
  return problems;
}

function gitProgramProblems(node: ts.Node, { source, file }: SurfaceSite): string[] {
  const problems: string[] = [];
  const piece =
    isStringish(node) ||
    ts.isTemplateHead(node) ||
    ts.isTemplateMiddle(node) ||
    ts.isTemplateTail(node)
      ? node.text
      : null;
  if (piece !== null && GIT_PROGRAM_TEXT.test(piece)) {
    problems.push(`git runs a program or hands over a credential: ${piece.trim().slice(0, 40)}`);
  }
  if (piece !== null && GIT_PROGRAM_OPTIONS.has(piece.trim()) && file !== GIT_CONFIG_FILE) {
    problems.push(`a git option that runs a program: ${piece.trim()}`);
  }
  if (
    (ts.isAsExpression(node) || ts.isTypeAssertionExpression(node)) &&
    GIT_COMMAND_TYPES.test(node.type.getText(source))
  ) {
    problems.push("a git command cast into being");
  }
  return problems;
}

const SURFACE_CHECKS: readonly ((node: ts.Node, site: SurfaceSite) => string[])[] = [
  identifierProblems,
  loaderProblems,
  computedLoadProblems,
  reflectionProblems,
  gitProgramProblems,
];

function moduleProblem(reference: ModuleReference): string | null {
  if (reference.typeOnly) {
    return null;
  }
  if (isBuiltin(reference.specifier)) {
    const name = reference.specifier.replace(/^node:/u, "");
    return CLI_BUILTINS.has(name) ? null : `builtin ${name}`;
  }
  if (/^[./]/u.test(reference.specifier)) {
    return null;
  }
  const parts = reference.specifier.split("/");
  const name = (reference.specifier.startsWith("@") ? parts.slice(0, 2) : parts.slice(0, 1)).join(
    "/",
  );
  return CLI_PACKAGES.has(name) ? null : `package ${name}`;
}

function networkSurfaceIn(text: string, file: string): string[] {
  const source = parse(text, file);
  const problems = new Set<string>();
  const site = { source, file, declared: declaredNames(source) };
  walk(source, (node) => {
    for (const problem of SURFACE_CHECKS.flatMap((check) => check(node, site))) {
      problems.add(problem);
    }
  });
  for (const reference of moduleReferencesIn(source)) {
    const problem = moduleProblem(reference);
    if (problem !== null) {
      problems.add(problem);
    }
  }
  return [...problems].toSorted();
}

type ModuleReference = { readonly specifier: string; readonly typeOnly: boolean };

function importTypeOnly(clause: ts.ImportClause | undefined): boolean {
  const bindings = clause?.namedBindings;
  return (
    clause !== undefined &&
    (clause.isTypeOnly ||
      (clause.name === undefined &&
        bindings !== undefined &&
        ts.isNamedImports(bindings) &&
        bindings.elements.length > 0 &&
        bindings.elements.every((element) => element.isTypeOnly)))
  );
}

function loadedModule(node: ts.Node): ModuleReference | null {
  if (
    ts.isCallExpression(node) &&
    (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
      (ts.isIdentifier(node.expression) && node.expression.text === "require")) &&
    node.arguments[0] !== undefined &&
    isStringish(node.arguments[0])
  ) {
    return { specifier: node.arguments[0].text, typeOnly: false };
  }
  return null;
}

function moduleReferenceOf(node: ts.Node): ModuleReference | null {
  if (ts.isImportDeclaration(node) && isStringish(node.moduleSpecifier)) {
    return { specifier: node.moduleSpecifier.text, typeOnly: importTypeOnly(node.importClause) };
  }
  if (
    ts.isExportDeclaration(node) &&
    node.moduleSpecifier !== undefined &&
    isStringish(node.moduleSpecifier)
  ) {
    return { specifier: node.moduleSpecifier.text, typeOnly: node.isTypeOnly };
  }
  if (
    ts.isImportEqualsDeclaration(node) &&
    ts.isExternalModuleReference(node.moduleReference) &&
    isStringish(node.moduleReference.expression)
  ) {
    return { specifier: node.moduleReference.expression.text, typeOnly: node.isTypeOnly };
  }
  return loadedModule(node);
}

function moduleReferencesIn(source: ts.SourceFile): ModuleReference[] {
  const found: ModuleReference[] = [];
  walk(source, (node) => {
    const reference = moduleReferenceOf(node);
    if (reference !== null) {
      found.push(reference);
    }
  });
  return found;
}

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

const BUNDLE_GLOBALS: ReadonlyMap<string, number> = new Map([
  ["globalThis.(value)", 11],
  ["globalThis.(typeof)", 8],
  ["globalThis.__zod_globalConfig", 1],
  ["globalThis.__zod_globalRegistry", 1],
  ["global.(value)", 9],
  ["global.(typeof)", 5],
  ["self.(value)", 18],
  ["self.(typeof)", 5],
  ["global.Object", 4],
  ["self.Object", 4],
  ["globalThis.__mermaidProfiler", 1],
  ["globalThis.injected", 1],
  ["globalThis.mermaidCaptureSizes", 1],
  ["Function.(value)", 10],
  ["Function.prototype", 9],
  ["eval.(value)", 2],
  ["navigator.(typeof)", 5],
  ["navigator.userAgent", 8],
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

const BUNDLE_WATCHED = new Set([
  ...NETWORK_GLOBALS,
  ...RUNTIME_GLOBALS,
  ...BROWSER_GLOBAL_OBJECTS,
  "eval",
  "Function",
  "require",
]);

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

function bundleLoad(node: ts.Node, requires: ReadonlySet<string>): string | null {
  if (ts.isImportDeclaration(node) && isStringish(node.moduleSpecifier)) {
    return node.moduleSpecifier.text;
  }
  if (!ts.isCallExpression(node)) {
    return null;
  }
  const callee = node.expression;
  const loads =
    callee.kind === ts.SyntaxKind.ImportKeyword ||
    (ts.isIdentifier(callee) && requires.has(callee.text));
  if (!loads) {
    return null;
  }
  const [first] = node.arguments;
  return first !== undefined && isStringish(first) ? first.text : "(computed)";
}

function readKind(node: ts.Identifier): string {
  const parent = node.parent;
  if (ts.isPropertyAccessExpression(parent) && parent.expression === node) {
    return parent.name.text;
  }
  return ts.isTypeOfExpression(parent) ? "(typeof)" : "(value)";
}

function bundleGlobalRead(
  node: ts.Node,
  checker: ts.TypeChecker,
  source: ts.SourceFile,
): string | null {
  if (!ts.isIdentifier(node) || !BUNDLE_WATCHED.has(node.text) || isPropertyName(node)) {
    return null;
  }
  const local = checker
    .getSymbolAtLocation(node)
    ?.declarations?.some((declaration) => declaration.getSourceFile() === source);
  return local === true ? null : `${node.text}.${readKind(node)}`;
}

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
    const loaded = bundleLoad(node, requires);
    if (loaded !== null) {
      modules.add(loaded);
    }
    const key = bundleGlobalRead(node, checker, source);
    if (key !== null) {
      globals.set(key, (globals.get(key) ?? 0) + 1);
    }
  });
  return { globals, modules };
}

describe("rvw and GitHub credentials", () => {
  it("the rules bite", () => {
    expect(forbiddenIn('fetch("https://api.github.com/user")')).toEqual(["githubApi"]);
    expect(forbiddenIn('const token = env["GITHUB_TOKEN"];')).toEqual(["githubToken"]);
    expect(forbiddenIn("process.env.GH_TOKEN ?? ''")).toEqual(["ghToken"]);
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
    expect(
      spawnsIn(
        `${named}spawnSync("gh", ["api", "repos/o/r/pulls/1", "--hostname", "github.com"]);`,
      ),
    ).toEqual({ commands: ["gh"], problems: [] });
    expect(
      spawnsIn(`${named}const tool = ["g", "h"].join("");\nspawnSync(tool, ["api", "user"]);`),
    ).toEqual({ commands: [], problems: ["a computed command"] });
    expect(
      spawnsIn(`${named}const SSH = "/usr/bin/ssh";\nexecFile(SSH, ["-G", "--", "h"], {});`),
    ).toEqual({ commands: ["/usr/bin/ssh"], problems: [] });
    expect(
      spawnsIn(`${named}const SSH = "/usr/bin/ssh";\nfunction f(SSH: string) { spawnSync(SSH); }`),
    ).toEqual({ commands: [], problems: ["a computed command"] });
    expect(spawnsIn(`${named}let tool = "git";\nspawnSync(tool, []);`).problems).toEqual([
      "a computed command",
    ]);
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
    expect(
      spawnsIn('import type { ChildProcess } from "node:child_process";\nlet c: ChildProcess;'),
    ).toEqual({ commands: [], problems: [] });
  });

  it("the graph follows a spawn into a shared module", () => {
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
    expect(shown).toEqual(
      expect.arrayContaining(["cli/git.ts", "cli/launch.ts", "src/shared/node/ssh-host.ts"]),
    );
    expect(spawnOffenders(graph, SHIPPED_COMMANDS, readFromDisk, root)).toEqual([]);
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
    expect(
      networkSurfaceIn(
        "const fetched = x.fetchedAt; function f(window: Win) { window.focus(); } const n = o.navigator;",
        at,
      ),
    ).toEqual([]);
  });

  it("the git helper refuses, at run time, what the types refuse: a split word typed any", () => {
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
