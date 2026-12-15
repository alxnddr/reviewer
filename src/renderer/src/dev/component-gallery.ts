import { MULTI_STATUS_PATCH } from "../../../shared/diff/fixtures";
import type { Comment, ReviewOverview } from "../../../shared/review";

export const GALLERY_CHAPTER = "Add greeting API";

export const GALLERY_FALLBACKS = ["Timeline", "Callout"] as const;

export const GALLERY_WIDE_MERMAID = [
  "flowchart LR",
  "  draft[Draft JSON] -->|stdin| emit[rvw emit]",
  "  emit -->|base...head| capture[Capture the patch]",
  "  capture --> gate{Every anchor places?}",
  "  gate -->|no| refused[Exit 1, each problem located]",
  "  gate -->|yes| write[Write the .reviewer folder]",
  "  write --> open[Open Reviewer]",
  "  open --> derive[Re-derive the diff from git]",
  "  derive --> place[Place the comments]",
  "  place --> tour[Tour the layers in order]",
].join("\n");

export const GALLERY_WIDE_RELADRAW = [
  'node draft "Draft"',
  'node emit "rvw emit" right of draft (gap: wide)',
  'node gate "The gate" right of emit (gap: wide)',
  'node artifact "Artifact" right of gate (gap: wide)',
  'node app "Reviewer" right of artifact (gap: wide)',
  'node diff "Re-derived diff" right of app (gap: wide)',
  'node tour "The tour" right of diff (gap: wide)',
  'node problems "Problems, located" below gate (gap: wide)',
  'edge draft -> emit "stdin"',
  'edge emit -> gate "patch"',
  'edge gate -> artifact "clean"',
  'edge artifact -> app "open"',
  'edge app -> diff "git"',
  'edge diff -> tour "placed"',
  'edge gate -> problems "refused"',
].join("\n");

export const GALLERY_LONG_PLACES = {
  styled: "packages/reader/src/features/overview/document/figures/caption/FigureCaption.styled.tsx",
  component: "packages/reader/src/features/overview/document/figures/caption/FigureCaption.tsx",
} as const;

export const GALLERY_HEAD_PLACE = ".github/workflows/package-and-check-the-app.yml";

function newFile(path: string, lines: readonly string[]): string[] {
  return [
    `diff --git a/${path} b/${path}`,
    "new file mode 100644",
    "index 0000000..5b1d7c2",
    "--- /dev/null",
    `+++ b/${path}`,
    `@@ -0,0 +1,${lines.length} @@`,
    ...lines.map((line) => `+${line}`),
  ];
}

export const GALLERY_PATCH = [
  MULTI_STATUS_PATCH.trimEnd(),
  ...newFile(GALLERY_LONG_PLACES.styled, [
    "export const captionClass = [",
    '  "flex items-baseline",',
    '].join(" ");',
  ]),
  ...newFile(GALLERY_LONG_PLACES.component, [
    "export function FigureCaption(): JSX.Element {",
    "  return <figcaption className={captionClass} />;",
    "}",
  ]),
  "",
].join("\n");

export function galleryComments(): Comment[] {
  return [
    {
      id: "c0000000-0000-4000-8000-0000000000aa",
      file: "greet.ts",
      side: "additions",
      startLine: 5,
      endLine: 7,
      severity: "important",
      tag: "question",
      body: "**`shout()` upper-cases the name too**\n\nA caller passing a display name gets it shouted back.",
    },
  ];
}

export function galleryOverview(): ReviewOverview {
  return {
    title: "Component gallery",
    body: [
      "Every tag the overview draws, in the order `rvw components` lists them. The greeting API grows [shout()](greet.ts:5-7), built on `greet()`; the rest of this page shows that one change each way the document can.",
      "<Callout tone='note'>\nA **note**: a fact worth pausing on. Holds markdown — `code`, [references](greet.ts:2), lists:\n\n- one\n- two\n</Callout>",
      "<Callout tone='risk'>\nA **risk**: `shout()` upper-cases the whole greeting, the name included.\n</Callout>",
      "<Callout tone='decision'>\nA **decision** is the reader's call: should `shout()` keep composing over `greet()`, or own its template?\n</Callout>",
      "<Callout tone='question'>\nA **question**: should `shout()` take a locale?\n</Callout>",
      "A slice of the change, as the diff pane draws it:",
      "<Diff at='greet.ts:1-7' title='shout() is built on greet()' focus='5-7' />",
      "Lines read at the review's head — here a frozen preview, so it says it cannot read them:",
      "<Code at='greet.ts:1-3' title='greet() as it stands' focus='2' />",
      "Two ranges compared — the old template against the new one:",
      "<Compare left='greet.ts:1-3@deletions' right='greet.ts:1-3' title='hello → hi' />",
      "The same two ranges side by side, uncoloured — the mode for a mapping or a rewrite:",
      "<Compare left='greet.ts:1-3@deletions' right='greet.ts:5-7' mode='side' title='greet() beside shout()' />",
      "Places too long for the caption, which give up their directory and keep their names:",
      `<Diff at='${GALLERY_LONG_PLACES.styled}:1-3' title='The caption is a flex row' />`,
      `<Compare left='${GALLERY_LONG_PLACES.styled}:1-3' right='${GALLERY_LONG_PLACES.component}:1-3' title='The styled caption against its component' />`,
      `<Code at='${GALLERY_HEAD_PLACE}:1-3' title='The workflow that packages it' />`,
      "A finding from this review's comments, as a card that opens it:",
      "<Finding at='greet.ts:5-7' />",
      "A figure under a numbered step:",
      "1. `shout()` is new.\n\n   <Diff at='greet.ts:5-7' />\n\n2. `greet()` changed its greeting.",
      "A sentence handing the reader on: the API is <Chapter label='Add greeting API' />'s subject, and <Chapter label='Add greeting API'>the first chapter</Chapter> says why.",
      "A reference to a file the diff does not touch — [the README](README.md:1-3) — opens over the prose where a head can be read.",
      "A highlighted fence:",
      "```ts\nexport function shout(name: string): string {\n  return greet(name).toUpperCase();\n}\n```",
      "A mermaid diagram:",
      "```mermaid\nsequenceDiagram\n  Caller->>greet: name\n  greet-->>shout: hi name\n  shout-->>Caller: HI NAME\n```",
      "A reladraw diagram:",
      '```reladraw\nnode caller "Caller"\nnode shout "shout()" right of caller (gap: 12)\nnode greet "greet()" right of shout (gap: 12)\nedge caller -> shout "name"\nedge shout -> greet "name"\n```',
      "Two diagrams wider than this column, each fitted to it — click one to zoom and pan:",
      `\`\`\`mermaid\n${GALLERY_WIDE_MERMAID}\n\`\`\``,
      `\`\`\`reladraw\n${GALLERY_WIDE_RELADRAW}\n\`\`\``,
      "And the two fallbacks — a tag from a newer catalog, and one this catalog refuses:",
      "<Timeline at='greet.ts:1-7'>\nThe words inside still read.\n</Timeline>",
      "<Callout tone='loud'>\nSo do these.\n</Callout>",
    ].join("\n\n"),
    verdict: "ready",
  };
}
