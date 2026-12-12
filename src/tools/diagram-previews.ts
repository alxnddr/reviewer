import * as z from "zod";
import { diagramFences } from "../shared/diagrams";
import { parseDocument } from "../shared/document";
import {
  checkReladraw,
  drawReladraw,
  reladrawTheme,
  type ReladrawLibrary,
  type ReladrawToken,
} from "../shared/reladraw";
import {
  describeProblem,
  describeWarning,
  type DocumentSite,
  type ValidationProblem,
  type ValidationWarning,
} from "./review-validator";

// `rvw emit --diagrams <dir>`: every reladraw diagram in a draft, drawn as the app will draw it,
// so the author can look before the reader does. The gate says whether a diagram draws and what
// reladraw finds wrong with it; neither says whether it reads — a box that is correct and
// cramped, a label that lands where it was not meant, a colour that vanishes on the dark theme —
// and an agent iterating on a draft has no window to see one in. This writes each as an SVG file
// the agent can open, in the default light and dark palettes, beside the findings for it.
//
// Pure, like the rest of `src/tools/`: the library is handed in (`shared/reladraw.ts`'s posture),
// and what comes back is the files' names and contents and the lines to print; `cli/commands/
// emit.ts` owns the directory and the writes.
//
// **Read from the draft, not the artifact.** The previews are wanted most when the gate refuses,
// so they cannot wait for the parse that refusal means did not finish: the overview's body and
// each layer's description are read off the draft as loosely as possible — a string where a
// string is, nothing where it is not — and layer ordinals are counted the way `walkLayerInputs`
// counts them, so `layer-2.1` here is `layer 2.1` in the gate's own lines. A field that does not
// parse as a document has no fences to show (the gate has said why).
//
// **Named by field and index**: `overview.1`, `layer-2.1.3` — the third fence in layer 2.1's
// description — and then `.light.svg` / `.dark.svg`. Stable across runs, so an agent re-running
// after an edit reopens the same files. Only reladraw is drawn: mermaid needs a DOM to lay out,
// which `rvw` does not have and will not grow (`cli/diagrams.ts`).

/** The appearances a preview is drawn in. */
export const PREVIEW_APPEARANCES = ["light", "dark"] as const;
export type PreviewAppearance = (typeof PREVIEW_APPEARANCES)[number];

/** The app's default theme of each appearance (`pierre-light`, `pierre-dark` in
 * `design/globals.css`), as the `#rrggbb` the window's `readPalette` resolves each token to.
 * Written out rather than read from the stylesheet because `rvw` ships without it;
 * `diagram-previews.test.ts` converts the stylesheet's `oklch()` values and holds these to them,
 * so a palette edit fails a test instead of drifting the previews off the app. */
export const PREVIEW_PALETTES: Record<PreviewAppearance, Record<ReladrawToken, string>> = {
  light: {
    background: "#fafafa",
    foreground: "#353535",
    secondary: "#f5f5f5",
    border: "#e2e2e2",
    "border-strong": "#cbcbcb",
    "text-muted": "#6f6f6f",
    primary: "#006fd2",
    "primary-foreground": "#f7faff",
    warning: "#976500",
  },
  dark: {
    background: "#141414",
    foreground: "#d9d9d9",
    secondary: "#181818",
    border: "#252525",
    "border-strong": "#383838",
    "text-muted": "#919191",
    primary: "#66a5e8",
    "primary-foreground": "#06101c",
    warning: "#c59755",
  },
};

/** One diagram's preview: where it is, the files drawn for it, and what the gate says about it —
 * its findings as the warnings a clean emit prints, or the problem that refuses it. */
export type DiagramPreview = {
  /** `overview.1`, `layer-2.1.3` — the stem of its files. */
  readonly name: string;
  readonly site: DocumentSite;
  /** Where the fence opens, 1-based within the field's string. */
  readonly line: number;
  readonly column: number;
  /** File name → SVG, one per appearance; empty when the diagram does not draw. */
  readonly files: ReadonlyArray<{ readonly file: string; readonly svg: string }>;
  readonly warnings: readonly ValidationWarning[];
  readonly problem: ValidationProblem | null;
};

/** A layer as read for its prose alone: a description if it is a string, children if they are a
 * list. Everything else about a layer is the gate's to judge. */
const LayerProse = z.object({
  description: z.string().optional().catch(undefined),
  children: z.array(z.unknown()).optional().catch(undefined),
});

const OverviewProse = z.object({ body: z.string() });

/** The draft's prose fields, in the gate's order and with its sites. */
function proseFields(
  overview: unknown,
  layers: unknown,
): Array<{ site: DocumentSite; stem: string; text: string }> {
  const fields: Array<{ site: DocumentSite; stem: string; text: string }> = [];
  const body = OverviewProse.safeParse(overview);
  if (body.success) {
    fields.push({ site: { at: "overview" }, stem: "overview", text: body.data.body });
  }
  const visit = (siblings: unknown, prefix: string): void => {
    if (!Array.isArray(siblings)) {
      return;
    }
    for (const [index, entry] of siblings.entries()) {
      const ordinal = prefix === "" ? String(index + 1) : `${prefix}.${index + 1}`;
      const layer = LayerProse.safeParse(entry);
      if (!layer.success) {
        continue;
      }
      if (layer.data.description !== undefined) {
        fields.push({
          site: { at: "layer", layer: ordinal },
          stem: `layer-${ordinal}`,
          text: layer.data.description,
        });
      }
      visit(layer.data.children, ordinal);
    }
  };
  visit(layers, "");
  return fields;
}

/** Every reladraw fence in the draft's prose, drawn in each appearance over reladraw's own theme
 * of it (`base`), with the gate's verdict on it. */
export function diagramPreviews(
  library: ReladrawLibrary,
  draft: { overview: unknown; layers: unknown },
): DiagramPreview[] {
  const previews: DiagramPreview[] = [];
  for (const { site, stem, text } of proseFields(draft.overview, draft.layers)) {
    const parsed = parseDocument(text);
    if (!parsed.ok) {
      continue;
    }
    const fences = diagramFences(parsed.tree).filter((fence) => fence.language === "reladraw");
    for (const [index, fence] of fences.entries()) {
      const name = `${stem}.${index + 1}`;
      const check = checkReladraw(library, fence.source);
      if (!check.ok) {
        previews.push({
          name,
          site,
          line: fence.line,
          column: fence.column,
          files: [],
          warnings: [],
          problem: {
            kind: "diagramInvalid",
            site,
            line: check.line === null ? fence.line : fence.line + check.line,
            column: fence.column,
            language: "reladraw",
            message: check.message,
          },
        });
        continue;
      }
      const files: Array<{ file: string; svg: string }> = [];
      for (const appearance of PREVIEW_APPEARANCES) {
        // As the window draws it (`ReladrawDiagram.tsx`): over reladraw's theme of the same
        // appearance, or in reladraw's own default if a later version renamed it.
        const base = library.THEMES[appearance];
        const drawing = drawReladraw(
          library,
          fence.source,
          base === undefined ? {} : { theme: reladrawTheme(PREVIEW_PALETTES[appearance], base) },
        );
        if (drawing.ok) {
          files.push({ file: `${name}.${appearance}.svg`, svg: drawing.svg });
        }
      }
      previews.push({
        name,
        site,
        line: fence.line,
        column: fence.column,
        files,
        warnings: check.findings.map((finding) => ({
          kind: "diagramFinding",
          site,
          line: fence.line + finding.line,
          column: fence.column,
          language: "reladraw",
          finding,
        })),
        problem: null,
      });
    }
  }
  return previews;
}

/** What `--json` reports for one preview: as `DiagramPreview`, with its files as the paths
 * written rather than their contents. */
export type DiagramPreviewReport = Omit<DiagramPreview, "files"> & { readonly files: string[] };

/** The previews as text: a heading, then each diagram with its files, and under it every finding
 * or the problem — the sentences the gate prints, so one fix reads the same in both places.
 *
 * `saidElsewhere` is the sentences the rest of the run's report prints anyway — a clean emit's
 * `warning:` lines, a refusal's problem list — and a preview only counts those rather than saying
 * them again: an agent reading one finding twice, under its preview and as a warning, reads two
 * findings. What the report does *not* print stays here, which on a refused draft is every
 * finding (warnings are withheld until the draft is clean) and a problem the gate never reached. */
export function previewLines(
  previews: readonly DiagramPreviewReport[],
  dir: string,
  saidElsewhere: ReadonlySet<string> = new Set(),
): string[] {
  if (previews.length === 0) {
    return [`diagram previews: no reladraw diagram in the draft — nothing written to ${dir}`];
  }
  // The heading says what reached the disk, not what was asked for: a draft whose one diagram
  // does not draw writes nothing, and "written to" over an empty directory sent an agent looking
  // for files that were never there.
  const drawn = previews.filter((preview) => preview.problem === null).length;
  const lines = [
    drawn === previews.length
      ? `diagram previews: ${previews.length} reladraw diagram(s), written to ${dir}`
      : drawn === 0
        ? `diagram previews: ${previews.length} reladraw diagram(s), none drawn — nothing written to ${dir}`
        : `diagram previews: ${previews.length} reladraw diagram(s), ${drawn} drawn and written to ${dir}`,
  ];
  for (const preview of previews) {
    if (preview.problem !== null) {
      const sentence = describeProblem(preview.problem);
      if (saidElsewhere.has(sentence)) {
        lines.push(`  ${preview.name}: not drawn — among the problems`);
      } else {
        lines.push(`  ${preview.name}: not drawn`, `    - ${sentence}`);
      }
      continue;
    }
    const sentences = preview.warnings.map((warning) => describeWarning(warning));
    const unsaid = sentences.filter((sentence) => !saidElsewhere.has(sentence));
    const said = sentences.length - unsaid.length;
    const count =
      sentences.length === 0
        ? "no findings"
        : said === 0
          ? `${sentences.length} finding(s)`
          : said === sentences.length
            ? `${sentences.length} finding(s), among the warnings`
            : `${sentences.length} finding(s), ${said} among the warnings`;
    lines.push(`  ${preview.name}: ${preview.files.join(", ")} — ${count}`);
    for (const sentence of unsaid) {
      lines.push(`    - ${sentence}`);
    }
  }
  return lines;
}
