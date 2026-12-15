import * as z from "zod";
import type * as Reladraw from "reladraw";
import type { Checks, DrawOptions, Theme } from "reladraw";
import { errorMessage } from "./errors";
import type { DiagramCheck, DiagramFinding } from "./diagrams";
import { inkOn, mixColors, plainColor } from "./palette";

export type ReladrawLibrary = Pick<
  typeof Reladraw,
  "draw" | "parse" | "monospaceMeasurer" | "THEMES"
>;

export const RELADRAW_MAX_SOURCE = 10_000;

export function refuseReladraw(source: string): string | null {
  if (source.trim() === "") {
    return "the fence is empty";
  }
  if (source.length > RELADRAW_MAX_SOURCE) {
    return `the source is ${source.length} characters; a diagram may be at most ${RELADRAW_MAX_SOURCE}`;
  }
  return null;
}

function drawOptions(library: ReladrawLibrary, theme: Theme | undefined): DrawOptions {
  const measurer = library.monospaceMeasurer();
  return theme === undefined ? { measurer } : { measurer, theme };
}

export type ReladrawDrawing =
  | { ok: true; svg: string; findings: DiagramFinding[] }
  | { ok: false; line: number | null; message: string };

const SourceLine = z.object({ line: z.number().int().positive() });

const MESSAGE_LIMIT = 200;

function failure(error: unknown): { ok: false; line: number | null; message: string } {
  const line = SourceLine.safeParse(error);
  const message = errorMessage(error).split("\n")[0]?.trim() ?? "";
  return {
    ok: false,
    line: line.success ? line.data.line : null,
    message:
      message === ""
        ? "the diagram could not be drawn"
        : message.length > MESSAGE_LIMIT
          ? `${message.slice(0, MESSAGE_LIMIT - 1)}…`
          : message,
  };
}

function statesCrossings(document: unknown): boolean {
  let stated = false;
  walkStrings(document, (key) => {
    stated ||= key === "checks.edge-crossings";
  });
  return stated;
}

function checksFor(
  library: ReladrawLibrary,
  source: string,
  options: { findings?: boolean; crossings?: boolean },
): DrawOptions["checks"] {
  if (options.findings !== true) {
    return false;
  }
  if (options.crossings !== true) {
    return undefined;
  }
  return (fromFile: Checks): Checks =>
    statesCrossings(library.parse(source)) ? fromFile : { ...fromFile, "edge-crossings": true };
}

export function drawReladraw(
  library: ReladrawLibrary,
  source: string,
  options: { theme?: Theme; findings?: boolean; crossings?: boolean } = {},
): ReladrawDrawing {
  const refused = refuseReladraw(source);
  if (refused !== null) {
    return { ok: false, line: null, message: refused };
  }
  try {
    const checks = checksFor(library, source, options);
    const { svg, findings } = library.draw(source, {
      ...drawOptions(library, options.theme),
      ...(checks === undefined ? {} : { checks }),
    });
    return {
      ok: true,
      svg,
      findings: findings.map((finding) => ({
        kind: "layout",
        line: finding.line,
        check: finding.kind,
        message: finding.message,
      })),
    };
  } catch (error) {
    return failure(error);
  }
}

export function checkReladraw(library: ReladrawLibrary, source: string): DiagramCheck {
  const drawing = drawReladraw(library, source, { findings: true, crossings: true });
  if (!drawing.ok) {
    return drawing;
  }
  const document = library.parse(source);
  return {
    ok: true,
    findings: [
      ...drawing.findings,
      ...handWrittenColors(document),
      ...diagramLinks(document),
    ].toSorted((a, b) => a.line - b.line),
  };
}

const COLOR_KEYS = new Set(["fill", "border", "line", "color", "background"]);

function followsTheme(value: string): boolean {
  return value === "none" || value === "transparent" || value.startsWith("theme-");
}

function walkStrings(
  document: unknown,
  visitor: (key: string, value: string, line: number, parent: string | null) => void,
): void {
  const walk = (node: unknown, line: number, parent: string | null): void => {
    if (Array.isArray(node)) {
      for (const item of node) {
        walk(item, line, parent);
      }
      return;
    }
    if (typeof node !== "object" || node === null) {
      return;
    }
    const entries = Object.entries(node);
    const own = entries.find(([key]) => key === "line")?.[1];
    const here = typeof own === "number" ? own : line;
    for (const [key, value] of entries) {
      if (typeof value === "string") {
        visitor(key, value, here, parent);
      } else {
        walk(value, here, key);
      }
    }
  };
  walk(document, 1, null);
}

export function handWrittenColors(document: unknown): DiagramFinding[] {
  const found: DiagramFinding[] = [];
  walkStrings(document, (key, value, line, parent) => {
    const last = key.split(".").at(-1) ?? key;
    const colored = COLOR_KEYS.has(last) || (parent === "letters" && key === "text");
    if (colored && !followsTheme(value)) {
      found.push({ kind: "color", line, key, value });
    }
  });
  return found;
}

export function diagramLinks(document: unknown): DiagramFinding[] {
  const lines = new Set<number>();
  walkStrings(document, (key, _value, line) => {
    if (key === "url") {
      lines.add(line);
    }
  });
  return [...lines].map((line) => ({ kind: "link", line }));
}

export const RELADRAW_TOKENS = [
  "background",
  "foreground",
  "secondary",
  "border",
  "border-strong",
  "text-muted",
  "primary",
  "primary-foreground",
  "warning",
] as const;

export type ReladrawToken = (typeof RELADRAW_TOKENS)[number];

const SUBTLE_MIX = 0.2;

const CONTAINER_MIX = 0.5;

export function reladrawTheme(colors: Partial<Record<ReladrawToken, string>>, base: Theme): Theme {
  const token = (name: ReladrawToken): string | null => plainColor(colors[name]);
  const page = token("background") ?? base.background;
  const box = token("secondary") ?? base.boxFill;
  const text = token("foreground") ?? base.text;
  const muted = token("text-muted") ?? base.mutedText;
  const accent = (color: string | null, on: string | null, fallback: Theme["primary"]) =>
    color === null
      ? fallback
      : {
          color,
          subtle: mixColors(page, color, SUBTLE_MIX),
          on: on ?? inkOn(color, text, page),
        };
  return {
    background: page,
    boxFill: box,
    boxStroke: token("border-strong") ?? base.boxStroke,
    containerFill: mixColors(page, box, CONTAINER_MIX),
    containerStroke: token("border") ?? base.containerStroke,
    text,
    mutedText: muted,
    edge: muted,
    iconInk: muted,
    primary: accent(token("primary"), token("primary-foreground"), base.primary),
    secondary: accent(token("warning"), null, base.secondary),
  };
}
