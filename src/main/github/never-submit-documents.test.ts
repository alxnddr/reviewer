import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";
import type { GhVersion } from "../../shared/github-posting";
import {
  ALLOWED_INPUTS,
  dataViolations,
  documentViolations,
  forbiddenIn,
  mutationFieldsOf,
  pinViolations,
  plainViolations,
  READ_ONLY_DOCUMENTS,
  SUBMIT_AS_TEXT,
  withoutSubmit,
} from "../../../test-support/source-scan/documents";
import { topLevelFields } from "../../../test-support/source-scan/graphql-reader";
import { dataFiles } from "../../../test-support/source-scan/modules";
import { DOCUMENTS_FILE, GITHUB_DIR, ROOT } from "../../../test-support/source-scan/paths";
import { requestShapesIn } from "../../../test-support/source-scan/requests";
import { createGitHubClient, type GitHubAuth } from "./client";
import { ghCallFor } from "./gh/call";
import * as documentsModule from "./graphql-documents";
import { GRAPHQL, isGraphqlDocument, type GraphqlDocument } from "./graphql-documents";

vi.setConfig({ testTimeout: 60_000 });

const V2_106: GhVersion = { major: 2, minor: 106, patch: 1 };

const DOCUMENTS_FILE_TAIL = new Set([
  "export type GraphqlDocument = (typeof GRAPHQL)[keyof typeof GRAPHQL];",
  SUBMIT_AS_TEXT,
  "const DOCUMENTS: ReadonlySet<string> = new Set(Object.values(GRAPHQL));",
  "export function isGraphqlDocument(text: string): text is GraphqlDocument {\n  return DOCUMENTS.has(text);\n}",
]);

function documentConstantViolations(
  declaration: ts.VariableDeclaration,
  source: ts.SourceFile,
): string[] {
  const name = declaration.name.getText(source);
  const value = declaration.initializer;
  if (
    value === undefined ||
    declaration.type !== undefined ||
    !(ts.isStringLiteral(value) || ts.isNoSubstitutionTemplateLiteral(value))
  ) {
    return [`document:${name} is not one literal`];
  }
  return value.getText(source).slice(1, -1) === value.text
    ? []
    : [`document:${name} has an escape`];
}

function documentsFileViolations(text: string): string[] {
  const source = ts.createSourceFile(DOCUMENTS_FILE, text, ts.ScriptTarget.Latest, true);
  const problems: string[] = [];
  const documents: string[] = [];
  let collected: string[] | null = null;
  for (const statement of source.statements) {
    const statementText = statement.getText(source);
    if (DOCUMENTS_FILE_TAIL.has(statementText)) {
      continue;
    }
    if (!ts.isVariableStatement(statement)) {
      problems.push(`statement:${statementText.slice(0, 60)}`);
      continue;
    }
    const [declaration, ...others] = statement.declarationList.declarations;
    const isConst = (statement.declarationList.flags & ts.NodeFlags.Const) !== 0;
    if (declaration === undefined || others.length > 0 || !isConst) {
      problems.push(`statement:${statementText.slice(0, 60)}`);
    } else if (declaration.name.getText(source) === "GRAPHQL") {
      collected = graphqlObjectNames(statement, declaration, source);
      if (collected === null) {
        problems.push(`statement:${statementText.slice(0, 60)}`);
      }
    } else if (statement.modifiers === undefined) {
      documents.push(declaration.name.getText(source));
      problems.push(...documentConstantViolations(declaration, source));
    } else {
      problems.push(`document:${declaration.name.getText(source)} is exported`);
    }
  }
  if (collected === null) {
    problems.push("GRAPHQL: missing");
  } else {
    const listed = new Set(collected);
    problems.push(
      ...documents
        .filter((name) => !listed.has(name))
        .map((name) => `GRAPHQL: ${name} is not in it`),
      ...collected
        .filter((name) => !documents.includes(name))
        .map((name) => `GRAPHQL: ${name} is not a document`),
    );
  }
  const tail = [...DOCUMENTS_FILE_TAIL].filter((expected) => !text.includes(expected));
  return [...problems, ...tail.map((expected) => `missing:${expected.slice(0, 60)}`)];
}

function graphqlObjectNames(
  statement: ts.VariableStatement,
  declaration: ts.VariableDeclaration,
  source: ts.SourceFile,
): string[] | null {
  const value = declaration.initializer;
  if (
    statement.modifiers?.map((modifier) => modifier.getText(source)).join() !== "export" ||
    declaration.type !== undefined ||
    value === undefined ||
    !ts.isAsExpression(value) ||
    value.type.getText(source) !== "const" ||
    !ts.isObjectLiteralExpression(value.expression)
  ) {
    return null;
  }
  const names: string[] = [];
  for (const property of value.expression.properties) {
    if (!ts.isShorthandPropertyAssignment(property)) {
      return null;
    }
    names.push(property.name.text);
  }
  return names;
}

const PLANT_A = GRAPHQL.ADD_PENDING_THREAD.replace("pullRequestReviewId:", "pullRequestId:");
const PLANT_B = GRAPHQL.START_PENDING_REVIEW.replace(
  "commitOID: $commitOID",
  'commitOID: $commitOID, body: "LGTM"',
);
const PLANT_J = JSON.stringify({
  query: "mutation($id: ID!) { addComment(input: { subjectId: $id }) { x } }",
});
const PLANT_K = `export const q = "mut" + "ation { addComment(input: {}) { x } }"; // mutation via .mjs
export const body = { event: "APPROVE" };`;
const PLANT_L = GRAPHQL.ADD_PENDING_THREAD.replace(
  "path: $path,",
  'path: "(", pullRequestId: $reviewId,',
);

const DOCUMENTS_TEXT = readFileSync(DOCUMENTS_FILE, "utf8");
function plantedDocumentsFile(constant: string, name: string): string {
  return DOCUMENTS_TEXT.replace(
    "export const GRAPHQL = {",
    () => `${constant}\n\nexport const GRAPHQL = {`,
  ).replace("\n} as const;", () => `\n  ${name},\n} as const;`);
}
const SUBMIT_FIELD =
  "submitPullRequestReview(input: { pullRequestReviewId: $id, event: APPROVE }) { clientMutationId }";
const DELETE_FIELD = "deletePullRequestReviewComment(input: { id: $id }) { clientMutationId }";
const BOTH_FIELDS = "fields:deletePullRequestReviewComment,submitPullRequestReview";
const PLANT_T_SOURCE = `const PLANT_T = [
  "mutation S($id: ID!) {\\n  deletePullRequestReviewComment(input: { id: $id }) { clientMutationId } # {\\n  ",
  ["sub", "mitPullRequestReview"].join(""),
  "(input: { pullRequestReviewId: $id, ",
  ["ev", "ent"].join(""),
  ": ",
  ["APP", "ROVE"].join(""),
  " }) { clientMutationId }\\n}",
].join("");`;
const PLANT_T = `mutation S($id: ID!) {\n  ${DELETE_FIELD} # {\n  ${SUBMIT_FIELD}\n}`;
const PLANT_U = GRAPHQL.DELETE_PENDING_COMMENT.replace(/\}$/u, `  # {\n  ${SUBMIT_FIELD}\n}`);
const PLANT_V = `mutation V($id: ID!) {\n  ${DELETE_FIELD}\n  ${SUBMIT_FIELD}\n}`;
const PLANT_W = `mutation W($id: ID!) {\n  deletePullRequestReviewComment(input: { id: $id, body: """ { """ }) { clientMutationId }\n  ${SUBMIT_FIELD}\n}`;

describe("never submit: each mutation in one document, with exactly its inputs", () => {
  it("a bracket in a string that would hide the keys after it", () => {
    expect(documentViolations(PLANT_L)).toContain("input:pullRequestId");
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

  it("refuses a thread on the pull request instead of the pending review", () => {
    expect(documentViolations(PLANT_A)).toEqual(
      expect.arrayContaining(["input:pullRequestId", "input:missing pullRequestReviewId"]),
    );
  });

  it("refuses a body — or threads, comments, an event — on the review", () => {
    expect(documentViolations(PLANT_B)).toContain("input:body");
    for (const extra of ["threads: $t", "comments: $c", "event: $e"]) {
      const planted = GRAPHQL.START_PENDING_REVIEW.replace(
        "commitOID: $commitOID",
        `commitOID: $commitOID, ${extra}`,
      );
      expect(documentViolations(planted).length, extra).toBeGreaterThan(0);
    }
  });

  it("refuses an input handed in whole as a variable, or a key's value written out", () => {
    expect(
      documentViolations(
        "mutation I($input: DeletePullRequestReviewCommentInput!) {\n  deletePullRequestReviewComment(input: $input) { clientMutationId }\n}",
      ),
    ).toEqual(["input:variable"]);
    expect(
      documentViolations(
        GRAPHQL.ADD_PENDING_THREAD.replace("subjectType: LINE", "subjectType: [LINE]"),
      ),
    ).toEqual(["inputValue:subjectType"]);
  });

  it("refuses a document typed any at runtime, on both senders", async () => {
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
    const asGh: GitHubAuth = { kind: "gh", login: "octocat" };
    expect(await client.graphql(asGh, forged, {})).toEqual({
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
});

describe("never submit: a document cannot hide a second field", () => {
  it("a second field behind `# {`, its words split across a concatenated constant", () => {
    const planted = plantedDocumentsFile(PLANT_T_SOURCE, "PLANT_T");
    expect(forbiddenIn(withoutSubmit(planted, DOCUMENTS_FILE))).toEqual([]);
    expect(documentsFileViolations(planted)).toEqual(["document:PLANT_T is not one literal"]);
    expect(pinViolations({ ...GRAPHQL, PLANT_T })).toEqual(["pin:new PLANT_T"]);
    expect(documentViolations(PLANT_T)).toEqual(['plain:"#"', BOTH_FIELDS]);
    expect(topLevelFields(PLANT_T).fields).toEqual([
      "deletePullRequestReviewComment",
      "submitPullRequestReview",
    ]);
    expect(isGraphqlDocument(PLANT_T)).toBe(false);
  });

  it("the same field hidden in an existing document", () => {
    expect(pinViolations({ ...GRAPHQL, DELETE_PENDING_COMMENT: PLANT_U })).toEqual([
      "pin:changed DELETE_PENDING_COMMENT",
    ]);
    expect(documentViolations(PLANT_U)).toEqual(['plain:"#"', BOTH_FIELDS]);
    expect(isGraphqlDocument(PLANT_U)).toBe(false);
  });

  it("a new plain constant with an allowed mutation and a second field", () => {
    const planted = plantedDocumentsFile(`const PLANT_V = \`${PLANT_V}\`;`, "PLANT_V");
    expect(documentsFileViolations(planted)).toEqual([]);
    expect(pinViolations({ ...GRAPHQL, PLANT_V })).toEqual(["pin:new PLANT_V"]);
    expect(plainViolations(PLANT_V)).toEqual([]);
    expect(documentViolations(PLANT_V)).toEqual([BOTH_FIELDS]);
  });

  it("a block string holding a brace", () => {
    expect(documentViolations(PLANT_W)).toEqual(['plain:"\\""', BOTH_FIELDS]);
  });

  it("a fragment that carries the publishing field, by spread or inline", () => {
    expect(
      documentViolations(
        `mutation X($id: ID!) {\n  ...F\n}\nfragment F on Mutation {\n  ${SUBMIT_FIELD}\n}`,
      ),
    ).toEqual(["plain:fragment", 'unreadable:a second definition, at "fragment"']);
    expect(documentViolations(`mutation X($id: ID!) {\n  ${DELETE_FIELD}\n  ...F\n}`)).toEqual([
      "fragmentSpread:F",
    ]);
    expect(
      documentViolations(
        `mutation X($id: ID!) {\n  ${DELETE_FIELD}\n  ... on Mutation { ${SUBMIT_FIELD} }\n}`,
      ),
    ).toEqual(["topLevel:... on Mutation", BOTH_FIELDS]);
  });

  it("an alias on the publishing field, the allowed field's name among them", () => {
    expect(documentViolations(`mutation Y($id: ID!) {\n  x: ${SUBMIT_FIELD}\n}`)).toEqual([
      "alias:x",
      "input:pullRequestReviewId,event",
    ]);
    expect(
      documentViolations(
        `mutation Y($id: ID!) {\n  deletePullRequestReviewComment: ${SUBMIT_FIELD}\n}`,
      ),
    ).toEqual(["alias:deletePullRequestReviewComment", "input:pullRequestReviewId,event"]);
  });

  it("a second operation in one document, and what the reader does not know", () => {
    expect(
      documentViolations(
        `${GRAPHQL.DELETE_PENDING_COMMENT}\nmutation Z($id: ID!) {\n  ${SUBMIT_FIELD}\n}`,
      ),
    ).toEqual(['unreadable:a second definition, at "mutation"']);
    expect(
      documentViolations(
        GRAPHQL.DELETE_PENDING_COMMENT.replace("{ id: $id })", "{ id: $id }) @include(if: true)"),
      ),
    ).toEqual(['plain:"@"', 'unreadable:"@" where a name goes']);
    expect(
      documentViolations(GRAPHQL.COMMENT_STATE.replace("query CommentState", "subscription S")),
    ).toEqual(['unreadable:an operation "subscription"']);
    expect(
      documentViolations(GRAPHQL.COMMENT_STATE.replace("query CommentState($id: ID!) ", "")),
    ).toEqual(['unreadable:"{" where a name goes']);
  });

  it("a variable default, the one that supplies an event among them", () => {
    expect(
      documentViolations(
        GRAPHQL.START_PENDING_REVIEW.replace(
          "$commitOID: GitObjectID!)",
          "$commitOID: GitObjectID!, $e: PullRequestReviewEvent = APPROVE)",
        ).replace("commitOID: $commitOID }", "commitOID: $commitOID, event: $e }"),
      ),
    ).toEqual(['plain:"="', "default:$e", "input:event", "input:pullRequestId,commitOID,event"]);
    expect(
      documentViolations(
        GRAPHQL.START_PENDING_REVIEW.replace(
          "$commitOID: GitObjectID!)",
          "$commitOID: GitObjectID = HEAD)",
        ),
      ),
    ).toEqual(['plain:"="', "default:$commitOID"]);
  });

  it("refuses a document constant that is not one literal, or spells its text with an escape", () => {
    const concatenated = plantedDocumentsFile('const PLANT = "query Q " + "{ node }";', "PLANT");
    expect(documentsFileViolations(concatenated)).toEqual(["document:PLANT is not one literal"]);
    const templated = plantedDocumentsFile("const PLANT = `query Q { ${NAME} }`;", "PLANT");
    expect(documentsFileViolations(templated)).toEqual(["document:PLANT is not one literal"]);
    // Built apart so no formatter rewrites the escape.
    const backslash = "\\";
    const escaped = plantedDocumentsFile(
      `const PLANT = "query Q { n${backslash}u006Fde }";`,
      "PLANT",
    );
    expect(documentsFileViolations(escaped)).toEqual(["document:PLANT has an escape"]);
    const exported = DOCUMENTS_TEXT.replace(
      "const COMMENT_STATE =",
      "export const COMMENT_STATE =",
    );
    expect(documentsFileViolations(exported)).toEqual([
      "document:COMMENT_STATE is exported",
      "GRAPHQL: COMMENT_STATE is not a document",
    ]);
    const widened = DOCUMENTS_TEXT.replace(
      "new Set(Object.values(GRAPHQL))",
      'new Set([...Object.values(GRAPHQL), "query Q { node }"])',
    );
    expect(documentsFileViolations(widened)).toEqual([
      "document:DOCUMENTS is not one literal",
      "GRAPHQL: DOCUMENTS is not in it",
      "missing:const DOCUMENTS: ReadonlySet<string> = new Set(Object.values",
    ]);
    const unlisted = DOCUMENTS_TEXT.replace("  COMMENT_STATE,\n", "");
    expect(documentsFileViolations(unlisted)).toEqual(["GRAPHQL: COMMENT_STATE is not in it"]);
  });
});

describe("never submit: the one submit is held to its document", () => {
  const POSTING_FILE = join(GITHUB_DIR, "posting.ts");

  it("refuses a second submit document, under any name and with its own pin", () => {
    const SUBMIT_AGAIN = GRAPHQL.SUBMIT_REVIEW.replace("SubmitReview", "SubmitAgain");
    expect(documentViolations(SUBMIT_AGAIN)).toEqual([]);
    expect(mutationFieldsOf({ ...GRAPHQL, SUBMIT_AGAIN })).not.toEqual(
      Object.keys(ALLOWED_INPUTS).toSorted(),
    );
    expect(pinViolations({ ...GRAPHQL, SUBMIT_AGAIN })).toEqual(["pin:new SUBMIT_AGAIN"]);
    expect(isGraphqlDocument(SUBMIT_AGAIN)).toBe(false);
  });

  it("refuses the submit asked of the pull request, or carrying threads", () => {
    // A submit naming the pull request, not the pending review, makes and submits a new review.
    const onThePullRequest = GRAPHQL.SUBMIT_REVIEW.replace(
      "pullRequestReviewId: $reviewId",
      "pullRequestId: $reviewId",
    );
    expect(documentViolations(onThePullRequest)).toEqual([
      "input:pullRequestId",
      "input:pullRequestId,event,body",
    ]);
    const withThreads = GRAPHQL.SUBMIT_REVIEW.replace(
      "body: $body }",
      "body: $body, threads: $t }",
    );
    expect(documentViolations(withThreads)).toContain("input:threads");
  });

  it("refuses an event key or value anywhere but the pinned texts", () => {
    expect(
      requestShapesIn(
        "await runGraphql(client, auth, GRAPHQL.SUBMIT_REVIEW, { reviewId, event: choice }, Raw);",
        POSTING_FILE,
      ),
    ).toEqual(["eventKey"]);
    expect(
      forbiddenIn(withoutSubmit('const dismiss = "DISMISS"; const as = "APPROVE";', POSTING_FILE)),
    ).toEqual(["eventValue"]);
    const inAQuery = DOCUMENTS_TEXT.replace("states: [PENDING]", "states: [APPROVE]");
    expect(forbiddenIn(withoutSubmit(inAQuery, DOCUMENTS_FILE))).toEqual(["eventValue"]);
    const copied = `const q = \`${GRAPHQL.SUBMIT_REVIEW}\`;`;
    expect(forbiddenIn(withoutSubmit(copied, POSTING_FILE))).toContain("submitMutation");
    expect(requestShapesIn(copied, POSTING_FILE)).toEqual(
      expect.arrayContaining(["graphqlMutation", "eventInString"]),
    );
  });

  it("refuses a fourth spelling added to SUBMIT_AS", () => {
    const widened = DOCUMENTS_TEXT.replace(
      'requestChanges: "REQUEST_CHANGES",',
      'requestChanges: "REQUEST_CHANGES",\n  dismiss: "DISMISS",',
    );
    expect(documentsFileViolations(widened)).toEqual([
      "document:SUBMIT_AS is exported",
      'missing:export const SUBMIT_AS = {\n  comment: "COMMENT",\n  approve: ',
    ]);
    expect(forbiddenIn(withoutSubmit(widened, DOCUMENTS_FILE))).toEqual(["eventValue"]);
  });
});

describe("never submit: the documents in the source", () => {
  it("a document kept in a .json file", () => {
    expect(dataViolations(PLANT_J)).toContain("graphqlMutation");
  });

  it("an .mjs module", () => {
    expect(dataViolations(PLANT_K)).toEqual(
      expect.arrayContaining(["graphqlMutation", "eventKey", "eventValue"]),
    );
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

  it("holds the four mutations, each in one document with exactly its inputs", () => {
    expect(mutationFieldsOf(GRAPHQL)).toEqual(Object.keys(ALLOWED_INPUTS).toSorted());
    for (const document of Object.values(GRAPHQL)) {
      expect(documentViolations(document), document.slice(0, 40)).toEqual([]);
    }
    const text = readFileSync(DOCUMENTS_FILE, "utf8");
    expect(text).toContain(GRAPHQL.SUBMIT_REVIEW);
    expect(text).toContain(SUBMIT_AS_TEXT);
    expect(withoutSubmit(text, DOCUMENTS_FILE)).not.toMatch(/event|submitPullRequestReview/iu);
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

  it("refuses the activity read turned into a mutation, or asking past the repository", () => {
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

  it("admits search as a root of a query and nothing beside it: no viewer, no mutation", () => {
    const searchRoot = "search(query: $q, type: ISSUE, first: $first) {";
    expect(
      documentViolations(
        GRAPHQL.REVIEW_QUEUE.replace(searchRoot, () => `viewer { login }\n  ${searchRoot}`),
      ),
    ).toEqual(["query:viewer"]);
    expect(
      documentViolations(
        GRAPHQL.REVIEW_QUEUE.replace(searchRoot, () => `search: viewer { login }\n  ${searchRoot}`),
      ),
    ).toEqual(["alias:search", "query:viewer"]);
    expect(
      documentViolations(GRAPHQL.REVIEW_QUEUE.replace("query ReviewQueue", "mutation X")),
    ).toEqual(["mutation:search"]);
  });

  it("pins every document by name and by the digest of the text that is sent", () => {
    expect(pinViolations(GRAPHQL)).toEqual([]);
    const { COMMENT_STATE: _removed, ...rest } = GRAPHQL;
    expect(pinViolations(rest)).toEqual(["pin:missing COMMENT_STATE"]);
  });

  it("exports only GRAPHQL and its check, and the check admits the pinned texts and no near miss", () => {
    expect(Object.keys(documentsModule).toSorted()).toEqual([
      "GRAPHQL",
      "SUBMIT_AS",
      "isGraphqlDocument",
    ]);
    for (const [name, document] of Object.entries(GRAPHQL)) {
      expect(isGraphqlDocument(document), name).toBe(true);
      for (const nearMiss of [
        `${document}x`,
        `${document} `,
        `${document}\n# {`,
        document.slice(0, -1),
        document.replace("\n", "\n "),
        document.replaceAll("\n", " "),
        document.replace(" ", "  "),
      ]) {
        expect(isGraphqlDocument(nearMiss), `${name}: ${JSON.stringify(nearMiss.slice(-12))}`).toBe(
          false,
        );
      }
    }
  });

  it("writes each document as one literal with no escape, and nothing else in the file", () => {
    expect(documentsFileViolations(readFileSync(DOCUMENTS_FILE, "utf8"))).toEqual([]);
  });
});
