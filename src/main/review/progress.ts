import { createHash } from "node:crypto";
import { access, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { errnoCode } from "../../shared/errors";
import type { CommitSha } from "../../shared/git";
import { GitHubPostRecord } from "../../shared/github-posting";
import { samePullRequest, type PullRequest } from "../../shared/pull-request";
import {
  NO_PROGRESS,
  ReviewProgressFile,
  progressSummary,
  type ReadProgress,
  type ReviewProgressSummary,
} from "../../shared/review-progress";
import { createKeyedQueue } from "../pull-request/queue";
import { reviewIdentity } from "./guard";

export function progressFileName(artifactPath: string): string {
  return `${createHash("sha256").update(artifactPath).digest("hex").slice(0, 32)}.json`;
}

const SCAN_BATCH = 32;

type PostedEntries = GitHubPostRecord["comments"];

export type ProgressListing = { tally: ReviewProgressSummary; pendingDrafts: number };

export function pendingDraftCount(record: GitHubPostRecord | null): number {
  return record === null
    ? 0
    : Object.values(record.comments).filter((entry) => entry.state === "pending").length;
}

export type ProgressStore = {
  read: (artifactPath: string) => Promise<ReadProgress>;
  write: (artifactPath: string, progress: ReadProgress) => Promise<void>;
  summaries: (artifactPaths: readonly string[]) => Promise<Map<string, ProgressListing>>;
  readPosted: (
    artifactPath: string,
  ) => Promise<{ ok: true; record: GitHubPostRecord | null } | { ok: false }>;
  writePosted: (artifactPath: string, record: GitHubPostRecord | null) => Promise<boolean>;
  postedElsewhere: (
    artifactPath: string,
    pr: PullRequest,
    reviewedHead: CommitSha,
  ) => Promise<PostedEntries>;
  prune: (liveArtifacts: readonly string[]) => Promise<void>;
};

type FileState =
  | { kind: "missing" }
  | { kind: "unreadable" }
  | { kind: "record"; record: ReviewProgressFile; rawGithub: unknown; githubReadable: boolean };

type StoredRecord = Omit<ReviewProgressFile, "github"> & { github?: unknown };

type RecordName = { name: string; identity: string };

export function marksOf(progress: ReadProgress): ReadProgress {
  const { readFiles, collapsedFiles, foldsSeeded, readTotal, resolvedComments } = progress;
  return { readFiles, collapsedFiles, foldsSeeded, readTotal, resolvedComments };
}

async function writeRecord(dir: string, name: string, record: StoredRecord): Promise<boolean> {
  const file = join(dir, name);
  const temp = `${file}.tmp`;
  try {
    await mkdir(dir, { recursive: true });
    await writeFile(temp, `${JSON.stringify(record, null, 2)}\n`, "utf8");
    await rename(temp, file);
    return true;
  } catch (error) {
    console.error("Review progress could not be persisted:", error);
    await rm(temp, { force: true }).catch(() => {});
    return false;
  }
}

async function readFileState(dir: string, name: string): Promise<FileState> {
  let bytes: string;
  try {
    bytes = await readFile(join(dir, name), "utf8");
  } catch (error) {
    return errnoCode(error) === "ENOENT" ? { kind: "missing" } : { kind: "unreadable" };
  }
  let json: unknown;
  try {
    json = JSON.parse(bytes);
  } catch {
    return { kind: "unreadable" };
  }
  const parsed = ReviewProgressFile.safeParse(json);
  if (!parsed.success) {
    return { kind: "unreadable" };
  }
  const rawGithub = (json as { github?: unknown }).github;
  return {
    kind: "record",
    record: parsed.data,
    rawGithub,
    githubReadable: rawGithub === undefined || GitHubPostRecord.safeParse(rawGithub).success,
  };
}

async function readFileRecord(dir: string, name: string): Promise<ReviewProgressFile | null> {
  const state = await readFileState(dir, name);
  return state.kind === "record" ? state.record : null;
}

function holdsPosted(state: { record: ReviewProgressFile; githubReadable: boolean }): boolean {
  return !state.githubReadable || Object.keys(state.record.github?.comments ?? {}).length > 0;
}

async function artifactIsGone(artifactPath: string): Promise<boolean> {
  try {
    await access(artifactPath);
    return false;
  } catch (error) {
    if (errnoCode(error) !== "ENOENT") {
      return false;
    }
  }
  try {
    // ENOENT proves nothing on an ejected volume: gone only when the parent lists without the name.
    return !(await readdir(dirname(artifactPath))).includes(basename(artifactPath));
  } catch {
    return false;
  }
}

async function recordNames(dir: string): Promise<string[] | null> {
  try {
    return (await readdir(dir)).filter((name) => name.endsWith(".json"));
  } catch {
    return null;
  }
}

function addPosted(
  found: PostedEntries,
  record: ReviewProgressFile | null,
  pr: PullRequest,
  reviewedHead: CommitSha,
): void {
  const github = record?.github;
  if (
    github === undefined ||
    !samePullRequest(github.pullRequest, pr) ||
    github.reviewedHead !== reviewedHead
  ) {
    return;
  }
  for (const [fingerprint, entry] of Object.entries(github.comments)) {
    if (found[fingerprint]?.state !== "submitted") {
      found[fingerprint] = entry;
    }
  }
}

async function postedIn(
  dir: string,
  others: readonly string[],
  pr: PullRequest,
  reviewedHead: CommitSha,
): Promise<PostedEntries> {
  const found: PostedEntries = {};
  // Batched with no bound: unbatched hits EMFILE, and a bound once let a comment be posted twice.
  for (let start = 0; start < others.length; start += SCAN_BATCH) {
    const records = await Promise.all(
      others.slice(start, start + SCAN_BATCH).map((name) => readFileRecord(dir, name)),
    );
    for (const record of records) {
      addPosted(found, record, pr, reviewedHead);
    }
  }
  return found;
}

async function sweptRecord(dir: string, name: string): Promise<boolean> {
  const state = await readFileState(dir, name);
  if (state.kind !== "record" || holdsPosted(state) || !(await artifactIsGone(state.record.path))) {
    return false;
  }
  try {
    await rm(join(dir, name));
    return true;
  } catch {
    return false;
  }
}

function postedRead(state: FileState): Awaited<ReturnType<ProgressStore["readPosted"]>> {
  switch (state.kind) {
    case "missing":
      return { ok: true, record: null };
    case "unreadable":
      return { ok: false };
    case "record":
      return state.githubReadable
        ? { ok: true, record: state.record.github ?? null }
        : { ok: false };
  }
}

function freshRecord(identity: string, marks: ReadProgress, github: unknown): StoredRecord {
  return {
    version: 1,
    path: identity,
    updated: new Date().toISOString(),
    ...marks,
    ...(github === undefined ? {} : { github }),
  };
}

export function createProgressStore(
  dir: string,
  identify: (artifactPath: string) => Promise<string> = reviewIdentity,
): ProgressStore {
  const lastWritten = new Map<string, string>();
  const serially = createKeyedQueue();
  let naming: Promise<unknown> = Promise.resolve();

  const recordOf = async (artifactPath: string): Promise<RecordName> => {
    const identity = await identify(artifactPath);
    return { name: progressFileName(identity), identity };
  };

  const named = <T>(artifactPath: string, task: (record: RecordName) => Promise<T>): Promise<T> => {
    const record = naming.then(() => recordOf(artifactPath));
    naming = record.catch(() => {});
    return record.then(task);
  };

  return {
    read: async (artifactPath) => {
      const record = await readFileRecord(dir, (await recordOf(artifactPath)).name);
      return record === null ? NO_PROGRESS : marksOf(record);
    },

    write: (artifactPath, progress) =>
      named(artifactPath, async ({ name, identity }) => {
        const fingerprint = JSON.stringify(progress);
        if (lastWritten.get(name) === fingerprint) {
          return;
        }
        await serially([name], async () => {
          const existing = await readFileState(dir, name);
          const github = existing.kind === "record" ? existing.rawGithub : undefined;
          if (await writeRecord(dir, name, freshRecord(identity, progress, github))) {
            lastWritten.set(name, fingerprint);
          }
        });
      }),

    readPosted: async (artifactPath) =>
      postedRead(await readFileState(dir, (await recordOf(artifactPath)).name)),

    writePosted: (artifactPath, posted) =>
      named(artifactPath, ({ name, identity }) =>
        serially([name], async () => {
          const existing = await readFileState(dir, name);
          if (
            existing.kind === "unreadable" ||
            (existing.kind === "record" && !existing.githubReadable)
          ) {
            console.error("A review's progress record could not be read, so it was not replaced.");
            return false;
          }
          const marks = existing.kind === "missing" ? NO_PROGRESS : marksOf(existing.record);
          return writeRecord(dir, name, freshRecord(identity, marks, posted ?? undefined));
        }),
      ),

    summaries: async (artifactPaths) => {
      const entries = await Promise.all(
        artifactPaths.map(async (path): Promise<[string, ProgressListing]> => {
          const record = await readFileRecord(dir, (await recordOf(path)).name);
          return [
            path,
            {
              tally: progressSummary(record ?? NO_PROGRESS),
              pendingDrafts: pendingDraftCount(record?.github ?? null),
            },
          ];
        }),
      );
      return new Map(entries);
    },

    postedElsewhere: async (artifactPath, pr, reviewedHead) => {
      const own = (await recordOf(artifactPath)).name;
      const names = await recordNames(dir);
      return names === null
        ? {}
        : postedIn(
            dir,
            names.filter((name) => name !== own),
            pr,
            reviewedHead,
          );
    },

    prune: async (liveArtifacts) => {
      const liveNames = new Set(
        await Promise.all(liveArtifacts.map(async (path) => (await recordOf(path)).name)),
      );
      const names = await recordNames(dir);
      await Promise.all(
        (names ?? [])
          .filter((name) => !liveNames.has(name))
          .map(async (name) => {
            if (await sweptRecord(dir, name)) {
              lastWritten.delete(name);
            }
          }),
      );
    },
  };
}
