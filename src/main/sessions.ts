import { randomUUID } from "node:crypto";
import { renameSync } from "node:fs";
import Store from "electron-store";
import * as z from "zod";
import { createDebouncer } from "../shared/debounce";
import { BranchName, CommitSelection, type RepoInfo } from "../shared/git";
import {
  Comment,
  ReviewDiff,
  ReviewLayer,
  ReviewOrigin,
  ReviewOverview,
  reviewOriginFor,
  type ImportedReview,
} from "../shared/review";
import type { PullRequest } from "../shared/pull-request";
import { NO_PROGRESS, ReadProgress } from "../shared/review-progress";
import {
  Session,
  SessionStoreFile,
  type SessionId,
  type SessionSnapshot,
  type SessionSource,
} from "../shared/session";

export type SessionStoreOptions = {
  directory?: string;
  writeDebounceMs?: number;
  onChange?: (snapshot: SessionSnapshot) => void;
};

export type OpenedReview = {
  path: string;
  progress: ReadProgress;
  repo: RepoInfo;
  reviewDiff: ReviewDiff;
  worktreePullRequest: PullRequest | null;
};

export type SessionStore = {
  list: () => SessionSnapshot;
  create: (source: SessionSource) => Session;
  createFromReview: (
    review: ImportedReview,
    opened: OpenedReview,
    arrival?: "front" | "background",
  ) => Session;
  findByReviewPath: (path: string) => Session | null;
  update: (session: Session) => void;
  delete: (id: SessionId) => void;
  setActive: (id: SessionId) => void;
  reorder: (ids: SessionId[]) => void;
  flush: () => void;
};

const DEFAULT_WRITE_DEBOUNCE_MS = 500;

const CURRENT_VERSION = 2;

const EMPTY_STORE: SessionStoreFile = {
  version: CURRENT_VERSION,
  sessions: [],
  activeSessionId: null,
};

const RawEnvelope = z.object({
  version: z.union([z.literal(1), z.literal(CURRENT_VERSION)]),
  sessions: z.array(z.unknown()),
  activeSessionId: z.unknown(),
});
type StoreVersion = z.infer<typeof RawEnvelope>["version"];

const NewerEnvelope = z.object({ version: z.number().int().gt(CURRENT_VERSION) });

const SessionWithViewStateSalvage = z.object({
  id: Session.shape.id,
  source: Session.shape.source,
  base: BranchName.nullable().catch(null),
  head: BranchName.nullable().catch(null),
  commitSelection: CommitSelection.nullable().catch(null),
  selectedFilePath: z.string().min(1).nullable().catch(null),
  scrollTop: z.number().finite().nonnegative().catch(0),
  comments: z.array(Comment).catch([]),
  layers: z.array(ReviewLayer).catch([]),
  overview: ReviewOverview.nullable().catch(null),
  reviewDiff: ReviewDiff.nullable().catch(null),
  reviewSubrange: CommitSelection.nullable().catch(null),
  reviewOrigin: ReviewOrigin.nullable().catch(null),
  reviewPath: z.string().min(1).nullable().catch(null),
  readFiles: ReadProgress.shape.readFiles.catch({}),
  collapsedFiles: ReadProgress.shape.collapsedFiles.catch([]),
  foldsSeeded: ReadProgress.shape.foldsSeeded.catch(false),
  readTotal: ReadProgress.shape.readTotal.catch(0),
  resolvedComments: ReadProgress.shape.resolvedComments.catch({}),
});

function migrateRawSession(raw: unknown, version: StoreVersion): unknown {
  if (version === CURRENT_VERSION || typeof raw !== "object" || raw === null) {
    return raw;
  }
  return { comments: [], layers: [], ...raw };
}

type ReviewSeed = {
  comments: Comment[];
  layers: ReviewLayer[];
  overview: ReviewOverview | null;
  reviewDiff: ReviewDiff | null;
  reviewOrigin: ReviewOrigin | null;
  reviewPath: string | null;
  progress: ReadProgress;
};

const EMPTY_REVIEW_SEED: ReviewSeed = {
  comments: [],
  layers: [],
  overview: null,
  reviewDiff: null,
  reviewOrigin: null,
  reviewPath: null,
  progress: NO_PROGRESS,
};

function buildSession(source: SessionSource, seed: ReviewSeed): Session {
  return {
    id: randomUUID(),
    source,
    base: null,
    head: null,
    commitSelection: null,
    selectedFilePath: null,
    scrollTop: 0,
    comments: seed.comments,
    layers: seed.layers,
    overview: seed.overview,
    reviewDiff: seed.reviewDiff,
    reviewSubrange: null,
    reviewOrigin: seed.reviewOrigin,
    reviewPath: seed.reviewPath,
    ...seed.progress,
  };
}

function salvageSessions(rawSessions: unknown[], version: StoreVersion): Session[] {
  const sessions: Session[] = [];
  const seenIds = new Set<SessionId>();
  for (const rawSession of rawSessions) {
    const raw = migrateRawSession(rawSession, version);
    const strict = Session.safeParse(raw);
    const salvaged = strict.success ? strict : SessionWithViewStateSalvage.safeParse(raw);
    if (!salvaged.success) {
      console.error("Persisted session dropped: failed validation on load");
      continue;
    }
    if (seenIds.has(salvaged.data.id)) {
      console.error(`Persisted session dropped: duplicate id ${salvaged.data.id}`);
      continue;
    }
    if (!strict.success) {
      console.error(`Persisted session ${salvaged.data.id}: invalid view state reset on load`);
    }
    seenIds.add(salvaged.data.id);
    sessions.push(salvaged.data);
  }
  return sessions;
}

function salvageEnvelope(raw: unknown): SessionStoreFile {
  const envelope = RawEnvelope.safeParse(raw);
  if (!envelope.success) {
    if (typeof raw !== "object" || raw === null || Object.keys(raw).length > 0) {
      console.error("Session store file unusable, starting empty");
    }
    return EMPTY_STORE;
  }
  const sessions = salvageSessions(envelope.data.sessions, envelope.data.version);
  const active = Session.shape.id.safeParse(envelope.data.activeSessionId);
  const activeSessionId =
    active.success && sessions.some((session) => session.id === active.data) ? active.data : null;
  return { version: CURRENT_VERSION, sessions, activeSessionId };
}

export function createSessionStore(options: SessionStoreOptions = {}): SessionStore {
  const disk = new Store<SessionStoreFile>({
    name: "sessions",
    clearInvalidConfig: true,
    ...(options.directory === undefined ? {} : { cwd: options.directory }),
  });
  const writeDebounceMs = options.writeDebounceMs ?? DEFAULT_WRITE_DEBOUNCE_MS;

  let state: SessionStoreFile;
  try {
    const raw: unknown = disk.store;
    const newer = NewerEnvelope.safeParse(raw);
    if (newer.success) {
      console.error(`Session store is schema version ${newer.data.version}; setting it aside`);
      renameSync(disk.path, `${disk.path}.newer`);
      state = EMPTY_STORE;
    } else {
      state = salvageEnvelope(raw);
    }
  } catch (error) {
    console.error("Session store unreadable, starting empty:", error);
    state = EMPTY_STORE;
  }

  function persistNow(): void {
    try {
      disk.store = state;
    } catch (error) {
      console.error("Session store could not be persisted:", error);
    }
  }

  const writeDebouncer = createDebouncer({
    delayMs: writeDebounceMs,
    onFire: persistNow,
    unref: true,
  });

  function schedulePersist(): void {
    writeDebouncer.notify();
    options.onChange?.({ sessions: state.sessions, activeSessionId: state.activeSessionId });
  }

  function addSession(session: Session, arrival: "front" | "background" = "front"): Session {
    state = {
      ...state,
      sessions: [...state.sessions, session],
      activeSessionId: arrival === "front" ? session.id : state.activeSessionId,
    };
    schedulePersist();
    return session;
  }

  return {
    list: () => ({ sessions: state.sessions, activeSessionId: state.activeSessionId }),

    create: (source) => addSession(buildSession(source, EMPTY_REVIEW_SEED)),

    createFromReview: (review, opened, arrival) =>
      addSession(
        buildSession(
          { kind: "local", repo: opened.repo },
          {
            comments: review.comments,
            layers: review.layers,
            overview: review.overview,
            reviewDiff: opened.reviewDiff,
            reviewOrigin: reviewOriginFor(review, opened.worktreePullRequest),
            reviewPath: opened.path,
            progress: opened.progress,
          },
        ),
        arrival,
      ),

    findByReviewPath: (path) =>
      state.sessions.find((session) => session.reviewPath === path) ?? null,

    update: (session) => {
      const index = state.sessions.findIndex((existing) => existing.id === session.id);
      if (index === -1) {
        return;
      }
      const sessions = [...state.sessions];
      sessions[index] = session;
      state = { ...state, sessions };
      schedulePersist();
    },

    delete: (id) => {
      const sessions = state.sessions.filter((existing) => existing.id !== id);
      if (sessions.length === state.sessions.length) {
        return;
      }
      state = {
        ...state,
        sessions,
        activeSessionId: state.activeSessionId === id ? null : state.activeSessionId,
      };
      schedulePersist();
    },

    setActive: (id) => {
      if (state.activeSessionId === id || !state.sessions.some((existing) => existing.id === id)) {
        return;
      }
      state = { ...state, activeSessionId: id };
      schedulePersist();
    },

    reorder: (ids) => {
      const byId = new Map(state.sessions.map((session) => [session.id, session]));
      const reordered: Session[] = [];
      for (const id of ids) {
        const session = byId.get(id);
        if (session !== undefined) {
          reordered.push(session);
          byId.delete(id);
        }
      }
      for (const session of state.sessions) {
        if (byId.has(session.id)) {
          reordered.push(session);
        }
      }
      state = { ...state, sessions: reordered };
      schedulePersist();
    },

    flush: () => writeDebouncer.flush(),
  };
}
