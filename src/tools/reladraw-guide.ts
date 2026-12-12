// The reladraw cheat sheet `rvw components` prints under its diagrams: the language on one screen,
// for an author about to write a ```reladraw fence in a review. reladraw's own reference
// (`SYNTAX.md`, ~2000 lines) is complete and is not what an agent mid-review reads; the friction
// the first agents to write reviews with reladraw reported was a handful of things — which words
// place a box, what a gap is worth, how a label sits on a line, which colours follow the reader's
// theme — and every one of them is here, with the rules that refused or warned them most.
//
// **Written for one version, and held to it.** reladraw is pinned exactly (`package.json`), and
// `reladraw-guide.test.ts` holds this sheet to that pin twice over: `RELADRAW_GUIDE_VERSION` must
// equal the installed package's version, so a bump fails until someone re-reads the sheet against
// the new `SYNTAX.md`; and every example is drawn by the gate's own check (`checkReladraw`, crossings
// on) and must come back with no finding at all, so an example that stops drawing — or starts
// drawing badly — fails a test rather than teaching an author a refusal.
//
// Pure data, like the rest of `src/tools/`: `review-components.ts` prints it.

/** The reladraw this sheet was written against. */
export const RELADRAW_GUIDE_VERSION = "0.37.0";

/** One topic: a few lines of rule, and an example that draws clean. */
export type GuideSection = {
  readonly title: string;
  readonly notes: readonly string[];
  readonly example: string | null;
};

export const RELADRAW_GUIDE: readonly GuideSection[] = [
  {
    title: "The file",
    notes: [
      "One statement per line: node, edge, region, style, diagram. A line that starts with whitespace continues the one above. // starts a comment; # starts a hex colour, never a comment.",
      'node <name> "<text>" <placements> <attributes>. A name is unique and has no : , or ; — a dot makes a child (svc.api), declared after its parent. Texts are quoted; " / " (spaced slash) breaks a line.',
      "Exactly one box places itself (the anchor); every other box is placed against boxes already placed. There are no coordinates.",
    ],
    example: [
      'node api "API"',
      'node db "Postgres"  right of api (gap: wide)  shape: cylinder',
      'edge api -> db "reads"',
    ].join("\n"),
  },
  {
    title: "Placing a box",
    notes: [
      "right of a · left of a · above a · below a · above-left of a (and the other corners). A lone direction also centres on its target: right of a sits level with a.",
      "Against several at once: above web and api (the box round both). Between two: on between a and b. Against a part: inside c top-left, on c top-right (straddling it).",
      "Lining up, which takes no gap: even with a (same height), top even with a (tops level), x even with a (same centre across).",
      "Each axis is said once. A direction plus a pin on its own axis keeps the side and gives up the distance (below db  top even with cache); two directions on one axis (right of a  left of b) centre between them.",
    ],
    example: [
      'node web "Web"',
      'node api "API"  right of web',
      'node cache "Cache"  below api (gap: tight)',
      'node db "DB"  right of api (gap: wide)',
      'node log "Audit log"  below db  top even with cache',
      'node lb "Load balancer"  above web and api',
    ].join("\n"),
  },
  {
    title: "Gaps",
    notes: [
      "A gap belongs to the placement, in its bracket: right of a (gap: tight). The words are none 0 · tight 2 · normal 4 (the default) · wide 8, in units of 12 px; a one-line box is about 4 units tall. Or a number in front: 3 right of a.",
      "gap: on a node or in a style is refused. A label never widens a gap — leave room for one (gap: wide, or a number) or it lands on the boxes.",
    ],
    example: null,
  },
  {
    title: "Lines and their labels",
    notes: [
      'edge a -> b (arrow at b) · a <- b · a <-> b · a -- b (no marks). Texts follow the ends: edge a -> b "calls". Several spread along the line in written order.',
      "A label sits on the line, breaking it. (above edge) / (right of edge) moves it clear; (at: start) / (at: end) puts it by an end; (at: 1/3) a fraction along.",
      "A line is straight and runs through whatever is between — that is reported, never avoided. Route it: from: bottom  to: left, line: (path: square) or (path: curved), via: b top.",
      "Two lines between the same two boxes (a request and its response) fan out side by side on their own.",
    ],
    example: [
      'node client "Client"',
      'node server "Server"  right of client (gap: 16)',
      'node store "Store"  below server (gap: wide)',
      'edge client -> server "request"',
      'edge server -> client "response"',
      'edge server -> store "write" (right of edge)',
      "edge client -> store  from: bottom  to: left  line: (path: square)",
    ].join("\n"),
  },
  {
    title: "Containers and regions",
    notes: [
      "A box with children (dotted names) is a container, sized round them. layout: column or layout: row stacks them in written order, and its children place nothing themselves; with no layout, exactly one child is unplaced and the rest are placed against it.",
      'A region outlines things without owning them, between two points: region r "label" a top-left to b bottom-right  padding: 1. Its text takes a title\'s words: (inside top, align: left).',
      "A list is a container with a layout — two boxes both placed right of a land on one spot, drawn overlapping and reported.",
    ],
    example: [
      'node svc "Service"  layout: column (widths: match)',
      'node svc.api "API"',
      'node svc.worker "Worker"',
      'node db "DB"  right of svc (gap: wide)',
      "edge svc.worker -> db",
      'region trust "trusted" (inside top, align: left)  svc top-left to db bottom-right  padding: 1',
    ].join("\n"),
  },
  {
    title: "Colour — the reader's theme",
    notes: [
      "The app draws every diagram in the reader's theme. Name theme colours: theme-primary, theme-primary-subtle, theme-on-primary, theme-secondary, theme-secondary-subtle, theme-fill, theme-border, theme-line, theme-text, theme-muted, theme-page.",
      "A hex or CSS colour (#ff00ff, red) stays that colour on all six themes, legible on some — rvw warns. Give a colour a meaning through a style, worn with style:.",
    ],
    example: [
      "style changed  fill: theme-primary-subtle  border: theme-primary",
      "style gone  text: (color: theme-muted)  border: theme-border",
      'node parser "Parser"',
      'node cache "Cache"  right of parser  style: changed',
      'node legacy "Old cache"  below cache  style: gone',
      "edge parser -> cache",
    ].join("\n"),
  },
  {
    title: "What does nothing in a review",
    notes: [
      "diagram theme: … — the reader's theme always wins. url: — the picture is an image, so a link does nothing (rvw warns); link in the prose around it. description: — never shown.",
      "A caption as a shape: none node — write it in the prose instead, which the reader can search and the gate counts.",
    ],
    example: null,
  },
  {
    title: "The rules that bite",
    notes: [
      "Nothing moves to make room. Boxes on one spot, a line through a box, text on text and lines crossing are drawn as written and reported as warnings; rvw turns the crossing check on (reladraw ships it off) — say diagram checks: (edge-crossings: off) when one is meant, or overlap: allow on a box placed over another on purpose.",
      "An unknown word, a key on the wrong kind of thing, a second unplaced box, an axis said twice: refused, at its line, with what to write instead.",
      "rvw emit --dry-run --diagrams <dir> (a directory outside the checkout under review) writes every reladraw diagram in the draft as SVG, in the app's light and dark palettes, with its findings — look at it before the reader does.",
    ],
    example: null,
  },
];
