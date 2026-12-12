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
import type { ValidationDeps } from "../src/tools/review-validator";

// The diagram checkers `rvw` hands the gate. The validator is pure and bundled into the window, so
// it cannot import a diagram library (`ValidationDeps` in `src/tools/review-validator.ts`); the CLI
// can, because `dist/rvw.js` is a node bundle nobody waits on at launch. So this is where the
// libraries are reached, and `check` and `emit` take their deps from here.
//
// **reladraw** is pure TypeScript with no dependencies and no DOM, so the same `checkReladraw`
// (`src/shared/reladraw.ts`) runs here as `drawReladraw` runs in the app, with the same measurer —
// a diagram that passes here is the diagram the reader sees. Imported statically: it is small.
//
// **mermaid** is gated by `mermaid.parse`, which was refused once and is adopted now that both
// reasons it was refused for have answers, each measured (mermaid 12.0.0, node 22):
//
//   1. *It did not run under plain node.* Mermaid sanitizes every label through DOMPurify, and
//      DOMPurify without a `window` is a stub with no `addHook` and no `sanitize`; `parse` threw
//      "DOMPurify.addHook is not a function" on any diagram with a label in it. The fix is
//      `parseOnly` below: before mermaid is first loaded, the one DOMPurify instance mermaid
//      imports is given a no-op `addHook` and an identity `sanitize`. That is sound *because* rvw
//      only parses: sanitizing rewrites label text on its way into a DOM, a parse verdict does
//      not depend on it, and rvw never draws, inserts or writes what mermaid produces. The window
//      runs the real DOMPurify, untouched — this module is not in its bundle. A DOM shim (jsdom)
//      was the alternative and was refused: a second, fake browser in the CLI, megabytes of it,
//      to buy nothing a parse needs. Probed across every kind the app draws (flowchart, sequence,
//      class, state, er, journey, gantt, pie, quadrant, requirement, gitGraph, C4, mindmap,
//      timeline, sankey, xychart, block, packet, kanban, architecture, radar, treemap): all parse,
//      and every failure carries a line (`cli/diagrams.test.ts` holds both).
//   2. *Size.* Mermaid is ~11 MB once `bun build` folds its lazy chunks into one file, against a
//      ~2 MB `dist/rvw.js`. Most of that is layout engines a parse never runs — elkjs (3.1 MB),
//      cytoscape and its layouts (1.3 MB), katex (0.5 MB) — which `scripts/build-cli.mjs` replaces
//      with a stub that throws if anything ever calls it; and the bundle is built with whitespace
//      and syntax minification (identifiers kept, so a stack still names its functions). Measured:
//      `dist/rvw.js` 2.1 MB → 5.9 MB, under the ~4 MB of growth this was allowed. Unminified it
//      would have been 7.8 MB, which is why minification came with it.
//
// mermaid is loaded with `import("mermaid")`, so a run whose review has no mermaid fence never
// evaluates it (the bundler keeps a dynamic import lazy inside the one file), and `mermaid.parse`
// is async while a checker is not: the validator is a pure, synchronous function the window runs
// too. `diagramDeps` bridges the two by asking the gate twice — once with a mermaid checker that
// records every source it is asked about and answers "fine", then, those sources parsed, once
// for real — so the sources parsed are exactly the ones the gate asks about, by construction,
// with no second walk of the artifact to drift from the validator's own. A run whose inputs never
// say "mermaid" skips the first ask entirely.

/** The verdict of a diagram with nothing to say about it. */
const PASS: DiagramCheck = { ok: true, findings: [] };

/** One checker per language, each remembering its verdicts by source: the gate asks once for
 * its problems and again for its warnings (`validatePlacement`, `reviewWarnings`), and a diagram
 * is a constraint solve worth doing once. One table per run, so nothing outlives the artifact it
 * was asked about. `mermaid` here passes everything: `diagramDeps` replaces it with one that
 * answers from parsed verdicts, which is the only form the gate is ever handed. */
export function diagramCheckers(): DiagramCheckers {
  return {
    reladraw: remembered((source) => checkReladraw(reladraw, source)),
    mermaid: () => PASS,
  };
}

/** Why the gate's diagram checkers could not be made: mermaid itself would not load (a broken
 * install, a bundle whose stubbed layout engine a later mermaid reaches at module load). Not a
 * review problem — no diagram was judged — so `check` and `emit` report it as a cannot-run
 * (`diagramCheckUnavailable`, exit 2) rather than letting the rejection reach Stricli, whose
 * generic command error would print no `--json` document at all. */
export type DiagramDepsFailure = { readonly ok: false; readonly message: string };

/** The gate's diagram deps for one run, or why they could not be made. */
export type DiagramDepsResult =
  | { readonly ok: true; readonly deps: ValidationDeps }
  | DiagramDepsFailure;

/** Every asked source's verdict, or why mermaid could not be loaded to give them. */
export type MermaidVerdicts =
  | { readonly ok: true; readonly verdicts: ReadonlyMap<string, DiagramCheck> }
  | DiagramDepsFailure;

/** The gate's diagram deps for one run of `check` or `emit`. `gate` runs the gate with the deps
 * it is handed (and its result is thrown away): the first call records the mermaid sources it
 * asks about, which are then parsed, and the deps returned answer them. `hasMermaid` is
 * whether the run's inputs contain the word at all — a fence names its language, so without it
 * there is nothing to record, and the gate runs once rather than twice. `load` is mermaid's
 * loader, injected so a test can make it fail. */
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

/** Whether any string in `inputs` could hold a mermaid fence — the word, in any case, since a
 * fence's info string is read case-insensitively (`diagramLanguage`). Read off the values as JSON
 * so a draft's `\u006d…` escapes are already letters. */
export function mentionsMermaid(inputs: unknown): boolean {
  return /mermaid/iu.test(JSON.stringify(inputs) ?? "");
}

/** Every source's verdict from `mermaid.parse`, under the window's hardened config. A source the
 * window would refuse before drawing (`refuseMermaid`) is refused here without mermaid; a run with
 * nothing left to parse never loads it. A load that fails is the typed failure, never a
 * rejection: a parse error is a verdict on one diagram, a load error is no verdict on any.
 * Exported for its own tests. */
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

/** The one method of mermaid's a parse-only run calls. */
export type MermaidParser = { parse: (source: string) => Promise<unknown> };

let loading: Promise<MermaidParser> | null = null;

/** mermaid, loaded for parsing under node — once per process. DOMPurify is made parse-safe
 * first (the header's point 1), then mermaid is imported and initialized with the window's
 * hardened config, so a `%%{init}%%` directive the window refuses to obey is refused here too. */
function parseOnly(): Promise<MermaidParser> {
  loading ??= (async () => {
    const { default: purify } = await import("dompurify");
    // Object.assign rather than two assignments: the instance's own types say `sanitize` returns
    // `TrustedHTML` too, which an identity on strings does not, and nothing here ever reads one.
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

/** What `--diagrams <dir>` did: the directory (absolute), the previews and the paths written for
 * each, and why nothing was written when the directory could not be — reported, never an exit
 * code, because a preview is advice about a draft and not the draft. */
export type DiagramPreviewsOutcome = {
  readonly dir: string;
  readonly error: string | null;
  readonly previews: readonly DiagramPreviewReport[];
};

/** Draw the draft's reladraw diagrams (`tools/diagram-previews.ts`) and write them under `dir`,
 * resolved against the caller's cwd; the directory is made if it is missing. A file from an
 * earlier run whose diagram is gone is left where it is — the directory is the caller's, and
 * deleting in it is not what was asked. */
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

/** The outcome as text lines for stdout, or the reason nothing was written for stderr.
 * `saidElsewhere` is what the rest of the run prints anyway (`previewLines` says why it is only
 * counted here). */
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
