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

export function createProgressStore(
  dir: string,
  identify: (artifactPath: string) => Promise<string> = reviewIdentity,
): ProgressStore {
  const lastWritten = new Map<string, string>();
  const queues = new Map<string, Promise<unknown>>();

  function serially<T>(name: string, task: () => Promise<T>): Promise<T> {
    const previous = queues.get(name) ?? Promise.resolve();
    const run = previous.then(task, task);
    const tail = run.catch(() => {});
    queues.set(name, tail);
    void tail.then(() => {
      if (queues.get(name) === tail) {
        queues.delete(name);
      }
    });
    return run;
  }

  async function writeRecord(
    name: string,
    record: Omit<ReviewProgressFile, "github"> & { github?: unknown },
  ): Promise<boolean> {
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

  async function readFileState(
    name: string,
  ): Promise<
    | { kind: "missing" }
    | { kind: "unreadable" }
    | { kind: "record"; record: ReviewProgressFile; rawGithub: unknown; githubReadable: boolean }
  > {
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

  function holdsPosted(state: { record: ReviewProgressFile; githubReadable: boolean }): boolean {
    return !state.githubReadable || Object.keys(state.record.github?.comments ?? {}).length > 0;
  }

  async function readFileRecord(name: string): Promise<ReviewProgressFile | null> {
    let bytes: string;
    try {
      bytes = await readFile(join(dir, name), "utf8");
    } catch {
      return null;
    }
    let json: unknown;
    try {
      json = JSON.parse(bytes);
    } catch {
      return null;
    }
    const parsed = ReviewProgressFile.safeParse(json);
    return parsed.success ? parsed.data : null;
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
      return !(await readdir(dirname(artifactPath))).includes(basename(artifactPath));
    } catch {
      return false;
    }
  }

  async function recordOf(artifactPath: string): Promise<{ name: string; identity: string }> {
    const identity = await identify(artifactPath);
    return { name: progressFileName(identity), identity };
  }

  let naming: Promise<unknown> = Promise.resolve();

  function named<T>(
    artifactPath: string,
    task: (record: { name: string; identity: string }) => Promise<T>,
  ): Promise<T> {
    const record = naming.then(() => recordOf(artifactPath));
    naming = record.catch(() => {});
    return record.then(task);
  }

  async function readRecord(artifactPath: string): Promise<ReadProgress> {
    const record = await readFileRecord((await recordOf(artifactPath)).name);
    if (record === null) {
      return NO_PROGRESS;
    }
    const { readFiles, collapsedFiles, foldsSeeded, readTotal, resolvedComments } = record;
    return { readFiles, collapsedFiles, foldsSeeded, readTotal, resolvedComments };
  }

  return {
    read: readRecord,

    write: (artifactPath, progress) =>
      named(artifactPath, async ({ name, identity }) => {
        const fingerprint = JSON.stringify(progress);
        if (lastWritten.get(name) === fingerprint) {
          return;
        }
        await serially(name, async () => {
          const existing = await readFileState(name);
          const github = existing.kind === "record" ? existing.rawGithub : undefined;
          const landed = await writeRecord(name, {
            version: 1,
            path: identity,
            updated: new Date().toISOString(),
            ...progress,
            ...(github === undefined ? {} : { github }),
          });
          if (landed) {
            lastWritten.set(name, fingerprint);
          }
        });
      }),

    readPosted: async (artifactPath) => {
      const state = await readFileState((await recordOf(artifactPath)).name);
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
    },

    writePosted: (artifactPath, posted) =>
      named(artifactPath, ({ name, identity }) =>
        serially(name, async () => {
          const existing = await readFileState(name);
          if (
            existing.kind === "unreadable" ||
            (existing.kind === "record" && !existing.githubReadable)
          ) {
            console.error("A review's progress record could not be read, so it was not replaced.");
            return false;
          }
          const marks: ReadProgress =
            existing.kind === "missing"
              ? NO_PROGRESS
              : {
                  readFiles: existing.record.readFiles,
                  collapsedFiles: existing.record.collapsedFiles,
                  foldsSeeded: existing.record.foldsSeeded,
                  readTotal: existing.record.readTotal,
                  resolvedComments: existing.record.resolvedComments,
                };
          return writeRecord(name, {
            version: 1,
            path: identity,
            updated: new Date().toISOString(),
            ...marks,
            ...(posted === null ? {} : { github: posted }),
          });
        }),
      ),

    summaries: async (artifactPaths) => {
      const entries = await Promise.all(
        artifactPaths.map(async (path): Promise<[string, ProgressListing]> => {
          const record = await readFileRecord((await recordOf(path)).name);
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
      let names: string[];
      try {
        names = await readdir(dir);
      } catch {
        return {};
      }
      const others = names.filter((name) => name.endsWith(".json") && name !== own);
      const found: PostedEntries = {};
      for (let start = 0; start < others.length; start += SCAN_BATCH) {
        const records = await Promise.all(
          others.slice(start, start + SCAN_BATCH).map((name) => readFileRecord(name)),
        );
        for (const record of records) {
          const github = record?.github;
          if (
            github === undefined ||
            !samePullRequest(github.pullRequest, pr) ||
            github.reviewedHead !== reviewedHead
          ) {
            continue;
          }
          for (const [fingerprint, entry] of Object.entries(github.comments)) {
            if (found[fingerprint]?.state !== "submitted") {
              found[fingerprint] = entry;
            }
          }
        }
      }
      return found;
    },

    prune: async (liveArtifacts) => {
      const liveNames = new Set(
        await Promise.all(liveArtifacts.map(async (path) => (await recordOf(path)).name)),
      );
      let names: string[];
      try {
        names = await readdir(dir);
      } catch {
        return;
      }
      await Promise.all(
        names
          .filter((name) => name.endsWith(".json") && !liveNames.has(name))
          .map(async (name) => {
            const state = await readFileState(name);
            if (
              state.kind !== "record" ||
              holdsPosted(state) ||
              !(await artifactIsGone(state.record.path))
            ) {
              return;
            }
            try {
              await rm(join(dir, name));
              lastWritten.delete(name);
            } catch {}
          }),
      );
    },
  };
}
