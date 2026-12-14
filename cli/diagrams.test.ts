import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { draftLine } from "./commands/emit";
import { DIAGRAM_FENCES, DIAGRAM_LANGUAGES, type DiagramCheck } from "../src/shared/diagrams";
import { checkMermaid, diagramCheckers, diagramDeps, mentionsMermaid } from "./diagrams";
import { installBundle, minimalRepo, rvw, SPAWN_SUITE_TIMEOUT_MS } from "./fixtures";

// The checkers `rvw` hands the gate (`cli/diagrams.ts`): which languages it gates, that the docs
// say the same, that mermaid parses under plain node and locates what it refuses, and that both
// survive being bundled — the CLI runs two libraries the window loads only lazily, and a bundle
// that dropped or broke one (mermaid's layout engines are stubbed out of it) would still pass
// every in-process test in `emit.test.ts`.

// Spawns of the real bundle below, and mermaid's first load — not the 5s default
// (`SPAWN_SUITE_TIMEOUT_MS` says why).
vi.setConfig({ testTimeout: SPAWN_SUITE_TIMEOUT_MS, hookTimeout: SPAWN_SUITE_TIMEOUT_MS });

const roots: string[] = [];

afterAll(() => {
  for (const root of roots) {
    rmSync(root, { recursive: true, force: true });
  }
});

/** One diagram of every kind the window draws, each with labels — the shape that once made
 * `mermaid.parse` throw under node, since every label goes through DOMPurify. */
const EVERY_KIND: Readonly<Record<string, string>> = {
  flowchart: "flowchart LR\n  A[Start] -->|go| B{ok?}\n  B -- yes --> C[(db)]",
  graph: "graph TD\n  A-->B",
  sequence: "sequenceDiagram\n  Client->>Server: GET /stream?after=41\n  Server-->>Client: 42, 43",
  class: "classDiagram\n  class Animal {\n    +name: string\n  }\n  Animal <|-- Dog",
  state: "stateDiagram-v2\n  [*] --> Idle\n  Idle --> Busy: start\n  Busy --> [*]",
  er: "erDiagram\n  USER ||--o{ ORDER : places",
  journey: "journey\n  title My day\n  section Go\n    Make tea: 5: Me",
  gantt: "gantt\n  title T\n  dateFormat YYYY-MM-DD\n  section S\n  A :a1, 2024-01-01, 3d",
  pie: 'pie title P\n  "a": 1\n  "b": 2',
  quadrant:
    "quadrantChart\n  title Reach\n  x-axis Low --> High\n  y-axis Low --> High\n  A: [0.3, 0.6]",
  requirement:
    "requirementDiagram\n  requirement r {\n    id: 1\n    text: t\n    risk: high\n    verifymethod: test\n  }",
  gitGraph: "gitGraph\n  commit\n  branch dev\n  commit",
  c4: 'C4Context\n  title S\n  Person(a, "A")',
  mindmap: "mindmap\n  root((r))\n    a\n    b",
  timeline: "timeline\n  title T\n  2020 : a",
  sankey: "sankey-beta\n  a,b,10",
  xychart: "xychart-beta\n  x-axis [a, b]\n  bar [1, 2]",
  block: "block-beta\n  columns 2\n  a b",
  packet: 'packet-beta\n  0-15: "Source"',
  kanban: "kanban\n  todo[Todo]\n    t1[Task]",
  architecture: "architecture-beta\n  service api(server)[API]",
  radar: "radar-beta\n  axis a, b, c\n  curve x{1,2,3}",
  treemap: 'treemap-beta\n"A"\n  "B": 10',
};

describe("diagramCheckers", () => {
  it("gates exactly the languages `rvw components` says it checks", () => {
    const checkers = diagramCheckers();
    for (const language of DIAGRAM_LANGUAGES) {
      expect(checkers[language] !== undefined, language).toBe(DIAGRAM_FENCES[language].gated);
    }
  });

  it("draws each source once per table, and a fresh table per run", () => {
    const checkers = diagramCheckers();
    const source = 'node a "A"\nnode b "B" right of a';
    const first = checkers.reladraw?.(source);
    expect(first).toEqual({ ok: true, findings: [] });
    expect(checkers.reladraw?.(source)).toBe(first);
    expect(diagramCheckers().reladraw?.(source)).not.toBe(first);
  });

  it("refuses a source that does not draw, at the line reladraw names", () => {
    expect(diagramCheckers().reladraw?.('node a "A"\nnode b "B" right of zz')).toEqual({
      ok: false,
      line: 2,
      message: expect.stringContaining('"zz"') as unknown,
    });
  });

  it("warns about lines that cross, a check reladraw ships off", () => {
    const crossing = [
      "node a",
      "node b right of a (gap: wide)",
      "node c below a (gap: wide)",
      "node d right of c (gap: wide)",
      "edge a -> d",
      "edge b -> c",
    ].join("\n");
    expect(diagramCheckers().reladraw?.(crossing)).toEqual({
      ok: true,
      findings: [expect.objectContaining({ kind: "layout", check: "edge-crossings", line: 6 })],
    });
    // A file that states the check is obeyed.
    expect(
      diagramCheckers().reladraw?.(`diagram checks: (edge-crossings: off)\n${crossing}`),
    ).toEqual({ ok: true, findings: [] });
  });
});

/** `checkMermaid`'s verdicts, mermaid having loaded — which every test but the one about a load
 * that fails expects. */
async function verdictsOf(sources: readonly string[]): Promise<ReadonlyMap<string, DiagramCheck>> {
  const checked = await checkMermaid(sources);
  if (!checked.ok) {
    throw new Error(checked.message);
  }
  return checked.verdicts;
}

/** A mermaid loader that fails as a broken install or bundle would. */
const brokenLoad = (): Promise<never> => Promise.reject(new Error("stubbed engine reached"));

describe("checkMermaid", () => {
  it("parses every kind the window draws under plain node, labels and all", async () => {
    const verdicts = await verdictsOf(Object.values(EVERY_KIND));
    for (const [kind, source] of Object.entries(EVERY_KIND)) {
      expect(verdicts.get(source), kind).toEqual({ ok: true, findings: [] });
    }
  });

  it("locates a jison parse failure by line and column, with the expectation it missed", async () => {
    const source = "flowchart LR\n  A --> B\n  B -->> C[";
    const verdict = (await verdictsOf([source])).get(source);
    expect(verdict).toMatchObject({ ok: false, line: 3, column: 4 });
    expect(verdict?.ok === false && verdict.message).toMatch(/^Expecting /u);
  });

  it("locates a langium parse failure by its own line and column", async () => {
    const source = 'pie title P\n  "a": 1\n  "b" 2';
    expect((await verdictsOf([source])).get(source)).toEqual({
      ok: false,
      line: 3,
      column: 7,
      message: "Expecting token of type ':' but found `2`.",
    });
  });

  it("counts lines in the author's source, past what mermaid strips before parsing", async () => {
    // Mermaid parses the text with its front matter, directives, comment lines and leading blank
    // lines removed, and numbers its errors in that; the gate must name the author's line.
    const tail = "flowchart LR\n  A --> B\n  B -->> C[";
    const cases: [string, number][] = [
      [`%%{init: {"theme": "base"}}%%\n${tail}`, 4],
      [`---\ntitle: x\n---\n${tail}`, 6],
      [`%% a comment\n${tail}`, 4],
      [`\n\n${tail}`, 5],
      [`flowchart LR\n  %% between\n  A --> B\n\n  %% again\n  B -->> C[`, 6],
    ];
    const verdicts = await verdictsOf(cases.map(([source]) => source));
    for (const [source, line] of cases) {
      expect(verdicts.get(source), source).toMatchObject({ ok: false, line });
    }
  });

  it("says what to write when the first line names no diagram", async () => {
    const source = "flowchat LR\n  A-->B";
    expect((await verdictsOf([source])).get(source)).toMatchObject({
      ok: false,
      line: 1,
      message: expect.stringContaining("names no diagram kind") as unknown,
    });
  });

  it("refuses what the window refuses, without loading mermaid for it", async () => {
    expect((await verdictsOf(["  \n"])).get("  \n")).toEqual({
      ok: false,
      line: null,
      message: "the fence is empty",
    });
  });

  it("obeys the window's hardening, not a directive's", async () => {
    // A directive may not loosen what MERMAID_CONFIG secures; parsing under it still passes,
    // and the edge limit it would have raised still refuses a diagram past it.
    const edges = Array.from({ length: 501 }, (_, index) => `  n${index} --> n${index + 1}`);
    const source = `%%{init: {"maxEdges": 5000}}%%\nflowchart LR\n${edges.join("\n")}`;
    expect((await verdictsOf([source])).get(source)).toMatchObject({ ok: false, line: null });
  });

  it("answers a mermaid that will not load as a typed failure, not a rejection", async () => {
    expect(await checkMermaid(["graph TD\n  A-->B"], brokenLoad)).toEqual({
      ok: false,
      message: "cannot load mermaid to check the review's mermaid diagrams: stubbed engine reached",
    });
    // A run whose every source is refused before parsing never asks for mermaid at all.
    expect(await checkMermaid(["  \n"], brokenLoad)).toMatchObject({ ok: true });
  });
});

describe("diagramDeps", () => {
  it("asks the gate which mermaid sources it wants, then answers them parsed", async () => {
    const good = "graph TD\n  A-->B";
    const bad = "graph TD\n  A-->";
    const asked: string[] = [];
    const result = await diagramDeps((probe) => {
      asked.push("probe");
      probe.diagrams?.mermaid?.(good);
      probe.diagrams?.mermaid?.(bad);
    }, true);
    expect(asked).toEqual(["probe"]);
    if (!result.ok) {
      throw new Error(result.message);
    }
    const { deps } = result;
    expect(deps.diagrams?.mermaid?.(good)).toEqual({ ok: true, findings: [] });
    expect(deps.diagrams?.mermaid?.(bad)).toMatchObject({ ok: false });
  });

  it("runs the gate no extra time when nothing could be mermaid", async () => {
    let probes = 0;
    await diagramDeps(() => {
      probes += 1;
    }, false);
    expect(probes).toBe(0);
  });

  it("hands a mermaid that will not load back as the failure `check` and `emit` exit 2 on", async () => {
    const result = await diagramDeps(
      (probe) => probe.diagrams?.mermaid?.("graph TD\n  A-->B"),
      true,
      brokenLoad,
    );
    expect(result).toMatchObject({ ok: false, message: expect.stringContaining("stubbed engine") });
  });

  it("reads the word in any case, escaped or not", () => {
    expect(mentionsMermaid({ body: "```Mermaid\ngraph TD\n```" })).toBe(true);
    expect(mentionsMermaid(JSON.parse('{"body": "\\u006dermaid"}'))).toBe(true);
    expect(mentionsMermaid({ body: "```reladraw\nnode a\n```" })).toBe(false);
    expect(mentionsMermaid(undefined)).toBe(false);
  });
});

describe("the bundled rvw", () => {
  /** `rvw emit` of a draft whose overview body is `body`, from the installed bundle. */
  function emitBody(body: string, extra: readonly string[] = []) {
    const cli = installBundle();
    const repo = minimalRepo();
    roots.push(cli.root, repo.path);
    const out = join(repo.path, "review.reviewer");
    const init = rvw(cli, repo, ["init", "--base", repo.base, "--head", repo.head]);
    expect(init.status).toBe(0);
    const draft = join(realpathSync(repo.path), ".rvw", "review");
    writeFileSync(join(draft, "review.md"), `---\ntitle: T\n---\n${body}\n`);
    mkdirSync(join(draft, "findings"));
    writeFileSync(
      join(draft, "findings", "010-caps.md"),
      "---\nat: a.txt:2\nseverity: minor\ntag: nit\n---\ncaps\n",
    );
    const result = rvw(cli, repo, ["emit", "--no-open", "--out", out, ...extra]);
    return { result, written: existsSync(out), repo: repo.path, draft };
  }

  it("gates a reladraw fence under plain node, installed away from node_modules", () => {
    const { result, written } = emitBody('```reladraw\nnode a "A"\nnode b "B" below nowhere\n```');
    expect(result.stderr).toContain("overview body 3:1 the reladraw diagram does not draw:");
    expect(result.status).toBe(1);
    expect(written).toBe(false);
  });

  it("parses every mermaid kind with its layout engines stubbed out, and locates a failure", () => {
    const fences = Object.values(EVERY_KIND).map((source) => `\`\`\`mermaid\n${source}\n\`\`\``);
    const clean = emitBody(fences.join("\n\n"));
    expect(clean.result.stderr).toBe(`${draftLine(clean.draft)}\n`);
    expect(clean.result.status).toBe(0);
    expect(clean.written).toBe(true);

    const refused = emitBody("Intro.\n\n```mermaid\nflowchart LR\n  A --> B\n  B -->> C[\n```");
    // The fence opens on line 3, so its third line is the field's sixth.
    expect(refused.result.stderr).toContain("overview body 6:4 the mermaid diagram does not draw:");
    expect(refused.result.status).toBe(1);
    expect(refused.written).toBe(false);
  });

  it("writes a dry run's reladraw previews, light and dark, refused draft or not", () => {
    const body = [
      "```reladraw",
      'node a "A"',
      'node b "B"  right of a',
      "edge a -> b",
      "```",
      "",
      "```reladraw",
      'node a "A"',
      'node b "B" below nowhere',
      "```",
    ].join("\n");
    const { result, written, repo } = emitBody(body, ["--dry-run", "--diagrams", "previews"]);
    // The second fence does not draw, so the draft is refused — and the first is still drawn.
    expect(result.status).toBe(1);
    expect(written).toBe(false);
    const dir = join(repo, "previews");
    expect(readdirSync(dir).toSorted()).toEqual(["overview.1.dark.svg", "overview.1.light.svg"]);
    expect(readFileSync(join(dir, "overview.1.light.svg"), "utf8")).toContain("#fafafa");
    expect(readFileSync(join(dir, "overview.1.dark.svg"), "utf8")).toContain("#141414");
    expect(result.stdout).toContain(
      "diagram previews: 2 reladraw diagram(s), 1 drawn and written to",
    );
    expect(result.stdout).toContain(
      "overview.1: overview.1.light.svg, overview.1.dark.svg — no findings",
    );
    // The refusal below names the problem, so the preview only points at it.
    expect(result.stdout).toContain("overview.2: not drawn — among the problems");
    expect(result.stdout).not.toContain("does not draw:");
    expect(result.stderr).toContain("overview body 9:1 the reladraw diagram does not draw:");
  });
});
