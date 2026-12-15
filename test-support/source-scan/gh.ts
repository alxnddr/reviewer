import { join } from "node:path";
import ts from "typescript";
import { importShapesIn } from "./imports";
import { literalOf, parsed } from "./modules";
import { GH_CALL_FILE, ROOT, SCANNED } from "./paths";
import { SPAWNING_FILES } from "./spawns";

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

export const GH_FORBIDDEN_FLAGS = new Set([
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

const GH_SHORT_FLAG = /^-[fFXpqt]/u;

const GH_SHORT_FLAG_FILES = new Set(
  ["src/main/cli-install.ts", "src/main/git/ops.ts"].map((path) => join(ROOT, path)),
);

export const GH_TOKEN_NAMES = new Set([
  "GH_TOKEN",
  "GITHUB_TOKEN",
  "GH_ENTERPRISE_TOKEN",
  "GITHUB_ENTERPRISE_TOKEN",
]);

export const GH_FORBIDDEN_TEXT = /hosts\.ya?ml|oauth_token|\bgh\s+auth\s+token\b/iu;

const CHILD_PROCESS = new Set(["child_process", "node:child_process"]);

function textPiece(node: ts.Node): string | null {
  return (
    literalOf(node) ??
    (ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)
      ? node.text
      : null)
  );
}

function namesForbiddenFlag(piece: string): boolean {
  const word = piece.trim();
  return (
    GH_FORBIDDEN_FLAGS.has(word) ||
    GH_TOKEN_NAMES.has(word) ||
    GH_FORBIDDEN_TEXT.test(piece) ||
    [...GH_FORBIDDEN_FLAGS].some((flag) =>
      new RegExp(`(?:^|\\s)${flag}(?:=|\\s|$)`, "u").test(piece),
    )
  );
}

function asksForToken(node: ts.Node): boolean {
  if (!ts.isArrayLiteralExpression(node)) {
    return false;
  }
  const words = node.elements.map((element) => literalOf(element));
  return words.some((word, index) => word === "auth" && words[index + 1] === "token");
}

const GH_RULES: readonly (readonly [string, (node: ts.Node) => boolean])[] = [
  [
    "childProcess",
    (node) =>
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === "getBuiltinModule" &&
      CHILD_PROCESS.has(literalOf(node.arguments[0]) ?? ""),
  ],
  ["ghWord", (node) => GH_WORDS.has(literalOf(node)?.trim() ?? "")],
  ["ghShortFlag", (node) => GH_SHORT_FLAG.test(textPiece(node)?.trim() ?? "")],
  [
    "ghForbidden",
    (node) => {
      const piece = textPiece(node);
      return piece !== null && namesForbiddenFlag(piece);
    },
  ],
  ["ghForbidden", (node) => ts.isIdentifier(node) && GH_TOKEN_NAMES.has(node.text)],
  ["ghForbidden", asksForToken],
];

export function ghShapesIn(text: string, file = "sample.ts"): string[] {
  const found = new Set<string>();
  const visit = (node: ts.Node): void => {
    for (const [shape, applies] of GH_RULES) {
      if (applies(node)) {
        found.add(shape);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(parsed(text, file));
  if (importShapesIn(text, file).includes("childProcess")) {
    found.add("childProcess");
  }
  return [...found].toSorted();
}

export function allowedGhShapes(path: string): ReadonlySet<string> {
  return new Set([
    ...(SPAWNING_FILES.has(path) ? ["childProcess"] : []),
    ...(path === GH_CALL_FILE ? ["ghWord"] : []),
    ...(GH_SHORT_FLAG_FILES.has(path) || !SCANNED.some((dir) => path.startsWith(`${dir}/`))
      ? ["ghShortFlag"]
      : []),
  ]);
}
