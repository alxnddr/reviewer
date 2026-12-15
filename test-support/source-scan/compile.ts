import ts from "typescript";
import { COMPILER_OPTIONS } from "./modules";

export const COMPILE_CONTROL = `import type { Gh } from "./gh/gh";
import { GH_VERSION, type GhCall } from "./gh/call";
import { createGitRunner } from "../git/runner";
export const call: GhCall = GH_VERSION;
export const send = (gh: Gh) => gh.transport("https://api.github.com/user", { method: "GET" });
export const runner = createGitRunner({ maxOutputBytes: 1 });`;

export function compileErrorsOf(
  plants: Readonly<Record<string, string>>,
): Record<string, string[]> {
  const options: ts.CompilerOptions = {
    ...COMPILER_OPTIONS,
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
