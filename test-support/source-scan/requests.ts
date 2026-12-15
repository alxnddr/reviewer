import ts from "typescript";
import { importShapesIn } from "./imports";
import { isLoaderCall, isPropertyName, literalOf, parsed, unwrapped } from "./modules";
import {
  CLIENT_FILE,
  DOCUMENTS_FILE,
  GH_CALL_FILE,
  GITHUB_DIR,
  NETWORK_GLOBALS_FILE,
} from "./paths";
import {
  ALLOWED_TYPE_ESCAPES,
  BROWSER_GLOBAL_OBJECTS,
  GIT_CONFIG_FILES,
  GIT_PROGRAM_TEXT,
  GLOBAL_NAMES,
  GLOBAL_OBJECTS,
  IMPORT_SHAPES_IN_REQUESTS,
  INTRINSIC_NAMES,
  INTRINSIC_PROPERTIES,
  LAUNDERING_TYPES,
  LOADER_NAMES,
  LOADER_PROPERTIES,
  NETWORK_GLOBALS,
  SESSION_EVENTS,
  SESSION_HOOKS,
  SESSION_READS,
  SHARED_WRITES,
} from "./request-tables";

type Scan = {
  readonly source: ts.SourceFile;
  readonly file: string;
  readonly inGitHubDir: boolean;
  readonly allowedEscapes: ReadonlySet<string>;
  readonly importedNames: ReadonlySet<string>;
  readonly declaredNames: ReadonlySet<string>;
};

type Rule = (node: ts.Node, scan: Scan) => boolean;

function textOf(node: ts.Node, scan: Scan): string {
  return node.getText(scan.source);
}

function keyName(name: ts.Node, scan: Scan): string {
  return textOf(name, scan).replaceAll(/["']/gu, "");
}

function propertyKey(node: ts.Node, scan: Scan): string | null {
  return ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)
    ? keyName(node.name, scan)
    : null;
}

function stringKey(node: ts.Node): string | null {
  return ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)
    ? node.argumentExpression.text
    : null;
}

function textPiece(node: ts.Node): string | null {
  return ts.isStringLiteral(node) ||
    ts.isNoSubstitutionTemplateLiteral(node) ||
    ts.isTemplateHead(node) ||
    ts.isTemplateMiddle(node) ||
    ts.isTemplateTail(node)
    ? node.text
    : null;
}

function isAssertion(node: ts.Node): node is ts.AsExpression | ts.TypeAssertion {
  return ts.isAsExpression(node) || ts.isTypeAssertionExpression(node);
}

function containsAssertion(node: ts.Node): boolean {
  return isAssertion(node) || (ts.forEachChild(node, containsAssertion) ?? false);
}

function assertedType(node: ts.Node, scan: Scan): string | null {
  if (!isAssertion(node)) {
    return null;
  }
  const type = textOf(node.type, scan);
  return type === "const" ? null : type;
}

function isAssignment(node: ts.Node): node is ts.BinaryExpression {
  return (
    ts.isBinaryExpression(node) &&
    node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
    node.operatorToken.kind <= ts.SyntaxKind.LastAssignment
  );
}

function isObjectAssign(node: ts.Node, scan: Scan): node is ts.CallExpression {
  return ts.isCallExpression(node) && textOf(node.expression, scan) === "Object.assign";
}

function isProcessEnv(target: ts.Node | undefined, scan: Scan): boolean {
  return target !== undefined && /^process\.env\b/u.test(textOf(target, scan));
}

function isStep(node: ts.Node): node is ts.PrefixUnaryExpression | ts.PostfixUnaryExpression {
  return (
    (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
    (node.operator === ts.SyntaxKind.PlusPlusToken ||
      node.operator === ts.SyntaxKind.MinusMinusToken)
  );
}

function writtenTarget(node: ts.Node, scan: Scan): ts.Node | undefined {
  if (isAssignment(node)) {
    return node.left;
  }
  if (ts.isDeleteExpression(node)) {
    return node.expression;
  }
  if (isStep(node)) {
    return node.operand;
  }
  return isObjectAssign(node, scan) ? node.arguments[0] : undefined;
}

function sharedRoot(target: ts.Node, scan: Scan): boolean {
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
    (scan.importedNames.has(root.text) || GLOBAL_NAMES.has(root.text))
  );
}

function destructuredFrom(node: ts.BindingElement, scan: Scan): string {
  const name = textOf(node.propertyName ?? node.name, scan);
  const declaration = node.parent.parent;
  return ts.isVariableDeclaration(declaration) && declaration.initializer !== undefined
    ? `${textOf(declaration.initializer, scan)}.${name}`
    : name;
}

function bindingKey(node: ts.Node, scan: Scan): string | null {
  return ts.isBindingElement(node) ? keyName(node.propertyName ?? node.name, scan) : null;
}

const escapedAssertion: Rule = (node, scan) => {
  const type = assertedType(node, scan);
  return scan.inGitHubDir && type !== null && !scan.allowedEscapes.has(`as ${type}`);
};

const escapedPredicate: Rule = (node, scan) =>
  scan.inGitHubDir && ts.isTypePredicateNode(node) && !scan.allowedEscapes.has(textOf(node, scan));

const computedLoader: Rule = (node) =>
  ts.isCallExpression(node) && isLoaderCall(node) && literalOf(node.arguments[0]) === null;

const namedLoader: Rule = (node, scan) =>
  (ts.isIdentifier(node) && LOADER_NAMES.has(node.text)) ||
  (ts.isPropertyAccessExpression(node) && LOADER_PROPERTIES.has(node.name.text)) ||
  ((ts.isNewExpression(node) || ts.isCallExpression(node)) &&
    textOf(node.expression, scan) === "Function");

const constructorLoader: Rule = (node) =>
  (ts.isPropertyAccessExpression(node) && node.name.text === "constructor") ||
  stringKey(node) === "constructor";

const processEnvWrite: Rule = (node, scan) =>
  (isAssignment(node) && isProcessEnv(node.left, scan)) ||
  (ts.isDeleteExpression(node) && isProcessEnv(node.expression, scan)) ||
  (isObjectAssign(node, scan) && isProcessEnv(node.arguments[0], scan));

const gitRunsAProgram: Rule = (node, scan) => {
  const piece = textPiece(node);
  if (piece === null) {
    return ts.isIdentifier(node) && GIT_PROGRAM_TEXT.test(node.text);
  }
  const word = piece.trim();
  return (
    GIT_PROGRAM_TEXT.test(piece) ||
    word === "-u" ||
    (word === "-c" && !GIT_CONFIG_FILES.has(scan.file))
  );
};

const launderedGraphqlCall: Rule = (node) =>
  ts.isCallExpression(node) &&
  ts.isPropertyAccessExpression(node.expression) &&
  node.expression.name.text === "graphql" &&
  node.arguments.some(containsAssertion);

const bearerAccess: Rule = (node, scan) =>
  (ts.isPropertyAccessExpression(node) && node.name.text === "bearer") ||
  stringKey(node) === "bearer" ||
  bindingKey(node, scan) === "bearer";

const postMethod: Rule = (node) => /^post$/iu.test(literalOf(node)?.trim() ?? "");

const fetchCall: Rule = (node, scan) =>
  ts.isCallExpression(node) &&
  (textOf(node.expression, scan) === "fetch" ||
    (ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === "fetch" &&
      textOf(node.expression.expression, scan) !== "net"));

const networkGlobal: Rule = (node) =>
  (ts.isIdentifier(node) && NETWORK_GLOBALS.has(node.text)) ||
  NETWORK_GLOBALS.has(stringKey(node) ?? "");

const globalObject: Rule = (node, scan) =>
  ts.isIdentifier(node) &&
  !isPropertyName(node) &&
  !(ts.isModuleDeclaration(node.parent) && node.parent.name === node) &&
  (GLOBAL_OBJECTS.has(node.text) ||
    (BROWSER_GLOBAL_OBJECTS.has(node.text) && !scan.declaredNames.has(node.text)));

const intrinsicName: Rule = (node, scan) =>
  (ts.isIdentifier(node) && !isPropertyName(node) && INTRINSIC_NAMES.has(node.text)) ||
  (ts.isPropertyAccessExpression(node) && INTRINSIC_PROPERTIES.has(node.name.text)) ||
  INTRINSIC_PROPERTIES.has(stringKey(node) ?? "") ||
  propertyKey(node, scan) === "__proto__";

const computedGlobalMember: Rule = (node, scan) => {
  if (!ts.isElementAccessExpression(node)) {
    return false;
  }
  const target = unwrapped(node.expression);
  return (
    ts.isIdentifier(target) &&
    GLOBAL_NAMES.has(textOf(target, scan)) &&
    !ts.isStringLiteralLike(node.argumentExpression) &&
    !ts.isNumericLiteral(node.argumentExpression)
  );
};

const sharedWrite: Rule = (node, scan) => {
  const written = writtenTarget(node, scan);
  return (
    written !== undefined && sharedRoot(written, scan) && !SHARED_WRITES.has(textOf(written, scan))
  );
};

const sessionHook: Rule = (node, scan) =>
  (ts.isPropertyAccessExpression(node) &&
    SESSION_HOOKS.has(node.name.text) &&
    !SESSION_READS.has(textOf(node, scan))) ||
  (ts.isBindingElement(node) &&
    SESSION_HOOKS.has(bindingKey(node, scan) ?? "") &&
    !SESSION_READS.has(destructuredFrom(node, scan))) ||
  SESSION_HOOKS.has(stringKey(node) ?? "") ||
  (ts.isStringLiteralLike(node) && SESSION_EVENTS.has(node.text));

const RULES: readonly (readonly [string, Rule])[] = [
  ["launderedDocument", (node, scan) => LAUNDERING_TYPES.has(assertedType(node, scan) ?? "")],
  ["mintedCall", (node, scan) => assertedType(node, scan) === "GhCall"],
  ["typeEscape", escapedAssertion],
  ["typeEscape", escapedPredicate],
  ["computedLoader", computedLoader],
  ["loader", namedLoader],
  ["loader", constructorLoader],
  ["processEnvWrite", processEnvWrite],
  ["gitRunsAProgram", gitRunsAProgram],
  ["launderedDocument", launderedGraphqlCall],
  ["bearerAccess", bearerAccess],
  ["postMethod", postMethod],
  ["graphqlMutation", (node) => /\bmutation\b/iu.test(textPiece(node) ?? "")],
  ["eventInString", (node) => /\bevent\s*:/iu.test(textPiece(node) ?? "")],
  ["jsonBody", (node, scan) => propertyKey(node, scan) === "json"],
  ["eventKey", (node, scan) => propertyKey(node, scan)?.toLowerCase() === "event"],
  [
    "netRequest",
    (node, scan) =>
      ts.isPropertyAccessExpression(node) && /^net\.(?:request|fetch)$/u.test(textOf(node, scan)),
  ],
  ["fetchCall", fetchCall],
  ["networkGlobal", networkGlobal],
  ["globalObject", globalObject],
  ["intrinsicPatch", intrinsicName],
  ["intrinsicPatch", computedGlobalMember],
  ["intrinsicPatch", sharedWrite],
  ["sessionHook", sessionHook],
];

function isDeclaration(
  node: ts.Node,
): node is
  | ts.VariableDeclaration
  | ts.ParameterDeclaration
  | ts.BindingElement
  | ts.FunctionDeclaration
  | ts.ImportSpecifier
  | ts.ImportClause {
  return (
    ts.isVariableDeclaration(node) ||
    ts.isParameter(node) ||
    ts.isBindingElement(node) ||
    ts.isFunctionDeclaration(node) ||
    ts.isImportSpecifier(node) ||
    ts.isImportClause(node)
  );
}

function namesIn(source: ts.SourceFile): Pick<Scan, "importedNames" | "declaredNames"> {
  const importedNames = new Set<string>();
  const declaredNames = new Set<string>();
  const collect = (node: ts.Node): void => {
    const imported =
      ts.isImportSpecifier(node) || ts.isImportClause(node) || ts.isNamespaceImport(node);
    if (imported && node.name !== undefined) {
      importedNames.add(node.name.text);
    }
    if (isDeclaration(node) && node.name !== undefined && ts.isIdentifier(node.name)) {
      declaredNames.add(node.name.text);
    }
    ts.forEachChild(node, collect);
  };
  collect(source);
  return { importedNames, declaredNames };
}

export function requestShapesIn(text: string, file = "sample.ts"): string[] {
  const source = parsed(text, file);
  const scan: Scan = {
    source,
    file,
    inGitHubDir: file.startsWith(`${GITHUB_DIR}/`),
    allowedEscapes: ALLOWED_TYPE_ESCAPES.get(file) ?? new Set<string>(),
    ...namesIn(source),
  };
  const found = new Set<string>();
  const visit = (node: ts.Node): void => {
    for (const [shape, applies] of RULES) {
      if (applies(node, scan)) {
        found.add(shape);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  for (const shape of importShapesIn(text, file)) {
    if (IMPORT_SHAPES_IN_REQUESTS.has(shape)) {
      found.add(shape);
    }
  }
  return [...found].toSorted();
}

const ALLOWED_SHAPES: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  [CLIENT_FILE, new Set(["postMethod", "jsonBody"])],
  [GH_CALL_FILE, new Set(["postMethod", "mintedCall"])],
  [DOCUMENTS_FILE, new Set(["graphqlMutation"])],
  [NETWORK_GLOBALS_FILE, new Set(["globalObject", "intrinsicPatch"])],
]);

export function allowedShapes(path: string): ReadonlySet<string> {
  return ALLOWED_SHAPES.get(path) ?? new Set<string>();
}
