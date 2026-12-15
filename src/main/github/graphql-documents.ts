// viewerDidAuthor is filtered by the caller too: GitHub does not document that this list holds only the viewer's reviews.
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

const START_PENDING_REVIEW = `mutation StartPendingReview($pullRequestId: ID!, $commitOID: GitObjectID!) {
  addPullRequestReview(input: { pullRequestId: $pullRequestId, commitOID: $commitOID }) {
    pullRequestReview { id }
  }
}`;

// An unprovided startLine/startSide variable is absent, not null, which is "one line" to addPullRequestReviewThread.
const ADD_PENDING_THREAD = `mutation AddPendingThread($reviewId: ID!, $path: String!, $line: Int!, $side: DiffSide!, $startLine: Int, $startSide: DiffSide, $body: String!) {
  addPullRequestReviewThread(input: { pullRequestReviewId: $reviewId, path: $path, line: $line, side: $side, startLine: $startLine, startSide: $startSide, body: $body, subjectType: LINE }) {
    thread { id comments(first: 1) { nodes { id state url } } }
  }
}`;

const COMMENT_STATE = `query CommentState($id: ID!) {
  node(id: $id) {
    ... on PullRequestReviewComment { id state viewerDidAuthor }
  }
}`;

const DELETE_PENDING_COMMENT = `mutation DeletePendingComment($id: ID!) {
  deletePullRequestReviewComment(input: { id: $id }) {
    pullRequestReviewComment { id }
  }
}`;

const SUBMIT_REVIEW = `mutation SubmitReview($reviewId: ID!, $submitAs: PullRequestReviewEvent!, $body: String) {
  submitPullRequestReview(input: { pullRequestReviewId: $reviewId, event: $submitAs, body: $body }) {
    pullRequestReview { id state }
  }
}`;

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

export type GraphqlDocument = (typeof GRAPHQL)[keyof typeof GRAPHQL];

export const SUBMIT_AS = {
  comment: "COMMENT",
  approve: "APPROVE",
  requestChanges: "REQUEST_CHANGES",
} as const;

const DOCUMENTS: ReadonlySet<string> = new Set(Object.values(GRAPHQL));

export function isGraphqlDocument(text: string): text is GraphqlDocument {
  return DOCUMENTS.has(text);
}
