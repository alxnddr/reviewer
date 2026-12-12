import type { Comment, ReviewOverview } from "../../../shared/review";

// The component gallery: one overview body that draws every tag in the catalog
// (`shared/document-components.ts`), every kind of fence the document tier treats specially, a
// reference to a file outside the diff, and the two fallbacks a tag the app cannot draw gets — so
// the whole vocabulary can be looked at on one screen (`dev/preview.ts`, `?state=overview-components`)
// instead of assembled by hand from an agent's review.
//
// Each diagram engine appears twice: once small, drawn at its natural size, and once wider than
// the overview's column (`GALLERY_WIDE_MERMAID`, `GALLERY_WIDE_RELADRAW`), because a wide diagram
// is the case the fit (`lib/diagram-view.ts`'s `inlineBox`) and the zoom-and-pan viewer
// (`components/DiagramViewer.tsx`) exist for, and the one an agent's review produced that
// overflowed the column before either did.
//
// Written over `MULTI_STATUS_PATCH` (`shared/diff/fixtures.ts`), whose `greet.ts` hunk is the one
// change every figure here cuts from, beside a layer labelled `GALLERY_CHAPTER`, which the
// `<Chapter>` opens, and with the one comment `galleryComments` holds, which the `<Finding>`
// opens. Kept out of `preview.ts` so `component-gallery.test.ts` can hold it to the gate under
// node: everything here but the two deliberate fallbacks is a body `rvw` would write, so the
// gallery shows what an agent can actually produce rather than what the app happens to tolerate.

/** The label of the layer the gallery's `<Chapter>` names. */
export const GALLERY_CHAPTER = "Add greeting API";

/** The two tags in the gallery that are there to be refused — the fallbacks' preview. */
export const GALLERY_FALLBACKS = ["Timeline", "Callout"] as const;

/** A mermaid flowchart run left to right, ten nodes long: wider than the column at any font size,
 * so it is drawn shrunk to fit and is the one to open in the viewer. */
export const GALLERY_WIDE_MERMAID = [
  "flowchart LR",
  "  draft[Draft JSON] -->|stdin| emit[rvw emit]",
  "  emit -->|base...head| capture[Capture the patch]",
  "  capture --> gate{Every anchor places?}",
  "  gate -->|no| refused[Exit 1, each problem located]",
  "  gate -->|yes| write[Write the .reviewer.json]",
  "  write --> open[Open Reviewer]",
  "  open --> derive[Re-derive the diff from git]",
  "  derive --> place[Place the comments]",
  "  place --> tour[Tour the layers in order]",
].join("\n");

/** A reladraw row of seven boxes with room left for each line's label, and one box below the
 * gate: drawn clean (no finding, no crossing) and about 1,360 px wide, near twice the column. */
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

/** The comments the gallery's `<Finding>` names — with the app's ids, since the preview seeds
 * them straight into a session; the gate reads the same objects as wire comments. */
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
