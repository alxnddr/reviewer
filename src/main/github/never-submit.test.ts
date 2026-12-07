import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import {
  GH_AUTH_STATUS,
  GH_VERSION,
  ghArgv,
  ghCallFor,
  ghStdin,
  type GhCall,
  type GhVersion,
} from "./gh/call";
import { ANONYMOUS, createGitHubClient } from "./client";
import { GRAPHQL, type GraphqlDocument } from "./graphql-documents";

// "Never submit", held against the source, because nothing else can hold it. A fine-grained token
// with Pull requests: Read and write can also submit, approve, request changes and publish single
// comments — no token can be narrowed below that — and the reader's `gh` signs whatever it is
// asked to send with a token that can do anything the reader can. So the only thing standing
// between either credential and a review or comment the reader did not publish is that this app
// has no code that asks for one. A GraphQL document is a string and a request body is data: the
// types see neither, lint sees neither, and a runtime test covers only the paths it drives. So
// this test reads the files, in the form of `dom-ids.test.ts`, in six layers — and where the
// compiler can hold a rule instead, it does, and the test proves the compiler refuses the plant:
//
//   1. **The words.** No non-test file under `src/main/`, `src/preload/` or `src/shared/` names a
//      way to submit: the `submitPullRequestReview` mutation, a review's `event` key, the event
//      values `APPROVE` / `REQUEST_CHANGES` / `COMMENT`, or the REST `/reviews/{id}/events` path.
//      `COMMENT` is matched in uppercase as a whole word: that is how the event value is spelled
//      and nothing else in product code spells it so (`fingerprint.test.ts`'s `const COMMENT` is
//      a test, and tests ship nowhere — this one has to spell what it forbids).
//   2. **The one way to write.** `client.ts` can POST exactly one thing: a `GraphqlDocument` — the
//      constants in `graphql-documents.ts`, a literal union no other string satisfies, and checked
//      again at runtime (`isGraphqlDocument`), because a value typed `any` satisfies any type — to
//      a hard-coded `/graphql`. A `GitHubCall` has no body. So outside `client.ts`, no file may
//      build a request shape (`method: "POST"`, a `"POST"` string, a `json:` property), reach the
//      network another way (`fetch(…)`, `net.request` / `net.fetch` — `index.ts` may hand
//      `net.request` to the transport, nothing else may), or hold a GraphQL operation: no string
//      literal outside `graphql-documents.ts` contains the word `mutation` at all, which catches
//      the anonymous (`mutation($id: ID!) {…}`, `mutation {…}`) forms a named-operation pattern
//      misses. String literals are read off the TypeScript AST, so comments may say "mutation".
//   3. **The three mutations, and exactly their inputs.** The documents hold three mutations, one
//      field each — start a pending review, add a thread to it, delete a pending comment — and
//      each one's `input: {…}` keys are whitelisted exactly. Starting the review names the pull
//      request and the commit and nothing else (no `event`, `body`, `threads`, `comments`: a body
//      or threads would ride on a review that could be submitted with them, an event submits it).
//      The thread names `pullRequestReviewId` — the pending review — and never `pullRequestId`,
//      which GitHub takes as "comment on the pull request now" and can publish the comment alone.
//      Queries read `repository`, `node` and `nodes` only, and every document that is not one of
//      the three mutations is a query named in `READ_ONLY_DOCUMENTS` — the activity read
//      (`activity.ts`) among them — none of which holds the word `mutation`.
//   4. **Nothing that would get around the types or the scan.** Under `src/main/github/` no file
//      asserts a type (`as T`, `<T>x`; `as const` aside) or declares a type predicate, except the
//      three named in `ALLOWED_TYPE_ESCAPES` — so neither a document nor a gh call can be cast
//      into being there, through `unknown`, `typeof`, `Parameters<…>` or anything else — and
//      nowhere scanned is a value asserted to `GraphqlDocument`, `GhCall`, `never` or `any`.
//      Nowhere scanned loads code it does not name: every `import()` and `require()` takes a
//      string literal (else `child_process`, `https` or `net` could be reached by a computed
//      name no rule reads), and `createRequire`, `process.binding`, `process.getBuiltinModule`,
//      `process.dlopen`, `eval`, `new Function`, and the `module`, `vm`, `worker_threads` and
//      `cluster` modules and Electron's `utilityProcess` are not used at all. No file writes to
//      `process.env`, which every git and ssh main spawns inherits.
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
//      files named in `RESTRICTED_MODULES`, so no other file can make a gh of its own choosing;
//      `child_process` is imported (for more than its types, however it is reached) only by the
//      files that spawn a fixed binary — git's engine (`git/process-runner.ts`, which only
//      `git/runner.ts` may import, and which runs `git`), the CLI installer, ssh's two runners
//      (`/usr/bin/ssh -G -- <host>`, a host and no argv taken), and gh's two (`gh/gh.ts` runs gh,
//      `gh/shell-env.ts` the reader's login shell with a constant script); and gh's own flags
//      appear as string literals only in `gh/call.ts`. And anywhere under `src/`, nothing names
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
//      word rule knew, and `child_process` loaded by a computed name. N and O are refused by the
//      compiler, so their samples are type-checked here and must fail to compile.
//
// **What this does not hold.** It holds what the app's source names, not what a program the app
// runs does: a source that writes a script or a git configuration to disk and then has git run
// it (an alias, a hook, `core.sshCommand`) is outside a scan of string literals, and so is gh
// itself, which signs whatever it is asked. Layer 4's `gitRunsAProgram` names the git spellings
// of "run this program" so the plain ones fail, and layer 5's argv claim covers gh — but a
// determined author can still build a string these rules do not read, and the defence there is
// that every such file sits beside this test in review.

const ROOT = join(__dirname, "..", "..", "..");
const SCANNED = ["src/main", "src/preload", "src/shared"].map((dir) => join(ROOT, dir));
const DOCUMENTS_FILE = join(__dirname, "graphql-documents.ts");
const CLIENT_FILE = join(__dirname, "client.ts");
const INDEX_FILE = join(ROOT, "src", "main", "index.ts");
const CREDENTIALS_FILE = join(__dirname, "credentials.ts");
const GH_CALL_FILE = join(__dirname, "gh", "call.ts");
const GH_FILE = join(__dirname, "gh", "gh.ts");
const SRC = join(ROOT, "src");
const GITHUB_DIR = __dirname;
const V2_106: GhVersion = { major: 2, minor: 106, patch: 1 };

/** Node's and Electron's ways onto the network other than the client's transport. */
const NETWORK_MODULES = new Set(
  ["http", "https", "http2", "net", "tls", "dgram", "undici"].flatMap((name) => [
    name,
    `node:${name}`,
  ]),
);

/** Type assertions that would let any string pass as a `GraphqlDocument`, anywhere scanned. */
const LAUNDERING_TYPES = new Set(["GraphqlDocument", "never", "any"]);

/** The type assertions and predicates allowed under `src/main/github/`, by file, as written:
 * `call.ts`'s one mint of a gh call, `graphql-documents.ts`'s runtime check, and the
 * transport's pausable response stream. Anything else there is `typeEscape`. */
const ALLOWED_TYPE_ESCAPES: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  [GH_CALL_FILE, new Set(["as GhCall"])],
  [DOCUMENTS_FILE, new Set(["text is GraphqlDocument"])],
  [join(__dirname, "net-transport.ts"), new Set(["as IncomingMessage & Pausable"])],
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
  /alias\.|sshcommand|GIT_SSH|GIT_CONFIG_PARAMETERS|GIT_CONFIG_COUNT|GIT_CONFIG_KEY|--upload-pack|--receive-pack|--config-env|ext::|credential\.helper|diff\.external|GIT_EXTERNAL_DIFF|core\.pager|GIT_PAGER|core\.editor|GIT_EDITOR|gpg\.program|uploadpack\.|core\.askpass|GIT_ASKPASS/iu;
/** The files that may hand git a `-c` at all: the diff's fixed configuration and the untrusted
 * tree's. */
const GIT_CONFIG_FILES = new Set(
  ["src/shared/node/git-diff.ts", "src/main/git/ops.ts"].map((path) => join(ROOT, path)),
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

// --- 2. the one way to write --------------------------------------------------------------

/** What a source text does that only `client.ts` (and, for `net.request`, `index.ts`) may: build
 * a request with a body, reach the network another way, or carry a GraphQL operation — and the
 * evasions of those rules a review found:
 *
 *   - `bearerAccess`: reading a token's `bearer` anywhere but `client.ts` (which sends it) and
 *     `credentials.ts` (which makes it). Every write to GitHub needs the token, so this one rule
 *     closes every other network primitive — `globalThis.fetch`, an aliased `net`, `https`.
 *   - `launderedDocument`: a type assertion to `GraphqlDocument`, `never` or `any` anywhere under
 *     `src/main/github/` — how a concatenated or templated string, which no literal rule can read,
 *     would get past the document type — and any assertion at all inside a `.graphql(` call.
 *   - `networkModule` / `electronNet`: importing `http`, `https`, `net`, `tls`… anywhere, or
 *     Electron's `net` anywhere but `index.ts`.
 *   - `fetchCall`: `fetch(…)`, or `x.fetch(…)` on any object. */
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
        (GIT_PROGRAM_TEXT.test(piece) || (piece.trim() === "-c" && !GIT_CONFIG_FILES.has(file)))) ||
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
    ts.forEachChild(node, visit);
  };
  visit(source);
  return [...found].toSorted();
}

/** The request-shape findings a file is allowed. */
function allowedShapes(path: string): ReadonlySet<string> {
  if (path === CLIENT_FILE) {
    // The one POST (`"POST"`), `GITHUB_ACCEPT.json` (the media table's key), and the one place the
    // token is read into a header.
    return new Set(["postMethod", "jsonBody", "bearerAccess"]);
  }
  if (path === CREDENTIALS_FILE) {
    return new Set(["bearerAccess"]);
  }
  if (path === GH_CALL_FILE) {
    // `gh api --method POST`, the one POST through gh, of a body `client.ts` built; and the one
    // place a gh call is minted.
    return new Set(["postMethod", "mintedCall"]);
  }
  if (path === DOCUMENTS_FILE) {
    return new Set(["graphqlMutation"]);
  }
  if (path === INDEX_FILE) {
    return new Set(["netRequest", "electronNet"]);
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

// --- 3. the three mutations, and exactly their inputs -------------------------------------

/** The top-level fields an operation asks for, aliases resolved — read by depth, so a second
 * field after the first cannot hide. */
function topLevelFields(document: string): { operation: string; fields: string[] } {
  const operation = /^\s*(\w+)/u.exec(document)?.[1] ?? "";
  const fields: string[] = [];
  let braces = 0;
  let parens = 0;
  for (let index = 0; index < document.length; index += 1) {
    const char = document[index] ?? "";
    if (char === "{") {
      braces += 1;
    } else if (char === "}") {
      braces -= 1;
    } else if (char === "(") {
      parens += 1;
    } else if (char === ")") {
      parens -= 1;
    } else if (braces === 1 && parens === 0 && /[A-Za-z_]/u.test(char)) {
      const word = /^[A-Za-z_]\w*/u.exec(document.slice(index))?.[0] ?? "";
      const after = document.slice(index + word.length).trimStart();
      if (!after.startsWith(":")) {
        fields.push(word);
      }
      index += word.length - 1;
    }
  }
  return { operation, fields };
}

/** The keys of a mutation's `input: { … }` object, top level only, or null with no input. */
function inputKeys(document: string): string[] | null {
  const start = /\binput\s*:\s*\{/u.exec(document);
  if (start === null) {
    return null;
  }
  let depth = 0;
  let key = "";
  const keys: string[] = [];
  let expectKey = true;
  for (let index = start.index + start[0].length - 1; index < document.length; index += 1) {
    const char = document[index] ?? "";
    if (char === '"') {
      // A string value — `path: "("` — is skipped whole, escapes included, so a bracket inside
      // it cannot shift the depth and hide the keys after it.
      for (index += 1; index < document.length && document[index] !== '"'; index += 1) {
        if (document[index] === "\\") {
          index += 1;
        }
      }
      continue;
    }
    if (char === "{" || char === "[" || char === "(") {
      depth += 1;
      continue;
    }
    if (char === "}" || char === "]" || char === ")") {
      depth -= 1;
      if (depth === 0) {
        break;
      }
      continue;
    }
    if (depth !== 1) {
      continue;
    }
    if (char === ",") {
      expectKey = true;
      key = "";
    } else if (char === ":" && expectKey) {
      keys.push(key.trim());
      expectKey = false;
    } else if (expectKey) {
      key += char;
    }
  }
  return keys;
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
};
const ALLOWED_QUERY_FIELDS = new Set(["repository", "node", "nodes"]);

/** The documents that only read, by name: each a query of `repository`, `node` or `nodes`, and
 * none of them holding the word `mutation`. A new document is one of these or one of the three
 * mutations, and "holds every other document to a query" makes it say which. */
const READ_ONLY_DOCUMENTS: readonly (keyof typeof GRAPHQL)[] = [
  "PENDING_REVIEW",
  "COMMENT_STATE",
  "POSTED_REVIEWS",
  "PULL_REQUEST_ACTIVITY",
];

/** Why a document is not one of the allowed shapes, or nothing. */
function documentViolations(document: string): string[] {
  const { operation, fields } = topLevelFields(document);
  if (operation === "query") {
    return fields.filter((field) => !ALLOWED_QUERY_FIELDS.has(field)).map((f) => `query:${f}`);
  }
  if (operation !== "mutation") {
    return [`operation:${operation}`];
  }
  const [field, ...more] = fields;
  if (field === undefined || more.length > 0) {
    return [`fields:${fields.join(",")}`];
  }
  const allowed = ALLOWED_INPUTS[field];
  if (allowed === undefined) {
    return [`mutation:${field}`];
  }
  const keys = inputKeys(document) ?? [];
  const problems = keys.filter((key) => !allowed.includes(key)).map((key) => `input:${key}`);
  if (field === "addPullRequestReviewThread" && !keys.includes("pullRequestReviewId")) {
    problems.push("input:missing pullRequestReviewId");
  }
  if (field === "addPullRequestReview" && keys.toSorted().join() !== "commitOID,pullRequestId") {
    problems.push(`input:${keys.join(",")}`);
  }
  return [...new Set(problems)];
}

// --- 5. the reader's gh -------------------------------------------------------------------

const CHILD_PROCESS = new Set(["child_process", "node:child_process"]);

/** The files that may import `child_process` for more than its types: each spawns one fixed
 * binary (git, the installer's `/bin/ln`-and-friends, `/usr/bin/ssh` twice — the app's and the
 * CLI's — gh, the login shell). */
const SPAWNING_FILES = new Set(
  [
    "src/main/git/process-runner.ts",
    "src/main/cli-install.ts",
    "src/main/github/gh/gh.ts",
    "src/main/github/gh/shell-env.ts",
    "src/main/pull-request/ssh.ts",
    "src/shared/node/ssh-host.ts",
  ].map((path) => join(ROOT, path)),
);

/** Modules whose runtime exports could run another program, and the only non-test files that may
 * import them for more than their types — with the names each may take (`*` for any). The git
 * engine takes its binary as an argument (its tests drive it with `/bin/sh`), and `runner.ts`
 * passes `git`; `createGh` takes the gh to run and where, and `index.ts` may only take
 * `createReaderGh`, which finds the reader's; `resolveShellEnv` takes the shell and its home. The
 * fixture, which can make a gh of any file, is for tests alone. */
const RESTRICTED_MODULES: ReadonlyMap<string, ReadonlyMap<string, ReadonlySet<string>>> = new Map(
  [
    ["src/main/git/process-runner.ts", [["src/main/git/runner.ts", ["*"]]]],
    [
      "src/main/github/gh/gh.ts",
      [
        ["src/main/index.ts", ["createReaderGh"]],
        ["src/main/github/gh-fixture.ts", ["*"]],
      ],
    ],
    ["src/main/github/gh/shell-env.ts", [["src/main/github/gh/gh.ts", ["*"]]]],
    ["src/main/github/gh-fixture.ts", []],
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

/** Each module `file` takes runtime values from, with the names it takes (`*` for a namespace,
 * a re-export of everything, or a dynamic import) — relative specifiers resolved, `.ts` added. */
function runtimeImportsOf(text: string, file: string): Map<string, Set<string>> {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const found = new Map<string, Set<string>>();
  const take = (specifier: string, names: readonly string[]): void => {
    if (!specifier.startsWith(".")) {
      return;
    }
    const resolved = join(dirname(file), specifier).replace(/(?:\.ts)?$/u, ".ts");
    const into = found.get(resolved) ?? new Set<string>();
    for (const name of names) {
      into.add(name);
    }
    found.set(resolved, into);
  };
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const clause = node.importClause;
      if (clause !== undefined && !clause.isTypeOnly) {
        const names: string[] = [];
        if (clause.name !== undefined) {
          names.push("default");
        }
        const bindings = clause.namedBindings;
        if (bindings !== undefined && ts.isNamespaceImport(bindings)) {
          names.push("*");
        } else if (bindings !== undefined) {
          names.push(
            ...bindings.elements
              .filter((element) => !element.isTypeOnly)
              .map((element) => (element.propertyName ?? element.name).text),
          );
        }
        if (names.length > 0) {
          take(node.moduleSpecifier.text, names);
        }
      } else if (clause === undefined) {
        // `import "./x"` runs the module, and takes nothing.
        take(node.moduleSpecifier.text, []);
      }
    }
    if (
      ts.isExportDeclaration(node) &&
      !node.isTypeOnly &&
      node.moduleSpecifier !== undefined &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      const clause = node.exportClause;
      take(
        node.moduleSpecifier.text,
        clause !== undefined && ts.isNamedExports(clause)
          ? clause.elements
              .filter((element) => !element.isTypeOnly)
              .map((element) => (element.propertyName ?? element.name).text)
          : ["*"],
      );
    }
    if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        node.expression.getText(source) === "require") &&
      node.arguments[0] !== undefined &&
      ts.isStringLiteral(node.arguments[0])
    ) {
      take(node.arguments[0].text, ["*"]);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

/** The restricted modules `file` imports more of than `RESTRICTED_MODULES` gives it. */
function restrictedImportsIn(text: string, file: string): string[] {
  return [...runtimeImportsOf(text, file)].flatMap(([module, names]) => {
    const importers = RESTRICTED_MODULES.get(module);
    if (importers === undefined) {
      return [];
    }
    const allowed = importers.get(file) ?? new Set<string>();
    const over = [...names].filter((name) => !allowed.has("*") && !allowed.has(name));
    return over.length === 0 ? [] : [`${relative(ROOT, module)}: ${over.join(", ")}`];
  });
}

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
  return [...found].toSorted();
}

/** The gh findings a file is allowed. */
function allowedGhShapes(path: string): ReadonlySet<string> {
  return new Set([
    ...(SPAWNING_FILES.has(path) ? ["childProcess"] : []),
    ...(path === GH_CALL_FILE ? ["ghWord"] : []),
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
    expect(requestShapesIn("await net.fetch(url)")).toEqual(["netRequest"]);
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
    expect(requestShapesIn("await fetch('https://api.github.com/x')")).toEqual(["fetchCall"]);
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
const PLANT_N_CALL = `import { ANONYMOUS, createGitHubClient } from "./client";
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
    expect(await client.graphql(ANONYMOUS, forged, {})).toEqual({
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

describe("never submit: the source", () => {
  const files = SCANNED.flatMap((dir) => sourceFiles(dir));

  it("names no way to submit anywhere under src/main, src/preload or src/shared", () => {
    expect(files.length).toBeGreaterThan(50);
    const offenders = files.flatMap((path) => {
      const rules = forbiddenIn(readFileSync(path, "utf8"));
      return rules.length === 0 ? [] : [`${relative(ROOT, path)}: ${rules.join(", ")}`];
    });
    expect(offenders).toEqual([]);
  });

  it("builds a request, reaches the network or holds a mutation only where allowed", () => {
    const offenders = files.flatMap((path) => {
      const allowed = allowedShapes(path);
      const shapes = requestShapesIn(readFileSync(path, "utf8"), path).filter(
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

  it("keeps GraphQL and events out of every .js, .mjs, .cjs and .json under src/main and src/shared", () => {
    const offenders = ["src/main", "src/shared"]
      .flatMap((dir) => dataFiles(join(ROOT, dir)))
      .flatMap((path) => {
        const rules = dataViolations(readFileSync(path, "utf8"));
        return rules.length === 0 ? [] : [`${relative(ROOT, path)}: ${rules.join(", ")}`];
      });
    expect(offenders).toEqual([]);
  });

  it("holds the three harmless mutations, each with exactly its inputs", () => {
    const documents = Object.values(GRAPHQL);
    const mutations = documents
      .filter((document) => topLevelFields(document).operation === "mutation")
      .flatMap((document) => topLevelFields(document).fields);
    expect(new Set(mutations)).toEqual(new Set(Object.keys(ALLOWED_INPUTS)));
    for (const document of documents) {
      expect(documentViolations(document), document.slice(0, 40)).toEqual([]);
    }
    // The file says "event" nowhere at all — not even the enum's name.
    expect(readFileSync(DOCUMENTS_FILE, "utf8")).not.toMatch(/event/iu);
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
});
