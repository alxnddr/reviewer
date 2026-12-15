import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";
import { compileErrorsOf } from "../../../test-support/source-scan/compile";
import { moduleConstant, parsed } from "../../../test-support/source-scan/modules";
import { INDEX_FILE, ROOT } from "../../../test-support/source-scan/paths";
import { requestShapesIn } from "../../../test-support/source-scan/requests";
import { restrictedImportsIn, spawnShapesIn } from "../../../test-support/source-scan/spawns";

vi.setConfig({ testTimeout: 60_000 });

const COMMAND_DIR = join(ROOT, "src", "main", "agent-command");
const COMMAND_SHELL_FILE = join(COMMAND_DIR, "shell.ts");

const COMMAND_ARGV = '["-ilc", ...SCRIPTS[launch.script], ...operandsOf(launch.values)]';

const PLANT_AC = `import { checkScript, startShell, type ShellAccount } from "./shell";
export const fromString = (account: ShellAccount, text: string) =>
  startShell({ account, script: text, values: { kind: "check", program: "x" }, stdout: "ignore", stderr: "ignore" });
export const literal = (account: ShellAccount) =>
  startShell({ account, script: "touch /tmp/x", values: { kind: "check", program: "x" }, stdout: "ignore", stderr: "ignore" });
export const fromLine = (line: string) => checkScript(line);`;
const CONTROL_AC = `import { checkScript, startShell, type ShellAccount } from "./shell";
export const check = (account: ShellAccount) =>
  startShell({ account, script: checkScript("zsh"), values: { kind: "check", program: "x" }, stdout: "ignore", stderr: "ignore" });`;

const SPAWN_READ = "SCRIPTS read by the spawn";

function isExported(table: ts.Expression): boolean {
  let statement: ts.Node | undefined = table.parent;
  while (statement !== undefined && !ts.isVariableStatement(statement)) {
    statement = statement.parent;
  }
  return (
    statement !== undefined &&
    ts.isVariableStatement(statement) &&
    statement.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword) === true
  );
}

function isPlainScript(property: ts.ObjectLiteralElementLike): boolean {
  return (
    ts.isPropertyAssignment(property) &&
    (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name)) &&
    ts.isArrayLiteralExpression(property.initializer) &&
    property.initializer.elements.length > 0 &&
    property.initializer.elements.every(
      (element) => ts.isStringLiteral(element) || ts.isNoSubstitutionTemplateLiteral(element),
    )
  );
}

function entryProblems(table: ts.Expression, source: ts.SourceFile): string[] {
  if (!ts.isObjectLiteralExpression(table)) {
    return [`SCRIPTS is not an object literal: ${table.getText(source)}`];
  }
  return table.properties
    .filter((property) => !isPlainScript(property))
    .map((property) => `a script that is not string literals: ${property.getText(source)}`);
}

function isSpawnRead(node: ts.Identifier, source: ts.SourceFile): boolean {
  const access = node.parent;
  const spread = access.parent;
  const argv = spread?.parent;
  const call = argv?.parent;
  return (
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
    call.expression.text === "spawn"
  );
}

function scriptUses(source: ts.SourceFile): string[] {
  const uses: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isTypeQueryNode(node)) {
      return;
    }
    if (
      ts.isIdentifier(node) &&
      node.text === "SCRIPTS" &&
      !(ts.isVariableDeclaration(node.parent) && node.parent.name === node)
    ) {
      uses.push(
        isSpawnRead(node, source) ? SPAWN_READ : `SCRIPTS used: ${node.parent.getText(source)}`,
      );
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return uses;
}

function scriptTableProblems(text: string): string[] {
  const source = parsed(text, COMMAND_SHELL_FILE);
  const table = moduleConstant(source, "SCRIPTS");
  if (table === null) {
    return ["SCRIPTS is not one module const"];
  }
  const uses = scriptUses(source);
  const reads = uses.filter((use) => use === SPAWN_READ).length;
  return [
    ...(isExported(table) ? ["SCRIPTS is exported"] : []),
    ...entryProblems(table, source),
    ...uses.filter((use) => use !== SPAWN_READ),
    ...(reads === 1 ? [] : [`SCRIPTS read by ${reads} spawns`]),
  ];
}

describe("never submit: the reader's command is held to its one shell", () => {
  const shell = readFileSync(COMMAND_SHELL_FILE, "utf8");
  const planted = (marker: string, replacement: string): string => {
    expect(shell).toContain(marker);
    return shell.replace(marker, () => replacement);
  };
  const TABLE_END = "} as const;\n\nexport type ShellScript";

  it("refuses the shell handed -c, or -ilc with anything but the table's script", () => {
    expect(spawnShapesIn(shell, COMMAND_SHELL_FILE)).toEqual([]);
    const withC = planted(COMMAND_ARGV, '["-c", text]');
    expect(spawnShapesIn(withC, COMMAND_SHELL_FILE)).toEqual([
      'spawns launch.account.shell with ["-c", text]',
    ]);
    expect(requestShapesIn(withC, COMMAND_SHELL_FILE)).toContain("gitRunsAProgram");
    expect(
      spawnShapesIn(planted(COMMAND_ARGV, '["-ilc", someString]'), COMMAND_SHELL_FILE),
    ).toEqual(['spawns launch.account.shell with ["-ilc", someString]']);
    const spliced = '["-ilc", ...SCRIPTS[launch.script], line, ...operandsOf(launch.values)]';
    expect(spawnShapesIn(planted(COMMAND_ARGV, spliced), COMMAND_SHELL_FILE)).toEqual([
      `spawns launch.account.shell with ${spliced}`,
    ]);
  });

  it("refuses a script table that holds, or can be made to hold, anything but string literals", () => {
    expect(scriptTableProblems(shell)).toEqual([]);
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
    expect(
      scriptTableProblems(
        planted(
          "export function startShell(launch: ShellLaunch): ChildProcess {",
          "export function startShell(launch: ShellLaunch): ChildProcess {\n  const SCRIPTS = { run: [launch.cwd] };",
        ),
      ),
    ).toEqual(["SCRIPTS is not one module const"]);
  });

  it("refuses another program, and a shell option, in that file", () => {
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

  it("refuses shell.ts imported by anything but the runner, the handlers among them", () => {
    expect(
      restrictedImportsIn(
        'import { startShell } from "./shell";',
        join(COMMAND_DIR, "handlers.ts"),
      ),
    ).toEqual(["src/main/agent-command/shell.ts: startShell"]);
    expect(
      restrictedImportsIn('import { runScript } from "./agent-command/shell";', INDEX_FILE),
    ).toEqual(["src/main/agent-command/shell.ts: runScript"]);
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
    expect(
      restrictedImportsIn(
        'import { createCommandRig } from "./agent-command/fixture";',
        INDEX_FILE,
      ),
    ).toEqual(["src/main/agent-command/fixture.ts: createCommandRig"]);
  });

  it(
    "does not compile: a script is a name in SCRIPTS, never a string",
    { timeout: 120_000 },
    () => {
      const plant = join(COMMAND_DIR, "plant-ac.ts");
      const control = join(COMMAND_DIR, "plant-ac-control.ts");
      const errors = compileErrorsOf({ [plant]: PLANT_AC, [control]: CONTROL_AC });
      expect(errors[control]).toEqual([]);
      const text = errors[plant]?.join("\n") ?? "";
      const scripts = `'"run" | "runFish" | "check" | "checkFish"'`;
      expect(text).toContain(`Type 'string' is not assignable to type ${scripts}.`);
      expect(text).toContain(`Type '"touch /tmp/x"' is not assignable to type ${scripts}.`);
      expect(text).toContain(
        "Argument of type 'string' is not assignable to parameter of type 'ScriptFamily'.",
      );
    },
  );
});
