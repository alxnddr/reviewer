import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { ApiPath, ghArgv } from "./gh/call";
import { GRAPHQL } from "./graphql-documents";

// "Never submit" (`next-features.md`, C4), held against the source, because nothing else can hold
// it. A fine-grained token with Pull requests: Read and write can also submit, approve, request
// changes and publish single comments — no token can be narrowed below that — so the only thing
// standing between the reader's token and a review or comment they did not publish is that this
// app has no code that asks for one. A GraphQL document is a string and a request body is data:
// the types see neither, lint sees neither, and a runtime test covers only the paths it drives.
// So this test reads the files, in the form of `dom-ids.test.ts`, in five layers:
//
//   1. **The words.** No non-test file under `src/main/`, `src/preload/` or `src/shared/` names a
//      way to submit: the `submitPullRequestReview` mutation, a review's `event` key, the event
//      values `APPROVE` / `REQUEST_CHANGES` / `COMMENT`, or the REST `/reviews/{id}/events` path.
//      `COMMENT` is matched in uppercase as a whole word: that is how the event value is spelled
//      and nothing else in product code spells it so (`fingerprint.test.ts`'s `const COMMENT` is
//      a test, and tests ship nowhere — this one has to spell what it forbids).
//   2. **The one way to write.** `client.ts` can POST exactly one thing: a `GraphqlDocument` — the
//      constants in `graphql-documents.ts`, a literal union no other string satisfies — to a
//      hard-coded `/graphql`. A `GitHubCall` has no body. So outside `client.ts`, no file may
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
//   4. **Proof each rule bites**, on planted samples below — including the five a review planted in
//      a scratch copy and an earlier version of this test let through (A–E), and the seven ways
//      round the second version a later review found (F–L): a concatenated or templated document
//      cast to the document type, `globalThis.fetch` signed with the token, an aliased `net` or
//      `https`, a document in a `.json` or `.mjs` file, and a bracket in a string hiding an input
//      key — and (M), the activity read turned into a mutation or asking past `repository`. Two
//      rules close most of them at once: nothing outside `client.ts` and
//      `credentials.ts` reads a token's `bearer` — every write needs it — and nothing under
//      `src/main/github/` asserts a value to `GraphqlDocument`, `never` or `any`.
//   5. **The reader's `gh`.** A `gh` signed in with `repo` scope can do anything the reader can,
//      and it signs whatever it is asked to send, so the claim on that path is about command
//      lines: the app can hand gh the four argv shapes `gh/call.ts`'s `ghArgv` writes —
//      `--version`, one `auth status --json hosts`, a `GET` of an API path after `--`, and one
//      `POST` to `graphql` whose body comes in on stdin — and no others. `ghArgv` is compared to
//      a literal per call kind below; the GET path is an `ApiPath` (no `:`, `{`, `#`, `//`) and
//      the POST body must be one of the documents of layer 3 (`ghCallFor`, tested in
//      `gh/call.test.ts`). What holds the "no others" against the source: `child_process` is
//      imported (for more than its types) only by the files that spawn a fixed binary — git's
//      runner, the CLI installer, ssh's resolver, and gh's two (`gh/gh.ts` runs gh,
//      `gh/shell-env.ts` the reader's login shell with a constant script) — and gh's own flags
//      appear as string literals only in `gh/call.ts`. And anywhere under `src/`, nothing names
//      what would read or hand over gh's token: no `gh auth token` (`"auth", "token"`), no
//      `--show-token` or `--with-token`, no `hosts.yml` or `oauth_token`, no token variable
//      (`GH_TOKEN`, `GITHUB_TOKEN`, the Enterprise two) as a string or a name, and none of the
//      `gh api` flags that build a body or a request of gh's own (`--field`, `--raw-field`,
//      `--paginate`, `--jq`, `--template`, `--cache`, `--preview`). This holds what the app's
//      source can ask; it says nothing of what gh itself does with a request, and a new argv
//      built inside `gh/gh.ts` from words that are not gh's flags would pass it — `gh.ts` spawns
//      only `ghArgv(call)`, and that file is short enough to read.

const ROOT = join(__dirname, "..", "..", "..");
const SCANNED = ["src/main", "src/preload", "src/shared"].map((dir) => join(ROOT, dir));
const DOCUMENTS_FILE = join(__dirname, "graphql-documents.ts");
const CLIENT_FILE = join(__dirname, "client.ts");
const INDEX_FILE = join(ROOT, "src", "main", "index.ts");
const CREDENTIALS_FILE = join(__dirname, "credentials.ts");
const GH_CALL_FILE = join(__dirname, "gh", "call.ts");
const SRC = join(ROOT, "src");
const GITHUB_DIR = __dirname;

/** Node's and Electron's ways onto the network other than the client's transport. */
const NETWORK_MODULES = new Set(
  ["http", "https", "http2", "net", "tls", "dgram", "undici"].flatMap((name) => [
    name,
    `node:${name}`,
  ]),
);

/** Type assertions that would let any string pass as a `GraphqlDocument`. */
const LAUNDERING_TYPES = new Set(["GraphqlDocument", "never", "any"]);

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
  const visit = (node: ts.Node): void => {
    if (isAssertion(node) && inGitHubDir && LAUNDERING_TYPES.has(node.type.getText(source))) {
      found.add("launderedDocument");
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
    // `gh api --method POST`, the one POST through gh, of a body `client.ts` built.
    return new Set(["postMethod"]);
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
 * binary (git, the installer's `/bin/ln`-and-friends, `/usr/bin/ssh`, gh, the login shell). */
const SPAWNING_FILES = new Set(
  [
    "src/main/git/runner.ts",
    "src/main/cli-install.ts",
    "src/main/github/gh/gh.ts",
    "src/main/github/gh/shell-env.ts",
    "src/shared/node/ssh-host.ts",
  ].map((path) => join(ROOT, path)),
);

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
        node.expression.kind === ts.SyntaxKind.ImportKeyword) &&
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
    expect(requestShapesIn("const x = y as string;", IN_GITHUB)).toEqual([]);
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
    expect(ghArgv({ kind: "version" })).toEqual(["--version"]);
    expect(ghArgv({ kind: "authStatus" })).toEqual([
      "auth",
      "status",
      "--json",
      "hosts",
      "--hostname",
      "github.com",
      "--active",
    ]);
    expect(
      ghArgv({
        kind: "get",
        path: ApiPath.parse("/repos/o/r/pulls/1"),
        accept: "json",
        etag: null,
        allowEscapes: false,
      }),
    ).toEqual([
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
      ghArgv({
        kind: "get",
        path: ApiPath.parse("/repos/o/r/compare/a...b"),
        accept: "diff",
        etag: 'W/"abc"',
        allowEscapes: true,
      }),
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
    // The body is not on the command line at all: stdin, and one of the documents (`ghCallFor`).
    expect(ghArgv({ kind: "graphql", body: '{"query":"x"}' })).toEqual([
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
