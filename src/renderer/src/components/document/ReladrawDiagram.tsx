import { useMemo, useSyncExternalStore, type ReactElement } from "react";
import {
  drawReladraw,
  RELADRAW_TOKENS,
  reladrawTheme,
  type ReladrawLibrary,
} from "../../../../shared/reladraw";
import { DiagramFrame } from "@/components/DiagramViewer";
import { appliedDark, readPalette } from "@/lib/apply-settings";
import { svgSize } from "@/lib/diagram-view";
import { createDrawnDiagrams, type DiagramOutcome } from "@/lib/mermaid";
import { svgDataUrl } from "@/lib/reladraw";
import { useSettingsStore } from "@/stores/settings";

type Load =
  | { phase: "idle" }
  | { phase: "loading" }
  | { phase: "loaded"; library: ReladrawLibrary }
  | { phase: "failed" };

let load: Load = { phase: "idle" };
const listeners = new Set<() => void>();

function settle(next: Load): void {
  load = next;
  for (const listener of listeners) {
    listener();
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (load.phase === "idle" || load.phase === "failed") {
    settle({ phase: "loading" });
    import("reladraw").then(
      (library) => settle({ phase: "loaded", library }),
      () => settle({ phase: "failed" }),
    );
  }
  return () => {
    listeners.delete(listener);
  };
}

const readLoad = (): Load => load;

const drawnDiagrams = createDrawnDiagrams();

function drawFor(library: ReladrawLibrary, source: string, themeId: string): DiagramOutcome {
  const recalled = drawnDiagrams.recall(themeId, source);
  if (recalled !== null) {
    return recalled;
  }
  const base = library.THEMES[appliedDark() ? "dark" : "light"];
  const drawing = drawReladraw(
    library,
    source,
    base === undefined ? {} : { theme: reladrawTheme(readPalette(RELADRAW_TOKENS), base) },
  );
  const outcome: DiagramOutcome = drawing.ok
    ? { kind: "drawn", svg: drawing.svg }
    : {
        kind: "failed",
        reason:
          drawing.line === null ? drawing.message : `Line ${drawing.line}: ${drawing.message}`,
      };
  drawnDiagrams.remember(themeId, source, outcome);
  return outcome;
}

type ReladrawDiagramProps = {
  source: string;
  fence: ReactElement;
};

export function ReladrawDiagram({ source, fence }: ReladrawDiagramProps): ReactElement {
  const current = useSyncExternalStore(subscribe, readLoad);
  const theme = useSettingsStore((state) => state.resolved.theme);
  const library = current.phase === "loaded" ? current.library : null;
  const outcome = useMemo(
    () => (library === null ? null : drawFor(library, source, theme)),
    [library, source, theme],
  );
  const image = useMemo(
    () =>
      outcome?.kind === "drawn"
        ? { src: svgDataUrl(outcome.svg), size: svgSize(outcome.svg) }
        : null,
    [outcome],
  );

  if (current.phase === "failed" || outcome?.kind === "failed") {
    return (
      <div className="space-y-1">
        {fence}
        <p className="text-sm break-words text-text-muted">
          <span className="text-warning">Diagram not drawn.</span>{" "}
          {outcome?.kind === "failed" ? outcome.reason : "The diagram library could not be loaded."}
        </p>
      </div>
    );
  }
  // Drawn as an <img data:> URL, never inserted: an SVG image runs no script and follows no link.
  if (image === null) {
    return fence;
  }
  if (image.size === null) {
    return (
      <div className="overflow-x-auto">
        <img src={image.src} alt="Diagram" className="max-w-none" draggable={false} />
      </div>
    );
  }
  return (
    <DiagramFrame natural={image.size}>
      <img
        src={image.src}
        alt="Diagram"
        width={image.size.width}
        height={image.size.height}
        className="block size-full"
        draggable={false}
      />
    </DiagramFrame>
  );
}
