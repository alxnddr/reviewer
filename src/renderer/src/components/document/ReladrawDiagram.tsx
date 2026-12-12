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

// A ```` ```reladraw ```` fence in the document tier, drawn. `Markdown` hands over the fence's
// source and the fence itself, and this shows the picture once there is one and the fence at every
// other moment — while the library loads, and for good when the source does not draw, with the
// line reladraw named. The shape is `MermaidDiagram`'s, for its reasons: a typo looks like a typo,
// and no path ends in an empty box.
//
// ── An image, not markup ────────────────────────────────────────────────────────────────
// The SVG is drawn as `<img src="data:image/svg+xml;base64,…">` (`lib/reladraw.ts`'s
// `svgDataUrl`), never inserted. An SVG loaded as an image is a picture and nothing more: it runs
// no script, loads no external resource and follows no link — a box's `url:` that reladraw writes
// as an `<a>` is inert here by construction — and the window's CSP already admits `img-src data:`.
// Inserting it (as mermaid's must be, because mermaid's text has to be measured in the live DOM)
// would have made this the renderer's second raw-markup site, argued for by a sanitizer that
// reladraw does not run; `MermaidDiagram.test.ts` holds `dangerouslySetInnerHTML` to the one file.
//
// The cost of an image is that it cannot see the page's web fonts. reladraw measures text as
// monospace and writes a stack of installed faces into the SVG (`shared/reladraw.ts` says why the
// app measures exactly as the gate does), so the picture is set in Menlo, not Geist Mono.
//
// ── Loading, and the page's height ──────────────────────────────────────────────────────
// `import("reladraw")` and nothing else, in this file and nowhere else in `src/`
// (`ReladrawDiagram.test.ts` holds it; `scripts/check-bundle.mjs` holds the build): a review with
// no reladraw fence never fetches the chunk. Once the chunk is in, a draw is **synchronous** —
// reladraw is pure layout, no DOM — so every diagram after the first is drawn in the render that
// mounts it, and its box is sized from the size reladraw wrote on the SVG (`DiagramFrame`: fitted
// to the column by CSS, never scaled up, held under a height cap) before the image decodes. The
// page is its final height at mount, which the overview's scroll return needs (`lib/scroll.ts`);
// only the window's very first reladraw fence is its source for the beat the chunk takes.
// Drawings are also remembered by theme and source (`createDrawnDiagrams`), so a remount does not
// solve the layout again. The picture zooms and pans in its box and in the full-window view a
// double-click opens (`DiagramViewer.tsx`); either way the image is laid out at each zoom rather
// than magnified, so it stays sharp.
//
// The loader is module state read through `useSyncExternalStore`, not component state: a figure
// holds no state of its own (`figures.test.ts`), and the library is the window's, not a fence's.
//
// ── Theme ───────────────────────────────────────────────────────────────────────────────
// The resolved theme is a dependency of the drawing, so a theme switch redraws every mounted
// diagram in the new palette (`lib/reladraw.ts`'s `reladrawTheme` over `readPalette`), the way
// `MermaidDiagram` re-`initialize`s.

/** The library's load, as one snapshot per phase so `useSyncExternalStore` sees a stable value. A
 * failed load is retried by the next fence that subscribes — the chunk is a local file, and a
 * failure is a transient read, not a verdict. */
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

/** Every diagram this window has drawn, by theme and source — see the header. */
const drawnDiagrams = createDrawnDiagrams();

/** The drawing for `source` under `themeId` — the resolved theme, which the settings store has
 * already applied to <html> by the time a component reads it, so the palette read off the document
 * is that theme's: recalled, or drawn and remembered. Never throws (`drawReladraw` does not). */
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
  /** The fence's text. Source, never markup. */
  source: string;
  /** The fence as `Markdown` would have rendered it, shown whenever there is no picture. */
  fence: ReactElement;
};

export function ReladrawDiagram({ source, fence }: ReladrawDiagramProps): ReactElement {
  const current = useSyncExternalStore(subscribe, readLoad);
  // The drawing's key and the cause of a redraw: by the time it changes, `applySettings` has put
  // the new theme on <html>, which is where `drawFor` reads the palette.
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
  if (image === null) {
    return fence;
  }
  // A root with no plain size (a later reladraw) cannot be fitted or zoomed by arithmetic; it is
  // drawn as the browser sizes an image, scrolling sideways like the fence it replaces.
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
