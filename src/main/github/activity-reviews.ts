import * as z from "zod";
import { AvatarUrl, GitHubRequestedReviewer, GitHubReview } from "../../shared/github-ipc";
import { displayName, isoTime, PullRequestReviewState, RawActor, submittedState } from "./wire";

const RawReviews = z.object({
  nodes: z.array(
    z
      .object({
        state: z.string(),
        submittedAt: z.string().nullable(),
        author: RawActor,
      })
      .nullable(),
  ),
});

const RawRequests = z.object({
  nodes: z.array(
    z
      .object({
        requestedReviewer: z
          .object({
            kind: z.string().max(64),
            login: z.string().optional(),
            name: z.string().optional(),
            avatarUrl: z.unknown().optional(),
          })
          .nullable(),
      })
      .nullable(),
  ),
});

function avatarOf(raw: unknown): { avatar?: string } {
  const avatar = AvatarUrl.safeParse(raw);
  return avatar.success ? { avatar: avatar.data } : {};
}

function reviewOf(raw: z.infer<typeof RawReviews>["nodes"][number]): GitHubReview | null {
  if (raw === null) {
    return null;
  }
  const state = PullRequestReviewState.safeParse(raw.state);
  const submitted = state.success ? submittedState(state.data) : null;
  if (submitted === null || submitted === "dismissed") {
    return null;
  }
  const parsed = GitHubReview.safeParse({
    login: displayName(raw.author?.login),
    bot: raw.author?.kind === "Bot",
    state: submitted,
    at: isoTime(raw.submittedAt),
    ...avatarOf(raw.author?.avatarUrl),
  });
  return parsed.success ? parsed.data : null;
}

function reviewsIn(raw: unknown): GitHubReview[] | null {
  const parsed = RawReviews.safeParse(raw);
  return parsed.success ? parsed.data.nodes.flatMap((node) => reviewOf(node) ?? []) : null;
}

function opinionsOf(reviews: readonly GitHubReview[]): Map<string, GitHubReview> {
  const opinions = new Map<string, GitHubReview>();
  for (const review of reviews) {
    if (review.login !== null && review.state !== "commented") {
      opinions.set(review.login.toLowerCase(), review);
    }
  }
  return opinions;
}

export function reviewsOf(opinionatedRaw: unknown, latestRaw: unknown): GitHubReview[] | null {
  const opinionated = reviewsIn(opinionatedRaw);
  const latest = reviewsIn(latestRaw);
  if (opinionated === null && latest === null) {
    return null;
  }
  const opinions = opinionsOf(opinionated ?? []);
  const reviews: GitHubReview[] = [];
  for (const review of latest ?? []) {
    const key = review.login?.toLowerCase() ?? null;
    const opinion = key === null ? undefined : opinions.get(key);
    reviews.push(opinion ?? review);
    if (key !== null) {
      opinions.delete(key);
    }
  }
  return [...reviews, ...opinions.values()];
}

export function requestedOf(raw: unknown): GitHubRequestedReviewer[] | null {
  const requests = RawRequests.safeParse(raw);
  if (!requests.success) {
    return null;
  }
  return requests.data.nodes.flatMap((node) => {
    const reviewer = node?.requestedReviewer ?? null;
    const kind = reviewer === null ? null : requestedKind(reviewer.kind);
    if (reviewer === null || kind === null) {
      return [];
    }
    const parsed = GitHubRequestedReviewer.safeParse({
      kind,
      name: displayName(kind === "team" ? reviewer.name : reviewer.login),
      ...avatarOf(reviewer.avatarUrl),
    });
    return parsed.success ? [parsed.data] : [];
  });
}

function requestedKind(typename: string): GitHubRequestedReviewer["kind"] | null {
  switch (typename) {
    case "User":
    case "Mannequin":
      return "user";
    case "Bot":
      return "bot";
    case "Team":
    case "EnterpriseTeam":
      return "team";
    default:
      return null;
  }
}
