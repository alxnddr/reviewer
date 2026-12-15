import { mkdirSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import * as reladraw from "reladraw";
import { errorMessage } from "../src/shared/errors";
import {
  diagramPreviews,
  previewLines,
  type DiagramPreviewReport,
} from "../src/tools/diagram-previews";
import type { DiagramCheck, DiagramCheckers } from "../src/shared/diagrams";
import { MERMAID_CONFIG, mermaidFailure, refuseMermaid } from "../src/shared/mermaid";
import { checkReladraw } from "../src/shared/reladraw";
import type { ValidationDeps } from "../src/tools/review-problems";

const PASS: DiagramCheck = { ok: true, findings: [] };

export function diagramCheckers(): DiagramCheckers {
  return {
    reladraw: remembered((source) => checkReladraw(reladraw, source)),
    mermaid: () => PASS,
  };
}

export type DiagramDepsFailure = { readonly ok: false; readonly message: string };

export type DiagramDepsResult =
  | { readonly ok: true; readonly deps: ValidationDeps }
  | DiagramDepsFailure;

export type MermaidVerdicts =
  | { readonly ok: true; readonly verdicts: ReadonlyMap<string, DiagramCheck> }
  | DiagramDepsFailure;

// mermaid.parse is async and the gate is sync: run the gate once to record mermaid sources,
// parse them, then run it for real.
export async function diagramDeps(
  gate: (deps: ValidationDeps) => unknown,
  hasMermaid: boolean,
  load: () => Promise<MermaidParser> = parseOnly,
): Promise<DiagramDepsResult> {
  const table = diagramCheckers();
  if (!hasMermaid) {
    return { ok: true, deps: { diagrams: table } };
  }
  const asked = new Set<string>();
  gate({
    diagrams: {
      ...table,
      mermaid: (source) => {
        asked.add(source);
        return PASS;
      },
    },
  });
  const checked = await checkMermaid([...asked], load);
  if (!checked.ok) {
    return checked;
  }
  const { verdicts } = checked;
  return {
    ok: true,
    deps: { diagrams: { ...table, mermaid: (source) => verdicts.get(source) ?? PASS } },
  };
}

export function mentionsMermaid(inputs: unknown): boolean {
  return /mermaid/iu.test(JSON.stringify(inputs) ?? "");
}

export async function checkMermaid(
  sources: readonly string[],
  load: () => Promise<MermaidParser> = parseOnly,
): Promise<MermaidVerdicts> {
  const verdicts = new Map<string, DiagramCheck>();
  const toParse: string[] = [];
  for (const source of sources) {
    const refused = refuseMermaid(source);
    if (refused === null) {
      toParse.push(source);
    } else {
      verdicts.set(source, { ok: false, line: null, message: refused });
    }
  }
  if (toParse.length === 0) {
    return { ok: true, verdicts };
  }
  let mermaid: MermaidParser;
  try {
    mermaid = await load();
  } catch (error) {
    return {
      ok: false,
      message: `cannot load mermaid to check the review's mermaid diagrams: ${errorMessage(error)}`,
    };
  }
  for (const source of toParse) {
    try {
      await mermaid.parse(source);
      verdicts.set(source, PASS);
    } catch (error) {
      verdicts.set(source, mermaidFailure(source, error));
    }
  }
  return { ok: true, verdicts };
}

export type MermaidParser = { parse: (source: string) => Promise<unknown> };

let loading: Promise<MermaidParser> | null = null;

function parseOnly(): Promise<MermaidParser> {
  loading ??= (async () => {
    const { default: purify } = await import("dompurify");
    // DOMPurify has no window under node; a no-op addHook and an identity sanitize are safe because
    // rvw only parses. Object.assign because its types say sanitize returns TrustedHTML.
    Object.assign(purify, { addHook: () => null, sanitize: (text: string) => text });
    const { default: mermaid } = await import("mermaid");
    mermaid.initialize({ ...MERMAID_CONFIG });
    return mermaid;
  })();
  return loading;
}

function remembered(check: (source: string) => DiagramCheck): (source: string) => DiagramCheck {
  const verdicts = new Map<string, DiagramCheck>();
  return (source) => {
    const known = verdicts.get(source);
    if (known !== undefined) {
      return known;
    }
    const verdict = check(source);
    verdicts.set(source, verdict);
    return verdict;
  };
}

export type DiagramPreviewsOutcome = {
  readonly dir: string;
  readonly error: string | null;
  readonly previews: readonly DiagramPreviewReport[];
};

export function writeDiagramPreviews(
  cwd: string,
  dir: string,
  draft: { overview: unknown; layers: unknown },
): DiagramPreviewsOutcome {
  const target = resolve(cwd, dir);
  const previews = diagramPreviews(reladraw, draft);
  try {
    mkdirSync(target, { recursive: true });
    for (const preview of previews) {
      for (const { file, svg } of preview.files) {
        writeFileSync(join(target, file), svg);
      }
    }
  } catch (error) {
    return {
      dir: target,
      error: `cannot write diagram previews to ${target}: ${errorMessage(error)}`,
      previews: previews.map((preview) => ({ ...preview, files: [] })),
    };
  }
  return {
    dir: target,
    error: null,
    previews: previews.map((preview) => ({
      ...preview,
      files: preview.files.map(({ file }) => join(target, file)),
    })),
  };
}

export function diagramPreviewText(
  outcome: DiagramPreviewsOutcome,
  saidElsewhere: ReadonlySet<string> = new Set(),
): {
  stdout: string[];
  stderr: string[];
} {
  if (outcome.error !== null) {
    return { stdout: [], stderr: [outcome.error] };
  }
  return {
    stdout: previewLines(
      outcome.previews.map((preview) => ({
        ...preview,
        files: preview.files.map((path) => basename(path)),
      })),
      outcome.dir,
      saidElsewhere,
    ),
    stderr: [],
  };
}
