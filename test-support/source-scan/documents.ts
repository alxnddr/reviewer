import { createHash } from "node:crypto";
import { GRAPHQL } from "../../src/main/github/graphql-documents";
import {
  type GraphqlField,
  type GraphqlOperation,
  levelFields,
  readOperation,
  spreadsIn,
  topLevelFields,
  UnreadableDocument,
} from "./graphql-reader";
import { DOCUMENTS_FILE } from "./paths";

const FORBIDDEN: Readonly<Record<string, RegExp>> = {
  submitMutation: /submitPullRequestReview/iu,
  eventField: /["']event["']\s*:/iu,
  eventValue: /\b(?:APPROVE|REQUEST_CHANGES|COMMENT)\b/u,
  eventsPath: /\/events\b/u,
};

export function forbiddenIn(text: string): string[] {
  return Object.entries(FORBIDDEN)
    .filter(([, pattern]) => pattern.test(text))
    .map(([name]) => name);
}

export const SUBMIT_AS_TEXT = `export const SUBMIT_AS = {
  comment: "COMMENT",
  approve: "APPROVE",
  requestChanges: "REQUEST_CHANGES",
} as const;`;

export function withoutSubmit(text: string, path: string): string {
  return path === DOCUMENTS_FILE
    ? text.replace(GRAPHQL.SUBMIT_REVIEW, "").replace(SUBMIT_AS_TEXT, "")
    : text;
}
export function dataViolations(text: string): string[] {
  return [
    ...forbiddenIn(text),
    ...(/\bmutation\b/iu.test(text) ? ["graphqlMutation"] : []),
    ...(/["']?\bevent["']?\s*:/iu.test(text) ? ["eventKey"] : []),
  ];
}

const PINNED_DOCUMENTS: Readonly<Record<string, string>> = {
  PENDING_REVIEW: "ac39efdddfc1e114b028f7f4ac121804c2d29aca0468429510935671ce74d5e1",
  START_PENDING_REVIEW: "0c7ac74b6724a8c45a7396b560d401189c9552040fd3eda9d51c8956c47fdbd7",
  ADD_PENDING_THREAD: "eaa3fb42aff17b10f4a4328b24525ecc72eed93693b2ea40064f30c7575a2b36",
  COMMENT_STATE: "d6a883686a0b0195db23e21a4578d35b5143a3dd3e364211bb274fb19e8fcbb2",
  DELETE_PENDING_COMMENT: "3170412ed832cda62664e63d5afc1ae073ae0f494868b92344d46e4d71fbd930",
  SUBMIT_REVIEW: "aea17e2c888709623fe23a0bf398908bd37ea8845de40fd5bd8f8da80416be21",
  POSTED_REVIEWS: "35c29c1a27bde001995dd347088cba3c727a5cf05983515889e4fa66dbf6f5ba",
  PULL_REQUEST_ACTIVITY: "f27f7721aadb88dde18fd99e75e331d49c989e21255844a80fe4fae5bf60bd57",
  REVIEW_QUEUE: "224c254d9fc3ec7fdb2f2883dc030e9dc40780bdee8d1f838c2485bc797ea360",
  PULL_REQUEST_CONVERSATION: "32a0443fbc52cd85a45a1f2d730f3933e580371255381d8de57cb308cf914bba",
};

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

export function pinViolations(documents: Readonly<Record<string, string>>): string[] {
  const problems: string[] = [];
  for (const [name, text] of Object.entries(documents)) {
    const pinned = PINNED_DOCUMENTS[name];
    if (pinned === undefined) {
      problems.push(`pin:new ${name}`);
    } else if (sha256(text) !== pinned) {
      problems.push(`pin:changed ${name}`);
    }
  }
  for (const name of Object.keys(PINNED_DOCUMENTS)) {
    if (!Object.hasOwn(documents, name)) {
      problems.push(`pin:missing ${name}`);
    }
  }
  return problems;
}

// No '#' (a comment GitHub skips and a reader may not), '"' (a string can hold anything), '=' (a variable default) or '@' (a directive).
const NOT_PLAIN = /[^\w \n,{}():$![\].]/gu;

export function plainViolations(document: string): string[] {
  const characters = new Set(document.match(NOT_PLAIN) ?? []);
  return [
    ...[...characters].map((character) => `plain:${JSON.stringify(character)}`),
    ...(/\bfragment\b/u.test(document) ? ["plain:fragment"] : []),
  ];
}

export function mutationFieldsOf(documents: Readonly<Record<string, string>>): string[] {
  return Object.values(documents)
    .map((document) => topLevelFields(document))
    .filter((read) => read.operation === "mutation")
    .flatMap((read) => read.fields)
    .toSorted();
}

export const ALLOWED_INPUTS: Readonly<Record<string, readonly string[]>> = {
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
  submitPullRequestReview: ["pullRequestReviewId", "event", "body"],
};
const ALLOWED_QUERY_FIELDS = new Set(["repository", "node", "nodes", "search"]);

export const READ_ONLY_DOCUMENTS: readonly (keyof typeof GRAPHQL)[] = [
  "PENDING_REVIEW",
  "COMMENT_STATE",
  "POSTED_REVIEWS",
  "PULL_REQUEST_ACTIVITY",
  "REVIEW_QUEUE",
  "PULL_REQUEST_CONVERSATION",
];

function inputViolations(field: GraphqlField, allowed: readonly string[]): string[] {
  const problems = field.arguments
    .filter((argument) => argument.name !== "input")
    .map((argument) => `argument:${argument.name}`);
  const input = field.arguments.find((argument) => argument.name === "input")?.value;
  if (input?.kind !== "object") {
    return [...problems, `input:${input?.kind ?? "missing"}`];
  }
  const keys = input.fields.map((key) => key.name);
  problems.push(
    ...keys.filter((key) => !allowed.includes(key)).map((key) => `input:${key}`),
    ...input.fields
      .filter((key) => key.value.kind !== "variable" && key.value.kind !== "enum")
      .map((key) => `inputValue:${key.name}`),
  );
  if (field.name === "addPullRequestReviewThread" && !keys.includes("pullRequestReviewId")) {
    problems.push("input:missing pullRequestReviewId");
  }
  if (
    field.name === "addPullRequestReview" &&
    keys.toSorted().join() !== "commitOID,pullRequestId"
  ) {
    problems.push(`input:${keys.join(",")}`);
  }
  if (
    field.name === "submitPullRequestReview" &&
    keys.toSorted().join() !== "body,event,pullRequestReviewId"
  ) {
    problems.push(`input:${keys.join(",")}`);
  }
  return problems;
}

function operationViolations(read: GraphqlOperation): string[] {
  const problems = [
    ...read.variables.filter((v) => v.defaultValue !== null).map((v) => `default:$${v.name}`),
    ...spreadsIn(read.selections).map((name) => `fragmentSpread:${name}`),
    ...read.selections.flatMap((selection) => {
      if (selection.kind === "inlineFragment") {
        return [`topLevel:... on ${selection.on}`];
      }
      return selection.kind === "field" && selection.alias !== null
        ? [`alias:${selection.alias}`]
        : [];
    }),
  ];
  const fields = levelFields(read.selections);
  if (read.operation === "query") {
    return [
      ...problems,
      ...fields.filter((f) => !ALLOWED_QUERY_FIELDS.has(f.name)).map((f) => `query:${f.name}`),
    ];
  }
  const [field, ...more] = fields;
  if (field === undefined || more.length > 0) {
    return [...problems, `fields:${fields.map((f) => f.name).join(",")}`];
  }
  const allowed = ALLOWED_INPUTS[field.name];
  if (allowed === undefined) {
    return [...problems, `mutation:${field.name}`];
  }
  return [...problems, ...inputViolations(field, allowed)];
}

export function documentViolations(document: string): string[] {
  const plain = plainViolations(document);
  try {
    return [...new Set([...plain, ...operationViolations(readOperation(document))])];
  } catch (error) {
    if (error instanceof UnreadableDocument) {
      return [...plain, `unreadable:${error.message}`];
    }
    throw error;
  }
}
