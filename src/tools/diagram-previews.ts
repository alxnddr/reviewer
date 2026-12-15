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
import { describeProblem, describeWarning } from "./review-problem-text";
import type { DocumentSite, ValidationProblem, ValidationWarning } from "./review-problems";

export const PREVIEW_APPEARANCES = ["light", "dark"] as const;
export type PreviewAppearance = (typeof PREVIEW_APPEARANCES)[number];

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

type DiagramPreview = {
  readonly name: string;
  readonly site: DocumentSite;
  readonly line: number;
  readonly column: number;
  readonly files: ReadonlyArray<{ readonly file: string; readonly svg: string }>;
  readonly warnings: readonly ValidationWarning[];
  readonly problem: ValidationProblem | null;
};

const LayerProse = z.object({
  description: z.string().optional().catch(undefined),
  children: z.array(z.unknown()).optional().catch(undefined),
});

const OverviewProse = z.object({ body: z.string() });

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
    // Only reladraw: mermaid needs a DOM to lay out.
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

export type DiagramPreviewReport = Omit<DiagramPreview, "files"> & { readonly files: string[] };

export function previewLines(
  previews: readonly DiagramPreviewReport[],
  dir: string,
  saidElsewhere: ReadonlySet<string> = new Set(),
): string[] {
  if (previews.length === 0) {
    return [`diagram previews: no reladraw diagram in the draft — nothing written to ${dir}`];
  }
  const drawn = previews.filter((preview) => preview.problem === null).length;
  return [
    previewHeadline(previews.length, drawn, dir),
    ...previews.flatMap((preview) => previewEntry(preview, saidElsewhere)),
  ];
}

function previewHeadline(total: number, drawn: number, dir: string): string {
  const diagrams = `diagram previews: ${total} reladraw diagram(s)`;
  if (drawn === total) {
    return `${diagrams}, written to ${dir}`;
  }
  return drawn === 0
    ? `${diagrams}, none drawn — nothing written to ${dir}`
    : `${diagrams}, ${drawn} drawn and written to ${dir}`;
}

function previewEntry(preview: DiagramPreviewReport, saidElsewhere: ReadonlySet<string>): string[] {
  if (preview.problem !== null) {
    const sentence = describeProblem(preview.problem);
    return saidElsewhere.has(sentence)
      ? [`  ${preview.name}: not drawn — among the problems`]
      : [`  ${preview.name}: not drawn`, `    - ${sentence}`];
  }
  const sentences = preview.warnings.map((warning) => describeWarning(warning));
  const unsaid = sentences.filter((sentence) => !saidElsewhere.has(sentence));
  const count = findingCount(sentences.length, sentences.length - unsaid.length);
  return [
    `  ${preview.name}: ${preview.files.join(", ")} — ${count}`,
    ...unsaid.map((sentence) => `    - ${sentence}`),
  ];
}

function findingCount(total: number, said: number): string {
  if (total === 0) {
    return "no findings";
  }
  if (said === 0) {
    return `${total} finding(s)`;
  }
  return said === total
    ? `${total} finding(s), among the warnings`
    : `${total} finding(s), ${said} among the warnings`;
}
