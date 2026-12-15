// Every GraphQL document the app sends to GitHub, and nothing else.
//
// They live alone in this file so that what the app can ask GitHub to *do* is one short list a
// person — or a test — can read whole. `never-submit.test.ts` reads this file and holds it to
// exactly four mutations: start a pending review, add a thread to it, delete a pending comment,
// and submit the pending review. Only the last publishes anything, and only `posting.ts`'s
// `submit` sends it, on the reader's press of Submit in the Post to GitHub sheet. The test holds
// the submit's text, and GitHub's three spellings of how it is submitted (`SUBMIT_AS`), to this
// file. `graphql.ts` accepts only these constants as a document (`GraphqlDocument`), so a query
// written inline anywhere else is a type error.
//
// The test also pins each document by name and by a SHA-256 of its text, so adding one or
// changing a byte means editing the pin there, after reading the document as GitHub will. Each
// is one literal with no `${}` and no escape, so the text here is the text that is sent, and
// plain GraphQL: no `#` comment, no string, no fragment definition, no directive, no variable
// default. The test reads each one token by token and refuses what it cannot read.
//
// Field names are checked against GitHub's published schema (`@octokit/graphql-schema` 15.26.1):
// `AddPullRequestReviewInput`, `AddPullRequestReviewThreadInput`,
// `DeletePullRequestReviewCommentInput`, `PullRequestReview.comments`/`commit`/`viewerDidAuthor`,
// `PullRequestReviewComment.state`.
//
// Two shapes worth knowing:
//
//   - Starting a pending review names the pull request and the reviewed commit (`commitOID`) and
//     nothing else. Leaving the review's state out is what makes it pending.
//   - A thread's `startLine`/`startSide` are variables a single-line comment does not provide.
//     GraphQL treats an input field whose variable was not provided as absent (not null), which
//     is exactly "a single line" to `addPullRequestReviewThread`.

/** The pull request's node id, and the reader's pending review on it with the comments already
 * in it (C3 step 1). `reviews(states: [PENDING])` is filtered on `viewerDidAuthor` by the caller
 * as well: GitHub documents that a pending review is visible only to its author, but that this
 * list holds only the viewer's is inferred, not documented. A hundred comments is the most read
 * back; a pending review holding more is refused (`hasNextPage`), never guessed about. A comment
 * found here by its text after a lost answer is recorded with its `url` too.
 *
 * Each comment's lines are read as `original*` too: `line`/`startLine` are numbered against the
 * pull request's head *now*, and the original ones against the commit the review was started at —
 * the reviewed commit, which is what a comment posted from here is numbered against. The side of
 * the diff is not on a comment at all, only on its thread, so the newest hundred threads are read
 * for their sides, matched to comments by the thread's first comment. */
const PENDING_REVIEW = `query PendingReview($owner: String!, $repo: String!, $number: Int!) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $number) {
      id
      reviews(states: [PENDING], first: 10) {
        nodes {
          id
          viewerDidAuthor
          commit { oid }
          comments(first: 100) {
            pageInfo { hasNextPage }
            nodes { id path line originalLine startLine originalStartLine body url }
          }
        }
      }
      reviewThreads(last: 100) {
        nodes { diffSide startDiffSide comments(first: 1) { nodes { id } } }
      }
    }
  }
}`;

/** Start the reader's pending review at the reviewed commit (C3 step 2). */
const START_PENDING_REVIEW = `mutation StartPendingReview($pullRequestId: ID!, $commitOID: GitObjectID!) {
  addPullRequestReview(input: { pullRequestId: $pullRequestId, commitOID: $commitOID }) {
    pullRequestReview { id }
  }
}`;

/** Add one comment to the pending review as a line thread (C3 step 3) — to the *review*, by
 * `pullRequestReviewId`, never to the pull request by `pullRequestId`, which GitHub can take as a
 * comment to publish on its own. GitHub answers `thread: null`, often with no error, when the line
 * is not in its diff. The new comment's `state` comes back so a review submitted on GitHub between
 * the lookup and this call is noticed (`SUBMITTED`) rather than recorded as a draft, and its `url`
 * so the card can link to it. `url` is a field of the answer, not an input. */
const ADD_PENDING_THREAD = `mutation AddPendingThread($reviewId: ID!, $path: String!, $line: Int!, $side: DiffSide!, $startLine: Int, $startSide: DiffSide, $body: String!) {
  addPullRequestReviewThread(input: { pullRequestReviewId: $reviewId, path: $path, line: $line, side: $side, startLine: $startLine, startSide: $startSide, body: $body, subjectType: LINE }) {
    thread { id comments(first: 1) { nodes { id state url } } }
  }
}`;

/** One comment's state, before it is deleted: only a pending draft the reader wrote is ever
 * deleted, and the record alone cannot vouch for that — the reader may have submitted the review
 * on GitHub since. */
const COMMENT_STATE = `query CommentState($id: ID!) {
  node(id: $id) {
    ... on PullRequestReviewComment { id state viewerDidAuthor }
  }
}`;

/** Remove one pending draft (C3 step 6). */
const DELETE_PENDING_COMMENT = `mutation DeletePendingComment($id: ID!) {
  deletePullRequestReviewComment(input: { id: $id }) {
    pullRequestReviewComment { id }
  }
}`;

/** Submit the reader's pending review, with the comments in it and an optional summary. A body
 * left out is absent, as a thread's `startLine` is. */
const SUBMIT_REVIEW = `mutation SubmitReview($reviewId: ID!, $submitAs: PullRequestReviewEvent!, $body: String) {
  submitPullRequestReview(input: { pullRequestReviewId: $reviewId, event: $submitAs, body: $body }) {
    pullRequestReview { id state }
  }
}`;

/** The reviews the app posted into, re-read on open (C3 step 5): gone (null — discarded on
 * GitHub), still pending with these comments, or submitted. One request for all of them. */
const POSTED_REVIEWS = `query PostedReviews($ids: [ID!]!) {
  nodes(ids: $ids) {
    ... on PullRequestReview {
      id
      state
      comments(first: 100) {
        pageInfo { hasNextPage }
        nodes { id }
      }
    }
  }
}`;

/** What is happening on a pull request, for the overview of a review of it (`activity.ts`): the
 * checks on the commit GitHub has as its head, each reviewer's latest review, who is still asked,
 * the review threads, and the issues it will close. A query: it reads and changes nothing.
 *
 * Validated against GitHub's published schema (`schema.docs.graphql` from docs.github.com, read
 * 2026-12-07, with graphql-js 16.15.0), not against a live answer. The caps are `activity.ts`'s,
 * written here as literals because a document is one constant string:
 *
 *   - `contexts(first: 100)`: a hundred checks and statuses by name; the counts by state beside
 *     them are GitHub's own over all of them, so a longer list still counts right.
 *   - Reviews twice, fifty each: `latestOpinionatedReviews` holds a reviewer's last approval or
 *     request for changes, which a later plain comment from them does not undo on GitHub's page,
 *     and `latestReviews` holds everyone's last review, comments included. Merged per login.
 *   - `reviewThreads(first: 100)` with `totalCount`, so a longer list is known to be cut.
 *   - A thread's first comment carries the commit it was written on (`originalCommit`), which is
 *     what its `original*` lines are numbered against. */
const PULL_REQUEST_ACTIVITY = `query PullRequestActivity($owner: String!, $repo: String!, $number: Int!) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $number) {
      headRefOid
      commits(last: 1) {
        nodes {
          commit {
            oid
            statusCheckRollup {
              state
              contexts(first: 100) {
                totalCount
                checkRunCountsByState { state count }
                statusContextCountsByState { state count }
                nodes {
                  kind: __typename
                  ... on CheckRun { name status conclusion url }
                  ... on StatusContext { context state }
                }
              }
            }
          }
        }
      }
      latestOpinionatedReviews(first: 50) {
        nodes { state submittedAt author { kind: __typename login avatarUrl(size: 48) } }
      }
      latestReviews(first: 50) {
        nodes { state submittedAt author { kind: __typename login avatarUrl(size: 48) } }
      }
      reviewRequests(first: 50) {
        nodes {
          requestedReviewer {
            kind: __typename
            ... on User { login avatarUrl(size: 48) }
            ... on Bot { login avatarUrl(size: 48) }
            ... on Mannequin { login avatarUrl(size: 48) }
            ... on Team { name avatarUrl(size: 48) }
            ... on EnterpriseTeam { name }
          }
        }
      }
      reviewThreads(first: 100) {
        totalCount
        nodes {
          isResolved
          isOutdated
          path
          diffSide
          line
          startLine
          originalLine
          originalStartLine
          comments(first: 1) {
            nodes { url author { kind: __typename login } originalCommit { oid } }
          }
        }
      }
      closingIssuesReferences(first: 10) {
        nodes { number title url repository { nameWithOwner } }
      }
      stack {
        size
        baseRefName
        entries(first: 50) { nodes { position pullRequest { number title state } } }
      }
      stackEntry { position }
    }
  }
}`;

/** The reader's review queue (`queue.ts`): the open pull requests a search finds, each with where
 * the reader's own review of it stands. A query, and the one document rooted at `search` — a read
 * that answers the same `PullRequest` nodes `repository` reaches, admitted for that reason by
 * `never-submit.test.ts`'s `ALLOWED_QUERY_FIELDS`. One request for every row; the other way, a
 * REST search and then this document's fields read per pull request, was one `gh` for the list
 * and one more per row on every refresh of the start screen.
 *
 *   - `kind: __typename` on each node, so a result that is not a pull request (the search is
 *     asked for pull requests only, and this is the check that it got them) is told apart from
 *     one that is, rather than read as a pull request with every field missing.
 *   - `viewerLatestReview` is the reader's latest review of the pull request, a pending one
 *     included, and its `commit` the commit it was made on; `viewerLatestReviewRequest` is
 *     non-null while a request for the reader's review is open.
 *   - `stack` and `stackEntry` are GitHub's stacked pull requests (null outside a stack):
 *     which stack, how many layers, the trunk it merges into, and this layer's position, 1 at
 *     the trunk. Read-only on GitHub's side too: the schema has no stack mutation.
 *   - `additions`, `deletions` and the teams in `reviewRequests` (`Team.combinedSlug`, `org/team`)
 *     are what Review automatically's size and sender limits read (`shared/auto-review.ts`).
 *   - The page size is a variable, `QUEUE_ITEMS_MAX` (`shared/github-ipc.ts`), which the wire
 *     holds the rows to: one page, no cursor.
 *
 * Validated against GitHub's published schema (`schema.docs.graphql` from docs.github.com, read
 * 2026-12-08): `Query.search`, `SearchType.ISSUE`, `SearchResultItemConnection.issueCount`,
 * `PullRequest.viewerLatestReview` and `viewerLatestReviewRequest`, `PullRequestReview.commit`.
 * Not against a live answer. */
const REVIEW_QUEUE = `query ReviewQueue($q: String!, $first: Int!) {
  search(query: $q, type: ISSUE, first: $first) {
    issueCount
    nodes {
      kind: __typename
      ... on PullRequest {
        number
        title
        url
        isDraft
        updatedAt
        headRefOid
        baseRefName
        author { login avatarUrl(size: 64) }
        repository { nameWithOwner }
        viewerLatestReview { state submittedAt commit { oid } }
        viewerLatestReviewRequest { id }
        additions
        deletions
        reviewRequests(first: 20) { nodes { requestedReviewer { kind: __typename ... on Team { combinedSlug } } } }
        stack { number size baseRefName }
        stackEntry { position }
      }
    }
  }
}`;

/** The conversation on a pull request, for the history file an agent reads before a re-review
 * (`conversation.ts`, `main/pull-request/history.ts`): the review threads with every comment's
 * author, time and text, and the reviews with their state, commit and text. A query.
 *
 *   - `reviewThreads(first: 100)`, oldest first, with `totalCount` so a longer list is known to
 *     be cut: the threads the reader's earlier reviews opened are among the oldest, and they are
 *     what a re-review checks.
 *   - `comments(first: 30)` per thread, in order, with `totalCount`: the finding and the replies
 *     to it. A thread longer than that is said to be cut, never guessed about.
 *   - `reviews(last: 50)`, the newest fifty, with `totalCount`: a bot that reviews every push fills
 *     a long list, and the newest reviews hold where each reviewer stands now. A pending one is
 *     in the list for its author and is dropped by the reader: the author never saw it.
 *   - `viewerDidAuthor` on a comment and a review, so the file can say which are the reader's —
 *     whoever the credential that asked belongs to — without the app naming a login.
 *   - `kind: __typename` on every author, so a bot is told apart; a deleted account is a null
 *     author.
 *
 * The caps are `conversation.ts`'s, written here as literals because a document is one constant
 * string. Validated against GitHub's published schema (`schema.docs.graphql` from docs.github.com,
 * read 2026-12-08): `PullRequest.reviews` and `reviewThreads`, `PullRequestReview.body`,
 * `commit`, `submittedAt`, `viewerDidAuthor`, `PullRequestReviewThread.isResolved`, `isOutdated`,
 * `line`, `originalLine`, `PullRequestReviewComment.originalCommit`, `createdAt`, `url`. Not
 * against a live answer. */
const PULL_REQUEST_CONVERSATION = `query PullRequestConversation($owner: String!, $repo: String!, $number: Int!) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $number) {
      title
      headRefOid
      author { kind: __typename login }
      reviews(last: 50) {
        totalCount
        nodes {
          state
          submittedAt
          body
          viewerDidAuthor
          author { kind: __typename login }
          commit { oid }
        }
      }
      reviewThreads(first: 100) {
        totalCount
        nodes {
          isResolved
          isOutdated
          path
          line
          originalLine
          comments(first: 30) {
            totalCount
            nodes {
              url
              body
              createdAt
              viewerDidAuthor
              author { kind: __typename login }
              originalCommit { oid }
            }
          }
        }
      }
    }
  }
}`;

export const GRAPHQL = {
  PENDING_REVIEW,
  START_PENDING_REVIEW,
  ADD_PENDING_THREAD,
  COMMENT_STATE,
  DELETE_PENDING_COMMENT,
  SUBMIT_REVIEW,
  POSTED_REVIEWS,
  PULL_REQUEST_ACTIVITY,
  REVIEW_QUEUE,
  PULL_REQUEST_CONVERSATION,
} as const;

/** A document the app may send: one of the constants above, and no other string. */
export type GraphqlDocument = (typeof GRAPHQL)[keyof typeof GRAPHQL];

/** GitHub's value for each way the reader can submit (`shared/github-posting.ts`'s
 * `ReviewSubmission`), and the only place they are spelled. */
export const SUBMIT_AS = {
  comment: "COMMENT",
  approve: "APPROVE",
  requestChanges: "REQUEST_CHANGES",
} as const;

const DOCUMENTS: ReadonlySet<string> = new Set(Object.values(GRAPHQL));

/** Whether `text` is one of the constants above, checked at runtime: the type alone does not hold
 * against a value typed `any` (a `JSON.parse` result passes as a `GraphqlDocument`), so both
 * senders — `client.ts`'s `graphql` and the gh path's `ghCallFor` — ask this before a document
 * leaves. The one type predicate `never-submit.test.ts` allows under `src/main/github/`. */
export function isGraphqlDocument(text: string): text is GraphqlDocument {
  return DOCUMENTS.has(text);
}
