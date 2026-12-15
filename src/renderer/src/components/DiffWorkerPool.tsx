import { useEffect, useRef, type ReactElement, type ReactNode } from "react";
import { WorkerPoolContextProvider, useWorkerPool } from "@pierre/diffs/react";
import HighlightWorker from "@pierre/diffs/worker/worker.js?worker";
import {
  activeDiffThemePair,
  CORE_HIGHLIGHT_LANGUAGES,
  DEFAULT_DIFF_THEME,
  HIGHLIGHT_ENGINE,
  warmHighlighter,
} from "@/lib/diff/highlight-warmup";
import { useSettingsStore } from "@/stores/settings";

// Pierre defaults to 8 workers, each initialised with the full theme and grammar payload.
const MAX_POOL_SIZE = 4;

function DiffThemeSync(): null {
  const pool = useWorkerPool();
  const selection = useSettingsStore((state) => state.resolved.theme);
  const applied = useRef<string | null>(null);
  // The pool owns the theme globally; a per-CodeView theme is ignored once a pool exists.
  useEffect(() => {
    if (pool === undefined) {
      return;
    }
    const pair = activeDiffThemePair(selection);
    const key = `${pair.light}|${pair.dark}`;
    if (applied.current === key) {
      return;
    }
    applied.current = key;
    void pool.setRenderOptions({ theme: pair });
  }, [pool, selection]);
  return null;
}

// At module load, so grammars resolve before the pool is first constructed.
warmHighlighter();

type DiffWorkerPoolProps = {
  children: ReactNode;
};

export function DiffWorkerPool({ children }: DiffWorkerPoolProps): ReactElement {
  return (
    <WorkerPoolContextProvider
      poolOptions={{
        workerFactory: () => new HighlightWorker(),
        poolSize: Math.min(navigator.hardwareConcurrency || MAX_POOL_SIZE, MAX_POOL_SIZE),
      }}
      highlighterOptions={{
        theme: DEFAULT_DIFF_THEME,
        langs: CORE_HIGHLIGHT_LANGUAGES,
        preferredHighlighter: HIGHLIGHT_ENGINE,
      }}
    >
      <DiffThemeSync />
      {children}
    </WorkerPoolContextProvider>
  );
}
