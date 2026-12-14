import { MULTI_STATUS_PATCH } from "../../../shared/diff/fixtures";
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
// A titled `<Diff>` and a titled `<Compare>` name the two deep files `GALLERY_LONG_PLACES` holds,
// and a titled `<Code>` the file outside the diff `GALLERY_HEAD_PLACE` names, because a caption
// whose places do not fit (`components/document/FigureCaption.tsx`) is the case an agent's review
// produced that drew one path over the other, and the `<Code>`'s is the place drawn as a label.
//
// Written over `GALLERY_PATCH`, whose `greet.ts` hunk is the change every figure here but the
// long ones cuts from, beside a layer labelled `GALLERY_CHAPTER`, which the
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
  "  gate -->|yes| write[Write the .reviewer folder]",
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

/** Two files in one deep directory of `GALLERY_PATCH`, which a titled `<Diff>` and a titled
 * `<Compare>` name: too long for a figure's caption at any window width, and alike in all but
 * their names, so a caption that cuts a place anywhere but its directory shows the same stub
 * twice. */
export const GALLERY_LONG_PLACES = {
  styled: "packages/reader/src/features/overview/document/figures/caption/FigureCaption.styled.tsx",
  component: "packages/reader/src/features/overview/document/figures/caption/FigureCaption.tsx",
} as const;

/** A file outside the diff, which a titled `<Code>` reads at the head: a place drawn as a label,
 * not a door, since the diff pane has no such file to open. Its directory starts with a dot, the
 * one character of a path that `direction: rtl` would move to the far end if the text were left
 * to the bidi algorithm; long enough to be cut at 800 px and short enough to fit at 1280. */
export const GALLERY_HEAD_PLACE = ".github/workflows/package-and-check-the-app.yml";

/** A git patch's lines for a file added with `lines`. */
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

/** The diff the gallery's figures cut from: `MULTI_STATUS_PATCH`, whose `greet.ts` hunk every
 * figure but the long ones names, and after it the two files of `GALLERY_LONG_PLACES`. Added
 * here rather than to the shared fixture, which two dozen suites and every other preview scene
 * read, so the case costs nothing outside the gallery. */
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
