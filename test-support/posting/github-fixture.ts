import {
  diffResponse,
  fakeTransport,
  HELLO_WORLD_DIFF,
  jsonResponse,
  pullRequestBody,
  SHA_HEAD,
} from "../../src/main/github/fixtures";

export const BASE_SHA = "553c2077f0edc3d5dc5d17262f6aa498e69d6f8e";

type PendingComment = {
  id: string;
  path: string;
  line: number;
  startLine: number | null;
  side: string;
  startSide: string | null;
  body: string;
};

export function commentUrlOf(commentId: string): string {
  return `https://github.com/octocat/Hello-World/pull/1#discussion_${commentId}`;
}

export function fakeGitHub(
  options: {
    head?: string;
    threads?: ("ok" | "landedLost" | "lost" | "null" | "unprocessable")[];
    diff?: string;
    drift?: number;
    submitBeforeThread?: number;
    forbidNodes?: boolean;
    overflowing?: boolean;
    author?: string;
  } = {},
) {
  let threadCount = 0;
  const state = {
    head: options.head ?? SHA_HEAD,
    forbidNodes: options.forbidNodes === true,
    reviews: new Map<
      string,
      { commit: string; viewer: boolean; state: string; comments: PendingComment[] }
    >(),
    counter: 0,
  };
  const threads = [...(options.threads ?? [])];
  const operations: { name: string; variables: Record<string, unknown>; query: string }[] = [];
  const pending = (): [string, typeof state.reviews extends Map<string, infer V> ? V : never][] =>
    [...state.reviews].filter(([, review]) => review.state === "PENDING");

  const handlers: Record<string, (variables: Record<string, unknown>) => Response> = {
    PendingReview: () => {
      return jsonResponse(
        JSON.stringify({
          data: {
            repository: {
              pullRequest: {
                id: "PR_node1",
                reviews: {
                  nodes: pending().map(([id, review]) => ({
                    id,
                    viewerDidAuthor: review.viewer,
                    commit: { oid: review.commit },
                    comments: {
                      pageInfo: { hasNextPage: options.overflowing === true },
                      nodes: review.comments.map((c) => ({
                        id: c.id,
                        path: c.path,
                        line: c.line + (options.drift ?? 0),
                        originalLine: c.line,
                        startLine: c.startLine === null ? null : c.startLine + (options.drift ?? 0),
                        originalStartLine: c.startLine,
                        body: c.body,
                      })),
                    },
                  })),
                },
                reviewThreads: {
                  nodes: pending().flatMap(([, review]) =>
                    review.comments.map((c) => ({
                      diffSide: c.side,
                      startDiffSide: c.startSide,
                      comments: { nodes: [{ id: c.id }] },
                    })),
                  ),
                },
              },
            },
          },
        }),
      );
    },
    StartPendingReview: (variables) => {
      state.counter += 1;
      const id = `PRR_review${state.counter}`;
      state.reviews.set(id, {
        commit: String(variables["commitOID"]),
        viewer: true,
        state: "PENDING",
        comments: [],
      });
      return jsonResponse(
        JSON.stringify({ data: { addPullRequestReview: { pullRequestReview: { id } } } }),
      );
    },
    AddPendingThread: (variables) => {
      const how = threads.shift() ?? "ok";
      if (how === "null") {
        return jsonResponse(
          JSON.stringify({ data: { addPullRequestReviewThread: { thread: null } } }),
        );
      }
      if (how === "lost") {
        throw new Error("socket hang up");
      }
      if (how === "unprocessable") {
        return jsonResponse(
          JSON.stringify({
            data: { addPullRequestReviewThread: null },
            errors: [{ type: "UNPROCESSABLE", path: ["addPullRequestReviewThread"] }],
          }),
        );
      }
      const review = state.reviews.get(String(variables["reviewId"]));
      threadCount += 1;
      if (review !== undefined && threadCount === options.submitBeforeThread) {
        review.state = "COMMENTED";
      }
      state.counter += 1;
      const commentId = `PRRC_comment${state.counter}`;
      review?.comments.push({
        id: commentId,
        path: String(variables["path"]),
        line: Number(variables["line"]),
        startLine: variables["startLine"] === undefined ? null : Number(variables["startLine"]),
        side: String(variables["side"]),
        startSide: variables["startSide"] === undefined ? null : String(variables["startSide"]),
        body: String(variables["body"]),
      });
      const commentState = review?.state === "PENDING" ? "PENDING" : "SUBMITTED";
      if (how === "landedLost") {
        throw new Error("socket hang up");
      }
      return jsonResponse(
        JSON.stringify({
          data: {
            addPullRequestReviewThread: {
              thread: {
                id: `PRRT_thread${state.counter}`,
                comments: {
                  nodes: [{ id: commentId, state: commentState, url: commentUrlOf(commentId) }],
                },
              },
            },
          },
        }),
      );
    },
    PostedReviews: (variables) => {
      const ids = variables["ids"] as string[];
      if (state.forbidNodes) {
        return jsonResponse(
          JSON.stringify({
            data: { nodes: ids.map(() => null) },
            errors: ids.map((_, index) => ({
              type: "FORBIDDEN",
              path: ["nodes", index],
              message: "Resource protected by organization SAML enforcement.",
            })),
          }),
        );
      }
      return jsonResponse(
        JSON.stringify({
          data: {
            nodes: ids.map((id) => {
              const review = state.reviews.get(id);
              return review === undefined
                ? null
                : {
                    id,
                    state: review.state,
                    comments: {
                      pageInfo: { hasNextPage: false },
                      nodes: review.comments.map((c) => ({ id: c.id })),
                    },
                  };
            }),
          },
          errors: ids.flatMap((id, index) =>
            state.reviews.has(id)
              ? []
              : [{ type: "NOT_FOUND", path: ["nodes", index], message: "Could not resolve" }],
          ),
        }),
      );
    },
    CommentState: (variables) => {
      const id = String(variables["id"]);
      if (state.forbidNodes) {
        return jsonResponse(
          JSON.stringify({
            data: { node: null },
            errors: [{ type: "FORBIDDEN", path: ["node"], message: "SAML enforcement" }],
          }),
        );
      }
      const owner = [...state.reviews.values()].find((review) =>
        review.comments.some((c) => c.id === id),
      );
      return jsonResponse(
        JSON.stringify({
          data: {
            node:
              owner === undefined
                ? null
                : {
                    id,
                    state: owner.state === "PENDING" ? "PENDING" : "SUBMITTED",
                    viewerDidAuthor: true,
                  },
          },
        }),
      );
    },
    SubmitReview: (variables) => {
      const id = String(variables["reviewId"]);
      const review = state.reviews.get(id);
      const submittedAs: Record<string, string> = {
        COMMENT: "COMMENTED",
        APPROVE: "APPROVED",
        REQUEST_CHANGES: "CHANGES_REQUESTED",
      };
      if (review === undefined || review.state !== "PENDING") {
        return jsonResponse(
          JSON.stringify({
            data: { submitPullRequestReview: null },
            errors: [{ type: "UNPROCESSABLE", path: ["submitPullRequestReview"] }],
          }),
        );
      }
      review.state = submittedAs[String(variables["submitAs"])] ?? "?";
      return jsonResponse(
        JSON.stringify({
          data: { submitPullRequestReview: { pullRequestReview: { id, state: review.state } } },
        }),
      );
    },
    DeletePendingComment: (variables) => {
      const id = String(variables["id"]);
      for (const review of state.reviews.values()) {
        review.comments = review.comments.filter((c) => c.id !== id);
      }
      return jsonResponse(
        JSON.stringify({
          data: { deletePullRequestReviewComment: { pullRequestReviewComment: { id } } },
        }),
      );
    },
  };

  const graphql = (query: string, variables: Record<string, unknown>): Response => {
    const name = /^\s*(?:query|mutation)\s+(\w+)/u.exec(query)?.[1] ?? "?";
    operations.push({ name, variables, query });
    const handler = handlers[name];
    if (handler === undefined) {
      throw new Error(`unexpected operation ${name}`);
    }
    return handler(variables);
  };

  const fake = fakeTransport((url, init) => {
    if (url.pathname === "/graphql") {
      const body = JSON.parse(String(init.body)) as {
        query: string;
        variables: Record<string, unknown>;
      };
      return graphql(body.query, body.variables);
    }
    if (url.pathname.includes("/compare/")) {
      return diffResponse(options.diff ?? HELLO_WORLD_DIFF);
    }
    return jsonResponse(
      pullRequestBody({
        head: { sha: state.head },
        base: { ref: "master", sha: BASE_SHA },
        user: { login: options.author ?? "unoju" },
      }),
    );
  });
  return { state, operations, fake, names: () => operations.map((op) => op.name) };
}
