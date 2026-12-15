import { visit } from "unist-util-visit";
import type { Root } from "mdast";

export const DIAGRAM_LANGUAGES = ["mermaid", "reladraw"] as const;

export type DiagramLanguage = (typeof DIAGRAM_LANGUAGES)[number];

export const DIAGRAM_FENCES: {
  readonly [L in DiagramLanguage]: {
    readonly description: string;
    readonly example: string;
    readonly gated: boolean;
  };
} = {
  mermaid: {
    description:
      "A mermaid diagram (flowchart, sequence, state, class, …), drawn in the reader's theme. rvw parses it and refuses one that does not parse, at its line and column; it cannot lay it out, so how it looks is for the app (or another renderer) to show.",
    example:
      "```mermaid\nsequenceDiagram\n  Client->>Server: GET /stream?after=41\n  Server-->>Client: 42, 43\n```",
    gated: true,
  },
  reladraw: {
    description:
      "A reladraw diagram — boxes placed where the source says (https://reladraw.dev, 0.37; the cheat sheet below is the language on one screen). Drawn in the reader's theme: name theme colours (theme-primary, theme-fill, …), since a colour written by hand stays that colour on every theme. rvw refuses one that does not draw, at its line, and warns about what reladraw finds in the picture — lines crossing included — and about a url:, which the app draws but does not follow. rvw emit --dry-run --diagrams <dir> writes each one as SVG, light and dark, to look at.",
    example:
      '```reladraw\nnode client "Client"\nnode server "Server" right of client (gap: 12)\nedge client -> server "resume"\n```',
    gated: true,
  },
};

export function diagramLanguage(info: string | null | undefined): DiagramLanguage | null {
  const name = info?.trim().toLowerCase() ?? "";
  return DIAGRAM_LANGUAGES.find((language) => language === name) ?? null;
}

export function fenceSource(renderedText: string): string {
  return renderedText.endsWith("\n") ? renderedText.slice(0, -1) : renderedText;
}

export type DiagramFence = {
  language: DiagramLanguage;
  source: string;
  line: number;
  column: number;
};

export function diagramFences(tree: Root): DiagramFence[] {
  const fences: DiagramFence[] = [];
  visit(tree, "code", (node) => {
    const language = diagramLanguage(node.lang);
    if (language !== null) {
      fences.push({
        language,
        source: node.value,
        line: node.position?.start.line ?? 1,
        column: node.position?.start.column ?? 1,
      });
    }
  });
  return fences;
}

export type DiagramFinding =
  | { kind: "layout"; line: number; check: string; message: string }
  | { kind: "color"; line: number; key: string; value: string }
  | { kind: "link"; line: number };

export type DiagramCheck =
  | { ok: true; findings: DiagramFinding[] }
  | { ok: false; line: number | null; column?: number; message: string };

export type DiagramCheckers = {
  readonly [L in DiagramLanguage]?: (source: string) => DiagramCheck;
};

const MESSAGE_LIMIT = 200;

export function cappedMessage(message: string): string {
  return message.length > MESSAGE_LIMIT ? `${message.slice(0, MESSAGE_LIMIT - 1)}…` : message;
}
