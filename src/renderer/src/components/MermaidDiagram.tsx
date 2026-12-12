import { useEffect, useMemo, useState, type ReactElement } from "react";
import type { Mermaid } from "mermaid";
import { DiagramFrame } from "@/components/DiagramViewer";
import { appliedDark, appliedThemeId, readPalette } from "@/lib/apply-settings";
import { svgSize } from "@/lib/diagram-view";
import {
  createDrawnDiagrams,
  DIAGRAM_TOKENS,
  failedOutcome,
  planDiagram,
  renderedOutcome,
  themedMermaidConfig,
  type DiagramOutcome,
} from "@/lib/mermaid";
import { useSettingsStore } from "@/stores/settings";

// A ```mermaid fence, drawn. `Markdown` hands over the fence's text and the fence itself —
// the very `<pre>` it would otherwise have rendered — and this shows the diagram once there
// is one, and the fence at every other moment: while the library loads, and for good when
// the text does not parse. So an author's typo looks like a typo (the source, plus one line
// saying what mermaid objected to), a slow chunk looks like a code block for a beat instead
// of a hole the prose jumps around, and no path through here ends in an empty box.
//
// ── The raw-markup site ─────────────────────────────────────────────────────────────────
// The `dangerouslySetInnerHTML` below (in `MermaidSvg`) is the only place in the renderer where
// markup derived from **artifact-authored text** is inserted as markup. (`FileTypeIcon.tsx` sets
// `innerHTML` too, but to a build-time constant out of `@pierre/trees`; nothing a review says
// can reach it.) Everything else an artifact carries goes through react-markdown as React
// elements — a reladraw diagram's SVG included, which `document/ReladrawDiagram.tsx` draws as an
// `<img>` from a `data:` URL precisely so that it is not a second site of this kind — and
// `Markdown.tsx` deliberately has no `rehype-raw` — this component must not
// become that escape hatch by another door, which is why it accepts a mermaid *source* and
// never markup, and why `MermaidDiagram.test.ts` asserts the attribute appears in this file
// and no other.
//
// What an attacker controls is the diagram text, in a `.reviewer.json` written by whatever
// agent produced the review. What makes inserting the result safe:
//
//   1. The string inserted is never the author's. It is the SVG mermaid serialized from its
//      own layout, and under `securityLevel: "strict"` mermaid passes that serialization
//      through DOMPurify before returning it (`mermaidAPI.render`: the `sanitize` call is
//      skipped only for `loose` and `sandbox`). Strict also encodes HTML in labels and
//      disables click bindings.
//   2. The diagram cannot argue its way out of strict. A first line of
//      `%%{init: {"securityLevel": "loose"}}%%` is a *directive* — mermaid lets a diagram
//      reconfigure its renderer from inside its own text — and that is the override attack:
//      without a guard, (1) is a default the attacker's text is free to change.
//      `MERMAID_CONFIG.secure` (`lib/mermaid.ts`) names the keys a directive may not set, and
//      `securityLevel` is among them. `themeVariables` is *not* securable and has been used
//      to inject CSS; mermaid's directive sanitizer holds each value to
//      `[\d "#%(),.;A-Za-z]` and brace-balances `themeCSS`, and what CSS does get through is
//      scoped under the diagram's own id.
//   3. `bindFunctions` — the second half of mermaid's render result, which wires click
//      handlers onto the inserted nodes — is never called. Strict already leaves it with
//      nothing to bind; not calling it means a regression there has nowhere to land.
//   4. Underneath all of it, the window's CSP (`src/renderer/index.html`) is
//      `script-src 'self'`: an inline handler or a `javascript:` URL that survived 1–3 would
//      still not execute. `style-src 'unsafe-inline'` is what lets the SVG's own `<style>`
//      block apply, so styling is the residual surface, not script.
//
// If you upgrade mermaid across a major version, re-read `mermaidAPI.render`'s sanitize
// branch and the default `secure` list before trusting (1) and (2) again.
//
// The full-window view a double-click opens (`DiagramViewer.tsx`) shows the same drawing through
// the same `MermaidSvg`, the same string — it is this site rendered twice while the view is open,
// not a second one. Serializing the SVG to an `<img>` data URL for the view (reladraw's way) was
// the alternative and was refused: mermaid writes its labels as HTML inside `<foreignObject>` and
// sets them in the page's own font, which an image cannot load, so the view would have shown a
// diagram whose labels overflow their boxes in a fallback face.
//
// ── Size ────────────────────────────────────────────────────────────────────────────────
// Drawn into `DiagramFrame`, at the size its viewBox states (`svgSize`): fitted to the column by
// CSS, never scaled up, held under a height cap, and its final height in the render that mounts
// it — which, with `createDrawnDiagrams`' recall below, is what the overview's scroll return
// stands on. Mermaid's own `max-width` style on the root is overridden so a zoom, in the column or
// the full view, can draw it larger than natural size.
//
// ── Loading ─────────────────────────────────────────────────────────────────────────────
// `import("mermaid")` and nothing else: the library is the largest dependency in the
// renderer, and a review with no diagram in it must never fetch the chunk. There is no DOM in
// the test environment to watch a network request in, so the rule is asserted against the
// source instead (`MermaidDiagram.test.ts`): this is the only `import(` of it in `src/`, and
// every other mention is an `import type`, which `verbatimModuleSyntax` erases. That holds
// the source; `scripts/check-bundle.mjs` holds the built renderer to the same rule, where a
// bundler setting could break it without a line of `src/` changing.
//
// ── Theme ───────────────────────────────────────────────────────────────────────────────
// Mermaid bakes a diagram's colours into the SVG's own `<style>` when it renders, so a theme
// switch cannot restyle a drawn diagram — it has to be drawn again, under a mermaid that has
// been told the new palette. Two ways to tell it, and the other one was rejected: a
// per-render config means prepending an `%%{init}%%` directive to the author's text, which
// sends the app's own colours through the directive sanitizer, moves every line number in a
// parse error down by one, and makes the string rendered no longer the string in the
// artifact. So mermaid is re-`initialize`d — once per theme, not per diagram (`themeMermaid`)
// — and each mounted diagram redraws because the resolved theme is a dependency of its effect.
// `lib/mermaid.ts`'s Theme block is what the palette is mapped to and why.

/** The library, loaded — once per app. A failed load clears the slot so a later diagram tries
 * again (the chunk is a local file; a failure is a transient read, not a verdict). Not
 * initialized here: `themeMermaid` does that, because what it is initialized *with* depends
 * on the theme in force when a diagram is about to be drawn, not when the chunk arrived. */
let loading: Promise<Mermaid> | null = null;

function loadMermaid(): Promise<Mermaid> {
  loading ??= import("mermaid").then(
    ({ default: mermaid }) => mermaid,
    (error: unknown) => {
      loading = null;
      throw error;
    },
  );
  return loading;
}

/** The `data-theme` mermaid was last initialized under; null until the first diagram. */
let themedFor: string | null = null;

/** Initializes mermaid for the theme the document is wearing, if it is not already — once
 * per theme, not per diagram: `initialize` resets mermaid's site config, and ten diagrams in
 * an overview would otherwise be ten resets racing ten renders. Always with the whole
 * hardened config (`themedMermaidConfig` spreads `MERMAID_CONFIG`), since that reset is total.
 *
 * Keyed on what <html> says *now* rather than on the theme the calling effect was started
 * for. The two differ when the reader switches theme while the chunk is still loading, and
 * then the document is the one that is right: the colours are read off it in the same
 * breath, so the key and the palette cannot disagree, and the stale caller's result is
 * discarded by its own effect's cleanup either way. */
function themeMermaid(mermaid: Mermaid): void {
  const theme = appliedThemeId();
  if (theme === themedFor) {
    return;
  }
  mermaid.initialize(
    themedMermaidConfig({
      dark: appliedDark(),
      colors: readPalette(DIAGRAM_TOKENS),
      fontFamily: getComputedStyle(document.body).fontFamily,
    }),
  );
  themedFor = theme;
}

/** Mermaid wants a DOM id per render and uses it in a `#id` selector of its own — so it is a
 * counter and not React's `useId`, whose `:r1:` is a `SyntaxError` there. The same trap
 * `dom-ids.test.ts` exists for, met from the other side. */
let renders = 0;

/** Every diagram this window has drawn, by theme and source (`lib/mermaid.ts` says why it
 * exists: a remounted fence must be its diagram in the first render, or the overview changes
 * height under a reader who was just put back where they left). */
const drawnDiagrams = createDrawnDiagrams();

/** Never rejects: every way this can go wrong — the chunk, the parse, the layout — comes
 * back as the `failed` arm, because the caller is a mount effect and a rejection there is
 * an unhandled one. Concurrent calls are safe; mermaid queues its renders internally. */
async function drawDiagram(source: string): Promise<DiagramOutcome> {
  try {
    const mermaid = await loadMermaid();
    themeMermaid(mermaid);
    renders += 1;
    const { svg } = await mermaid.render(`mermaid-diagram-${renders}`, source);
    const outcome = renderedOutcome(svg);
    // Under the theme mermaid was just initialized for, which is the one baked into `svg`.
    drawnDiagrams.remember(appliedThemeId(), source, outcome);
    return outcome;
  } catch (error) {
    return failedOutcome(error);
  }
}

type MermaidDiagramProps = {
  /** The fence's text. Source, never markup — see the header. */
  source: string;
  /** The fence as `Markdown` would have rendered it, shown whenever there is no diagram. Taken
   * as an element rather than rebuilt here so the fallback *is* the app's code block and
   * cannot drift into a second rendering of one. */
  fence: ReactElement;
};

export function MermaidDiagram({ source, fence }: MermaidDiagramProps): ReactElement {
  // Held with the source it was drawn from, so a result that arrives for text the prose no
  // longer contains is simply not this diagram's — no reset effect, no flash of the old one.
  //
  // Seeded from `drawnDiagrams`: a fence this window has already drawn mounts as its diagram,
  // at its final height, instead of as its fence for a few frames first.
  const [drawn, setDrawn] = useState<{ source: string; outcome: DiagramOutcome } | null>(() => {
    const outcome = drawnDiagrams.recall(appliedThemeId(), source);
    return outcome === null ? null : { source, outcome };
  });
  // Read for the redraw it causes, not for its value: by the time this changes,
  // `applySettings` has already put the new theme on <html> (the store applies, then sets),
  // and `themeMermaid` reads the palette from there. Deliberately *not* part of `drawn`'s key
  // the way `source` is — across a theme switch the old drawing stays up until the new one
  // lands, because the alternative is every diagram collapsing to its fence for a beat and
  // the prose under it jumping twice. A frame of last theme's colours is the smaller lie.
  const theme = useSettingsStore((state) => state.resolved.theme);
  const plan = planDiagram(source);
  const refused = plan.kind === "refuse";

  useEffect(() => {
    // A refused source never reaches the library — not even to load it.
    let live = !refused;
    // One already drawn under the theme in force is not drawn again: on a mount it is on
    // screen from the first render (the seed above), and the functional update hands back the
    // same object, so nothing re-renders. The write matters on a switch *back* to a theme
    // this fence has been drawn in, where `drawn` still holds the other theme's colours.
    const recalled = live ? drawnDiagrams.recall(appliedThemeId(), source) : null;
    if (recalled !== null) {
      live = false;
      setDrawn((current) =>
        current?.source === source && current.outcome === recalled
          ? current
          : { source, outcome: recalled },
      );
    }
    if (live) {
      void drawDiagram(source).then((outcome) => {
        if (live) {
          setDrawn({ source, outcome });
        }
      });
    }
    return () => {
      live = false;
    };
  }, [source, theme, refused]);

  const outcome: DiagramOutcome | null =
    plan.kind === "refuse"
      ? { kind: "failed", reason: plan.reason }
      : drawn?.source === source
        ? drawn.outcome
        : null;
  const svg = outcome?.kind === "drawn" ? outcome.svg : null;
  // Kept by the string, so the frame's viewer sees one size object for one drawing.
  const natural = useMemo(() => (svg === null ? null : svgSize(svg)), [svg]);

  if (outcome === null) {
    return fence;
  }
  if (outcome.kind === "failed") {
    return (
      <div className="space-y-1">
        {fence}
        <p className="text-sm break-words text-text-muted">
          <span className="text-warning">Diagram not drawn.</span> {outcome.reason}
        </p>
      </div>
    );
  }
  if (natural === null) {
    // A root with no size to read (no viewBox) cannot be fitted by arithmetic: it scrolls
    // sideways like the fence it replaces, sizing itself (`width: 100%` up to its `max-width`).
    return (
      <div className="overflow-x-auto">
        <MermaidSvg svg={outcome.svg} className="block" />
      </div>
    );
  }
  return (
    <DiagramFrame natural={natural}>
      <MermaidSvg
        svg={outcome.svg}
        className="block size-full [&>svg]:block [&>svg]:size-full [&>svg]:max-w-none!"
      />
    </DiagramFrame>
  );
}

/** A drawn mermaid SVG, inserted. Its own component so the inline figure and the viewer insert
 * through one site — the header's — and never two. */
function MermaidSvg({ svg, className }: { svg: string; className: string }): ReactElement {
  return (
    <span
      className={className}
      // The one sanctioned raw-markup insertion in the renderer — the header says why.
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  );
}
