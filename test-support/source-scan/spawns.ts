import { isBuiltin } from "node:module";
import { join, relative } from "node:path";
import ts from "typescript";
import {
  importedConstant,
  moduleConstant,
  moduleReferencesIn,
  parsed,
  resolveSpecifier,
  runtimeImportsOf,
} from "./modules";
import { CLIENT_FILE, INDEX_FILE, ROOT } from "./paths";

type SpawnShape = { readonly program: string; readonly argv: string };

const SPAWN_SHAPES: ReadonlyMap<string, readonly SpawnShape[]> = new Map(
  (
    [
      ["src/main/git/runner.ts", [{ program: "git", argv: "[...args]" }]],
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
      ["src/main/pull-request/ssh.ts", [{ program: "/usr/bin/ssh", argv: "[...argv]" }]],
      ["src/shared/node/ssh-host.ts", [{ program: "/usr/bin/ssh", argv: "[...argv]" }]],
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

export const SPAWNING_FILES: ReadonlySet<string> = new Set(SPAWN_SHAPES.keys());

const ARGV_SPAWNS = new Set(["spawn", "spawnSync", "execFile", "execFileSync"]);

function stringValue(value: ts.Expression | null): string | null {
  return value !== null && (ts.isStringLiteral(value) || ts.isNoSubstitutionTemplateLiteral(value))
    ? value.text
    : null;
}

function tableValues(source: ts.SourceFile, table: ts.Identifier): string[] | null {
  const value = moduleConstant(source, table.text);
  if (value === null || !ts.isObjectLiteralExpression(value)) {
    return null;
  }
  const values = value.properties.map((property) =>
    ts.isPropertyAssignment(property) && ts.isStringLiteral(property.initializer)
      ? property.initializer.text
      : null,
  );
  return values.every((entry) => entry !== null) ? values : null;
}

function programsOf(source: ts.SourceFile, argument: ts.Expression | undefined): string[] | null {
  if (argument === undefined) {
    return null;
  }
  if (ts.isStringLiteral(argument) || ts.isNoSubstitutionTemplateLiteral(argument)) {
    return [argument.text];
  }
  if (ts.isIdentifier(argument)) {
    const value = stringValue(
      moduleConstant(source, argument.text) ?? importedConstant(source, argument.text),
    );
    return value === null ? null : [value];
  }
  if (ts.isElementAccessExpression(argument) && ts.isIdentifier(argument.expression)) {
    return tableValues(source, argument.expression);
  }
  return null;
}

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

function childProcessTakenProblems(source: ts.SourceFile, file: string): string[] {
  return moduleReferencesIn(source).flatMap((reference) => {
    const target = resolveSpecifier(reference.specifier, file);
    const runtimeChildProcess =
      target.kind === "builtin" && target.name === "child_process" && !reference.typeOnly;
    const narrow =
      reference.how === "import" && reference.names.every((name) => ARGV_SPAWNS.has(name));
    return runtimeChildProcess && !narrow
      ? [`child_process taken as ${reference.how} of ${reference.names.join(", ")}`]
      : [];
  });
}

function spawnNamesIn(source: ts.SourceFile): Set<string> {
  const names = new Set<string>();
  for (const statement of source.statements) {
    if (
      !ts.isImportDeclaration(statement) ||
      !ts.isStringLiteral(statement.moduleSpecifier) ||
      !isBuiltin(statement.moduleSpecifier.text) ||
      statement.moduleSpecifier.text.replace(/^node:/u, "") !== "child_process"
    ) {
      continue;
    }
    const bindings = statement.importClause?.namedBindings;
    const elements = bindings !== undefined && ts.isNamedImports(bindings) ? bindings.elements : [];
    for (const element of elements) {
      if (!element.isTypeOnly && ARGV_SPAWNS.has((element.propertyName ?? element.name).text)) {
        names.add(element.name.text);
      }
    }
  }
  return names;
}

function spawnCallProblems(
  call: ts.CallExpression,
  source: ts.SourceFile,
  shapes: readonly SpawnShape[],
): string[] {
  const [first, second, third] = call.arguments;
  const programs = programsOf(source, first) ?? [first?.getText(source) ?? ""];
  const argv = second?.getText(source) ?? "";
  const unlisted = programs
    .filter((program) => !shapes.some((shape) => shape.program === program && shape.argv === argv))
    .map((program) => `spawns ${program} with ${argv}`);
  const readsOptions =
    third !== undefined && !ts.isArrowFunction(third) && !ts.isFunctionExpression(third);
  return [
    ...unlisted,
    ...(readsOptions ? spawnOptionsProblems(third) : []),
    ...(call.arguments.length > 3 ? ["arguments it cannot read"] : []),
  ];
}

function spawnUseProblems(
  node: ts.Identifier,
  source: ts.SourceFile,
  shapes: readonly SpawnShape[],
): string[] {
  const parent = node.parent;
  if (ts.isImportSpecifier(parent)) {
    return [];
  }
  return ts.isCallExpression(parent) && parent.expression === node
    ? spawnCallProblems(parent, source, shapes)
    : [`a spawn passed as a value: ${node.text}`];
}

export function spawnShapesIn(text: string, file: string): string[] {
  const source = parsed(text, file);
  const shapes = SPAWN_SHAPES.get(file) ?? [];
  const problems = childProcessTakenProblems(source, file);
  const spawnNames = spawnNamesIn(source);
  const visit = (node: ts.Node): void => {
    if (ts.isTypeQueryNode(node)) {
      return;
    }
    if (ts.isIdentifier(node) && spawnNames.has(node.text)) {
      problems.push(...spawnUseProblems(node, source, shapes));
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return problems;
}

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

const RESTRICTED_EXPORTS: ReadonlyMap<string, ReadonlyMap<string, ReadonlySet<string>>> = new Map([
  [CLIENT_FILE, new Map([["createGitHubClient", new Set([INDEX_FILE])]])],
]);

function overTaken(module: string, names: ReadonlySet<string>, file: string): string[] {
  const importers = RESTRICTED_MODULES.get(module);
  if (importers === undefined) {
    return [];
  }
  const allowed = importers.get(file) ?? new Set<string>();
  return [...names].filter((name) => !allowed.has("*") && !allowed.has(name));
}

function restrictedTaken(module: string, names: ReadonlySet<string>, file: string): string[] {
  return [...(RESTRICTED_EXPORTS.get(module) ?? new Map<string, ReadonlySet<string>>())]
    .filter(([name, takers]) => (names.has(name) || names.has("*")) && !takers.has(file))
    .map(([name]) => name);
}

export function restrictedImportsIn(text: string, file: string): string[] {
  return [...runtimeImportsOf(text, file)].flatMap(([module, names]) => {
    const taken = [
      ...new Set([...overTaken(module, names, file), ...restrictedTaken(module, names, file)]),
    ];
    return taken.length === 0 ? [] : [`${relative(ROOT, module)}: ${taken.join(", ")}`];
  });
}
