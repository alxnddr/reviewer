import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { isBuiltin } from "node:module";
import { dirname, extname, join } from "node:path";
import ts from "typescript";
import { ROOT } from "./paths";

export const COMPILER_OPTIONS: ts.CompilerOptions =
  ts.getParsedCommandLineOfConfigFile(join(ROOT, "tsconfig.node.json"), undefined, {
    ...ts.sys,
    onUnRecoverableConfigFileDiagnostic: () => {},
  })?.options ?? {};
const RESOLUTION_CACHE = ts.createModuleResolutionCache(ROOT, (name) => name, COMPILER_OPTIONS);

const ASSET_QUERY = "?asset";
const CODE_EXTENSIONS = new Set([".ts", ".tsx", ".mts", ".cts", ".js", ".mjs", ".cjs", ".jsx"]);

export function parsed(text: string, file: string): ts.SourceFile {
  return ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
}

export function literalOf(node: ts.Node | undefined): string | null {
  return node !== undefined &&
    (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node))
    ? node.text
    : null;
}

export function isPropertyName(node: ts.Identifier): boolean {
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

export function unwrapped(node: ts.Expression): ts.Expression {
  return ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isTypeAssertionExpression(node) ||
    ts.isSatisfiesExpression(node) ||
    ts.isNonNullExpression(node)
    ? unwrapped(node.expression)
    : node;
}

function filesUnder(dir: string, take: (name: string) => boolean): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      found.push(...filesUnder(path, take));
    } else if (take(entry.name)) {
      found.push(path);
    }
  }
  return found;
}

export function sourceFiles(dir: string): string[] {
  return filesUnder(dir, (name) => /\.tsx?$/u.test(name) && !/\.test\.tsx?$/u.test(name));
}

export function dataFiles(dir: string): string[] {
  return filesUnder(dir, (name) => /\.(?:js|mjs|cjs|json)$/u.test(name));
}

export type ModuleTarget =
  | { readonly kind: "builtin"; readonly name: string }
  | { readonly kind: "file"; readonly path: string }
  | { readonly kind: "package"; readonly name: string }
  | { readonly kind: "asset" }
  | { readonly kind: "unresolved" };

function packageNameOf(specifier: string): string {
  const parts = specifier.split("/");
  return (specifier.startsWith("@") ? parts.slice(0, 2) : parts.slice(0, 1)).join("/");
}

export function resolveSpecifier(specifier: string, file: string): ModuleTarget {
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

export type ModuleReference = {
  readonly specifier: string;
  readonly names: readonly string[];
  readonly typeNames: readonly string[];
  readonly typeOnly: boolean;
  readonly how: "import" | "export" | "importEquals" | "call";
};

function elementNames(
  elements: readonly (ts.ImportSpecifier | ts.ExportSpecifier)[],
  typeOnly: boolean,
): string[] {
  return elements
    .filter((element) => element.isTypeOnly === typeOnly)
    .map((element) => (element.propertyName ?? element.name).text);
}

function importReference(node: ts.ImportDeclaration): ModuleReference | null {
  if (!ts.isStringLiteral(node.moduleSpecifier)) {
    return null;
  }
  const clause = node.importClause;
  const bindings = clause?.namedBindings;
  const named = bindings !== undefined && ts.isNamedImports(bindings) ? bindings.elements : [];
  const names = [
    ...(clause?.name === undefined ? [] : ["default"]),
    ...(bindings !== undefined && ts.isNamespaceImport(bindings)
      ? ["*"]
      : elementNames(named, false)),
  ];
  const typeOnly =
    clause !== undefined && (clause.isTypeOnly || (names.length === 0 && named.length > 0));
  return {
    specifier: node.moduleSpecifier.text,
    names,
    typeNames: elementNames(named, true),
    typeOnly,
    how: "import",
  };
}

function exportReference(node: ts.ExportDeclaration): ModuleReference | null {
  if (node.moduleSpecifier === undefined || !ts.isStringLiteral(node.moduleSpecifier)) {
    return null;
  }
  const clause = node.exportClause;
  const named = clause !== undefined && ts.isNamedExports(clause) ? clause.elements : null;
  const names = named === null ? ["*"] : elementNames(named, false);
  return {
    specifier: node.moduleSpecifier.text,
    names,
    typeNames: named === null ? [] : elementNames(named, true),
    typeOnly: node.isTypeOnly || names.length === 0,
    how: "export",
  };
}

export function isLoaderCall(node: ts.CallExpression): boolean {
  const callee = node.expression;
  return (
    callee.kind === ts.SyntaxKind.ImportKeyword ||
    (ts.isIdentifier(callee) && callee.text === "require") ||
    (ts.isPropertyAccessExpression(callee) && callee.name.text === "require")
  );
}

function importEqualsReference(node: ts.ImportEqualsDeclaration): ModuleReference | null {
  if (!ts.isExternalModuleReference(node.moduleReference)) {
    return null;
  }
  const specifier = literalOf(node.moduleReference.expression);
  return specifier === null
    ? null
    : { specifier, names: ["*"], typeNames: [], typeOnly: node.isTypeOnly, how: "importEquals" };
}

function callReference(node: ts.CallExpression): ModuleReference | null {
  const specifier = isLoaderCall(node) ? literalOf(node.arguments[0]) : null;
  return specifier === null
    ? null
    : { specifier, names: ["*"], typeNames: [], typeOnly: false, how: "call" };
}

function referenceOf(node: ts.Node): ModuleReference | null {
  if (ts.isImportDeclaration(node)) {
    return importReference(node);
  }
  if (ts.isExportDeclaration(node)) {
    return exportReference(node);
  }
  if (ts.isImportEqualsDeclaration(node)) {
    return importEqualsReference(node);
  }
  return ts.isCallExpression(node) ? callReference(node) : null;
}

export function moduleReferencesIn(source: ts.SourceFile): ModuleReference[] {
  const found: ModuleReference[] = [];
  const visit = (node: ts.Node): void => {
    const reference = referenceOf(node);
    if (reference !== null) {
      found.push(reference);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

export function runtimeImportsOf(text: string, file: string): Map<string, Set<string>> {
  const found = new Map<string, Set<string>>();
  for (const reference of moduleReferencesIn(parsed(text, file))) {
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

function declaresName(node: ts.Node, name: string): boolean {
  return (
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
  );
}

export function moduleConstant(source: ts.SourceFile, name: string): ts.Expression | null {
  const declarations: ts.Node[] = [];
  const visit = (node: ts.Node): void => {
    if (declaresName(node, name)) {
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

export function importedConstant(source: ts.SourceFile, name: string): ts.Expression | null {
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
    const exporting = parsed(readFileSync(target.path, "utf8"), target.path);
    return moduleConstant(exporting, (element.propertyName ?? element.name).text);
  }
  return null;
}
