import type { Element } from "hast";
import type { MermaidConfig } from "mermaid";
import { errorMessage } from "../../../shared/errors";
import { diagramLanguage } from "../../../shared/diagrams";
import { MERMAID_CONFIG, refuseMermaid } from "../../../shared/mermaid";
import { plainColor } from "../../../shared/palette";

export type Fence = { language: string | null; text: string };

const LANGUAGE_CLASS = "language-";

export function readFence(pre: Element | undefined): Fence | null {
  const code = pre?.children[0];
  if (pre?.children.length !== 1 || code?.type !== "element" || code.tagName !== "code") {
    return null;
  }
  const classes = code.properties["className"];
  const language =
    (Array.isArray(classes) ? classes : [])
      .map(String)
      .find((name) => name.startsWith(LANGUAGE_CLASS))
      ?.slice(LANGUAGE_CLASS.length) ?? null;
  const text = code.children.map((child) => (child.type === "text" ? child.value : "")).join("");
  return { language, text };
}

export function mermaidSource(pre: Element | undefined): string | null {
  const fence = readFence(pre);
  return diagramLanguage(fence?.language) === "mermaid" ? (fence?.text ?? null) : null;
}

export const DIAGRAM_TOKENS = [
  "background",
  "foreground",
  "secondary",
  "popover",
  "sidebar",
  "border",
  "border-strong",
  "text-muted",
] as const;

export type DiagramToken = (typeof DIAGRAM_TOKENS)[number];

export type DiagramPalette = {
  dark: boolean;
  colors: Partial<Record<DiagramToken, string>>;
  fontFamily: string;
};

const VARIABLE_TOKENS = {
  background: "background",
  primaryColor: "secondary",
  primaryTextColor: "foreground",
  primaryBorderColor: "border-strong",
  secondaryColor: "popover",
  secondaryTextColor: "foreground",
  secondaryBorderColor: "border",
  tertiaryColor: "sidebar",
  tertiaryTextColor: "foreground",
  tertiaryBorderColor: "border",
  textColor: "foreground",
  lineColor: "text-muted",
  arrowheadColor: "text-muted",
  edgeLabelBackground: "background",
  labelBackgroundColor: "background",
  noteBkgColor: "popover",
  noteTextColor: "foreground",
  noteBorderColor: "border-strong",
} as const satisfies Record<string, DiagramToken>;

export function diagramThemeVariables(palette: DiagramPalette): Record<string, string | boolean> {
  const variables: Record<string, string | boolean> = { darkMode: palette.dark };
  if (palette.dark) {
    variables["dropShadow"] = "none";
  }
  for (const [variable, token] of Object.entries(VARIABLE_TOKENS)) {
    const color = plainColor(palette.colors[token]);
    if (color !== null) {
      variables[variable] = color;
    }
  }
  if (palette.fontFamily.trim() !== "") {
    variables["fontFamily"] = palette.fontFamily;
  }
  return variables;
}

export function themedMermaidConfig(palette: DiagramPalette): MermaidConfig {
  return { ...MERMAID_CONFIG, theme: "base", themeVariables: diagramThemeVariables(palette) };
}

export type DiagramPlan = { kind: "draw" } | { kind: "refuse"; reason: string };

export function planDiagram(source: string): DiagramPlan {
  const refused = refuseMermaid(source);
  return refused === null
    ? { kind: "draw" }
    : { kind: "refuse", reason: `${refused.charAt(0).toUpperCase()}${refused.slice(1)}.` };
}

export type DiagramOutcome = { kind: "drawn"; svg: string } | { kind: "failed"; reason: string };

export function renderedOutcome(svg: string): DiagramOutcome {
  return svg.trim() === ""
    ? { kind: "failed", reason: "The diagram rendered to nothing." }
    : { kind: "drawn", svg };
}

export type DrawnDiagrams = {
  recall: (theme: string, source: string) => DiagramOutcome | null;
  remember: (theme: string, source: string, outcome: DiagramOutcome) => void;
};

export const DRAWN_DIAGRAMS_LIMIT = 48;

export function createDrawnDiagrams(limit: number = DRAWN_DIAGRAMS_LIMIT): DrawnDiagrams {
  const drawn = new Map<string, DiagramOutcome>();
  const keyOf = (theme: string, source: string): string => `${theme}\n${source}`;
  return {
    recall: (theme, source) => drawn.get(keyOf(theme, source)) ?? null,
    remember: (theme, source, outcome) => {
      if (outcome.kind !== "drawn") {
        return;
      }
      const key = keyOf(theme, source);
      drawn.delete(key);
      drawn.set(key, outcome);
      for (const oldest of drawn.keys()) {
        if (drawn.size <= limit) {
          break;
        }
        drawn.delete(oldest);
      }
    },
  };
}

const ERROR_LINE_LIMIT = 160;

export function failedOutcome(error: unknown): DiagramOutcome {
  const line =
    errorMessage(error)
      .split("\n")
      .map((part) => part.trim())
      .find((part) => part !== "")
      ?.replace(/:$/u, "") ?? "";
  if (line === "") {
    return { kind: "failed", reason: "The diagram could not be drawn." };
  }
  return {
    kind: "failed",
    reason: line.length > ERROR_LINE_LIMIT ? `${line.slice(0, ERROR_LINE_LIMIT - 1)}…` : line,
  };
}
