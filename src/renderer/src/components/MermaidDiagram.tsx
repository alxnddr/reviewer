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

// The renderer's only raw-markup insertion: mermaid's own SVG, DOMPurify-sanitized under securityLevel "strict";
// MERMAID_CONFIG.secure stops a %%{init}%% directive loosening it. Re-check both on any major mermaid upgrade.
let loading: Promise<Mermaid> | null = null;

function loadMermaid(): Promise<Mermaid> {
  // Only import("mermaid"): a static import puts the largest dependency in the entry chunk.
  loading ??= import("mermaid").then(
    ({ default: mermaid }) => mermaid,
    (error: unknown) => {
      // A failed chunk load clears the slot so a later diagram retries.
      loading = null;
      throw error;
    },
  );
  return loading;
}

// initialize resets mermaid's config, so run it once per theme, read off <html> at draw time.
let themedFor: string | null = null;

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

// A counter, not useId: mermaid puts the id in a #selector, where ":r1:" is a SyntaxError.
let renders = 0;

const drawnDiagrams = createDrawnDiagrams();

async function drawDiagram(source: string): Promise<DiagramOutcome> {
  try {
    const mermaid = await loadMermaid();
    themeMermaid(mermaid);
    renders += 1;
    const { svg } = await mermaid.render(`mermaid-diagram-${renders}`, source);
    const outcome = renderedOutcome(svg);
    drawnDiagrams.remember(appliedThemeId(), source, outcome);
    return outcome;
  } catch (error) {
    return failedOutcome(error);
  }
}

type MermaidDiagramProps = {
  source: string;
  fence: ReactElement;
};

export function MermaidDiagram({ source, fence }: MermaidDiagramProps): ReactElement {
  const [drawn, setDrawn] = useState<{ source: string; outcome: DiagramOutcome } | null>(() => {
    const outcome = drawnDiagrams.recall(appliedThemeId(), source);
    return outcome === null ? null : { source, outcome };
  });
  const theme = useSettingsStore((state) => state.resolved.theme);
  const plan = planDiagram(source);
  const refused = plan.kind === "refuse";

  useEffect(() => {
    let live = !refused;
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

  const drawnHere = drawn?.source === source ? drawn.outcome : null;
  const outcome: DiagramOutcome | null =
    plan.kind === "refuse" ? { kind: "failed", reason: plan.reason } : drawnHere;
  const svg = outcome?.kind === "drawn" ? outcome.svg : null;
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

function MermaidSvg({ svg, className }: { svg: string; className: string }): ReactElement {
  return <span className={className} dangerouslySetInnerHTML={{ __html: svg }} />;
}
