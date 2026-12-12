import * as z from "zod";
import { readLinkTarget, type ReferenceSpan } from "./markdown";

// The component catalog: every tag the *document tier* of the artifact's prose may carry
// (`shared/document.ts` says which prose that is), stated once. A tag's name, where it may
// stand, what attributes it takes, whether it holds markdown, and the sentence and example an
// author is shown — all here, so the gate (`tools/review-validator.ts`), the renderer
// (`components/document/tags.tsx`), and the docs `rvw components` prints are three readings of
// one declaration and cannot disagree about what a tag is.
//
// Why a catalog of tags at all, rather than a template. A previous attempt gave the overview
// fixed slots — a lede, numbered steps, one flow visual, an app-derived treemap — and every
// review came out the same shape whatever the change was; readers disliked it. Here the author
// keeps writing markdown and the *prompt* decides the layout; the catalog only says which
// figures the app knows how to draw, and the app owns every pixel of how they look. So nothing
// here is required, nothing has a position, and nothing is derived by the app on the author's
// behalf.
//
// What a tag may *not* be, by construction rather than by review:
//
//   - **Evaluated.** Attribute values are string literals and nothing else: an `{expression}`
//     value and a `{...spread}` are refused by `readTag`, and the parser is never handed acorn
//     (`shared/document.ts`), so there is no code in an artifact for anything to run.
//   - **Styled by its author.** No `class`, `className` or `style` is accepted on any tag —
//     the attribute schemas are strict objects, and those three names are refused with their
//     own reason because they are the ones an author reaching for HTML habit tries first.
//   - **A host for code.** Code-bodied figures (a diagram's source, a snippet) are fences,
//     never tag children: `A <--> D` inside a tag is a JSX parse error, and a fence takes any
//     text verbatim. There is deliberately no `Snippet` tag.
//   - **HTML.** A lowercase name (`<kbd>`, `<details>`, `<br>`) is not a component, and the
//     renderer has no path that turns an author's tag name into an element name: every tag is
//     drawn by a component in a closed record (`TagName` → component), or by its children and
//     a chip.
//
// Node-free and React-free: the CLI bundle and the renderer both import it, and
// `tsconfig.shared.json` holds it to that.

/** Where a tag may stand. `block` is a paragraph's peer — on lines of its own; `inline` sits
 * inside a sentence. A closed pair, so a third placement is a compile error at every reader. */
export type TagPlacement = "block" | "inline";

/** What a tag may hold: `markdown` (the same document-tier prose it sits in, references and
 * all) or `none` (self-closing). */
export type TagChildren = "markdown" | "none";

/** One catalog row. `attributes` is a strict object over the tag's attributes — every value
 * arrives as a string (`readTag` hands it a `Record<string, string>`), so the schema is where a
 * value becomes a tone, a location, a number. */
type TagSpec = {
  readonly placement: TagPlacement;
  readonly children: TagChildren;
  /** Strict, so the type says what `readTag` enforces: no attribute the row does not name. */
  readonly attributes: z.ZodObject<z.core.$ZodShape, z.core.$strict>;
  readonly description: string;
  readonly example: string;
};

/** A location in the change, spelled the one way every reference in this prose is spelled:
 * `path:start-end`, optionally `@deletions` — the grammar `readLinkTarget` reads a
 * `[label](path:lines)` link with, so an author learns one spelling and the gate and the chip
 * cannot read it two ways. Separate `file`/`lines`/`side` attributes were the alternative and
 * were refused: three attributes are three ways to be half-right, and none of them is the form
 * an agent already writes everywhere else.
 *
 * Exported for the tags that name code (a diff slice, an excerpt at the head); a tag carrying
 * it is still checked by the gate against its row's `LocationRule`, since a well-formed location
 * is not yet one that exists. */
export const TagLocation = z
  .string()
  .transform((value, context): { path: string; span: ReferenceSpan } => {
    const target = readLinkTarget(value);
    if (target.kind !== "reference" || target.span === null) {
      context.addIssue({
        code: "custom",
        message: `"${value}" is not a location — it reads path:12-20, or path:12-20@deletions for the old side`,
      });
      return z.NEVER;
    }
    return { path: target.path, span: target.span };
  })
  .meta({
    description:
      "A place in the change: path:start-end, with @deletions to name the pre-change lines.",
  });
export type TagLocation = z.output<typeof TagLocation>;

/** A location read at the review's head, which has one text and so one side: `@deletions` names
 * the pre-change lines, which the head does not have — a `<Code>` of a changed file at
 * `@deletions` would draw the *new* file's lines under the old numbers. Refused in the schema, so
 * the gate and the renderer refuse it alike, with the fix in the sentence. */
const HeadLocation = TagLocation.refine((location) => location.span.side === "additions", {
  message:
    "reads the file at the review's head, which has no @deletions side — drop the suffix, or show the old lines with <Diff at='…@deletions'>",
});

/** Lines inside a code figure to draw emphasised: `18`, or `18-19`. Numbers only, no path and no
 * side — they are lines *of the figure*, so they take its location's file and side (an
 * `@deletions` slice's focus is in old-side numbers, like its `at`), and a second spelling of
 * either could only disagree with the one `at` already gives. Each row gives it its own
 * description rather than this schema carrying one, because only `<Diff>` has an `@deletions`
 * side to mention: `<Code>` refuses one, and a shared sentence would document it there too. */
const FocusLines = z
  .string()
  .transform((value, context): { startLine: number; endLine: number } => {
    const match = /^(?<start>\d+)(?:-(?<end>\d+))?$/u.exec(value.trim())?.groups;
    const startLine = Number(match?.["start"]);
    const endLine = match?.["end"] === undefined ? startLine : Number(match["end"]);
    if (
      match === undefined ||
      !Number.isSafeInteger(endLine) ||
      startLine < 1 ||
      endLine < startLine
    ) {
      context.addIssue({
        code: "custom",
        message: `"${value}" is not a line range — it reads 18, or 18-19, in the numbering of at`,
      });
      return z.NEVER;
    }
    return { startLine, endLine };
  });
export type FocusLines = z.output<typeof FocusLines>;

/** Whether a figure's `focus` lies inside its `at` — the refinement a figure's attributes carry,
 * so the gate and the renderer refuse a stray focus alike (`readTag`) rather than the app
 * handing `@pierre/diffs` a selection of rows the figure does not hold, which it throws on. */
function focusInside(
  attributes: { at: TagLocation; focus?: FocusLines | undefined },
  context: z.core.$RefinementCtx,
): void {
  const { at, focus } = attributes;
  if (
    focus !== undefined &&
    (focus.startLine < at.span.startLine || focus.endLine > at.span.endLine)
  ) {
    context.addIssue({
      code: "custom",
      path: ["focus"],
      message: `lines ${focus.startLine}-${focus.endLine} are not inside at (${at.span.startLine}-${at.span.endLine}) — focus names lines the figure shows`,
    });
  }
}

/** How a `<Compare>` draws its two ranges. `diff`: one against the other, as a diff — for code
 * that moved or was copied, where what changed between the two is the point. `side`: the two
 * columns beside each other with no diff colouring — for a mapping (a style object to the
 * stylesheet it replaced) or a rewrite into a different shape, and for prose, where a line diff
 * of two texts that share no line is a wall of red beside a wall of green that says nothing. */
export const COMPARE_MODES = ["diff", "side"] as const;
export type CompareMode = (typeof COMPARE_MODES)[number];

/** What a location attribute has to name to be drawn — the rule the gate holds it to:
 *
 * - `hunk`: a range inside one hunk of a file in the diff, placed exactly as a comment anchor
 *   is (`resolveAnchor`), because a slice of the diff can only be cut from lines the diff
 *   carries.
 * - `head`: lines of any file as it stands at the review's head (`shared/head-file.ts`) —
 *   present there, and the range inside its length. In the diff or not: the head's text is the
 *   one a reader would open, and the diff has no say over lines it does not carry.
 * - `lines`: lines the app can read from *somewhere* — inside one hunk of a file in the diff, on
 *   either side (read from the patch, so a frozen review draws them too), else at the head, on
 *   the one side the head has. A `<Compare>` side is a location of either kind: the old copy of
 *   a moved function is the deletions of one hunk, the new copy the additions of another, and a
 *   function the change imitates is unchanged code at the head. The pre-change side outside a
 *   hunk is the one place it cannot reach: the app reads no commit but the head.
 *
 * Named in the catalog rather than decided in the gate so each tag states its rule on its own
 * row, and the gate's `switch` over the rules stops compiling until it knows how to check a new
 * one. */
export type LocationRule = "hunk" | "head" | "lines";

/** One location a tag carries: which attribute spelt it (what a report quotes), what it read
 * as, and the rule it is held to. */
export type LocatedAttribute = {
  attribute: string;
  location: TagLocation;
  rule: LocationRule;
};

/** The longest `title` a figure takes: a caption, not a paragraph. */
const MAX_TITLE_LENGTH = 120;

/** A callout's tone: what kind of aside it is. Four, because those are the asides a review
 * makes — a fact worth pausing on, a risk, a call the reader has to make, a question it leaves
 * open — and each is drawn in a tone the app already has (`components/document/Callout.tsx`).
 *
 * `decision` means what the reserved comment tag `decision` means (`shared/review.ts`'s
 * `RESERVED_TAGS`): a call the *reader* has to make — accept this trade-off or not, ship it or
 * ask for the other design. It used to mean "a choice the change made", which is the opposite
 * stance under the same word, so an agent writing both a `decision` comment and a `decision`
 * callout in one review meant two things and the reader could not tell which. A choice the
 * change already made is a fact about the change, and that is a `note`. */
export const CALLOUT_TONES = ["note", "risk", "decision", "question"] as const;
export type CalloutTone = (typeof CALLOUT_TONES)[number];

/** The longest label a `<Chapter>` names: a layer's label is a heading, and a value longer
 * than a heading is a paragraph pasted into an attribute. */
const MAX_CHAPTER_LABEL_LENGTH = 200;

/** The catalog. Ordered as `rvw components` lists it. Adding a row here is adding a tag: the
 * renderer's record (`TagName` → component) stops compiling until it has a component for it,
 * and the docs, the gate's attribute check and the placement rule follow from the row. */
export const DOCUMENT_TAGS = {
  Callout: {
    placement: "block",
    children: "markdown",
    attributes: z.strictObject({
      tone: z.enum(CALLOUT_TONES).default("note").meta({
        description:
          "What kind of aside: note (a fact worth pausing on — including a choice the change already made), risk (what could break), decision (a call the reader has to make — the same meaning as the decision comment tag), question (something the change leaves open).",
      }),
    }),
    description:
      "A boxed aside in the prose — the one thing on this screen the reader must not skim past. Holds markdown, references included. Use sparingly: a page of callouts is a page with none.",
    example: [
      "<Callout tone='risk'>",
      "A reconnect resumes from the last **acked** number ([the resume path](src/client.ts:40-52)).",
      "</Callout>",
    ].join("\n"),
  },
  Diff: {
    placement: "block",
    children: "none",
    attributes: z
      .strictObject({
        at: TagLocation.meta({
          description:
            "The lines to show: path:start-end inside one hunk of a file in the diff (the range a comment anchor could take), in new-side numbers — or old-side numbers with @deletions. Either way the slice shows both sides of the change it cuts into (see the description).",
        }),
        title: z
          .string()
          .trim()
          .min(1)
          .max(MAX_TITLE_LENGTH)
          .optional()
          .meta({ description: "A short caption over the lines. Without one, the location is." }),
        focus: FocusLines.optional().meta({
          description:
            "Lines to draw emphasised inside the slice: 18, or 18-19 — in at's numbering (old-side numbers for an @deletions at), and inside its range.",
        }),
      })
      .superRefine(focusInside),
    description:
      "A slice of the change, drawn exactly as the diff pane draws it — highlighted, numbered, split or unified as the reader has chosen — so the prose can show the lines it is talking about instead of describing them. It shows the old and the new together: at names lines on one side (new-side numbers, or old-side with @deletions), and the slice brings the other side's lines that belong among them, interleaved as the pane draws them — the old lines a changed line replaced (every one when the range takes a whole change, the ones facing its lines when it cuts into the middle of a long rewrite) and any lines deleted between two of its lines. So an at over a rewritten condition shows the old condition with the new one. A deletion just before the range's first line or just after its last is the neighbouring line's, not the range's: start one line earlier or end one later to take it. Keep it to the lines that make the point: a slice is a figure, not a file.",
    example:
      "<Diff at='src/protocol.ts:12-30' title='Every event carries its sequence number' focus='18-19' />",
  },
  Code: {
    placement: "block",
    children: "none",
    attributes: z
      .strictObject({
        at: HeadLocation.meta({
          description:
            "The lines to show: path:start-end of any file as it stands at the review's head — in the diff or not — inside the file's length. No @deletions: the head has one side.",
        }),
        title: z
          .string()
          .trim()
          .min(1)
          .max(MAX_TITLE_LENGTH)
          .optional()
          .meta({ description: "A short caption over the lines. Without one, the location is." }),
        focus: FocusLines.optional().meta({
          description:
            "Lines to draw emphasised inside the excerpt: 27, or 27-29 — in at's numbering, and inside its range.",
        }),
      })
      .superRefine(focusInside),
    description:
      "Lines of code the change did not touch — the function it calls, the type it fills in, the caller it keeps working — read at the review's head and drawn as the diff pane draws code, so the prose can show what the change leans on without the reader leaving the page. For lines the change made, use <Diff>.",
    example:
      "<Code at='src/server/acks.ts:20-34' title='The ack handler this relies on' focus='27' />",
  },
  Compare: {
    placement: "block",
    children: "none",
    attributes: z.strictObject({
      left: TagLocation.meta({
        description:
          "The lines on the left, the before: path:start-end inside one hunk of a file in the diff (with @deletions for the old side), or lines of any file at the review's head.",
      }),
      right: TagLocation.meta({
        description: "The lines on the right, the after — spelt and held to the same rule as left.",
      }),
      mode: z.enum(COMPARE_MODES).default("diff").meta({
        description:
          "How the two are drawn: diff (one against the other, as a diff — for moved or copied code, where what changed between them is the point) or side (the two side by side, uncoloured, long lines wrapped — for a mapping or a rewrite into a different shape, and for prose, where a line diff is a wall of red and green).",
      }),
      title: z.string().trim().min(1).max(MAX_TITLE_LENGTH).optional().meta({
        description: "A short caption over the comparison. Without one, both places are.",
      }),
    }),
    description:
      "Two ranges set against each other — what a function became when the change moved it, how a rewrite differs from the code it replaced in another file, how new code departs from the existing code it copies. The diff pane cannot show either: it diffs each file against itself. mode='diff' (the default) draws one as a diff of the other, which reads well when most lines survive; mode='side' puts them in two columns with no diff colouring, which reads well when the shape changed — a style object beside the stylesheet that replaced it, a function rewritten from callbacks to async, a paragraph of docs rewritten. For lines the change edited in place, use <Diff>.",
    example: [
      "<Compare left='src/legacy/retry.ts:10-31@deletions' right='src/net/retry.ts:4-27' title='retry() moved, and now backs off per host' />",
      "<Compare left='src/Button.tsx:8-20@deletions' right='src/button.css:1-14' mode='side' title='Inline styles became a stylesheet' />",
    ].join("\n"),
  },
  Chapter: {
    placement: "inline",
    children: "markdown",
    attributes: z.strictObject({
      label: z.string().min(1).max(MAX_CHAPTER_LABEL_LENGTH).meta({
        description:
          "The layer's label, exactly as written in layers[].label — one layer must carry it.",
      }),
    }),
    description:
      "A link, inside a sentence, to one chapter of the review: it opens that layer as the rail does. Without content it reads as the chapter's label; with content, as the content — plain words (emphasis and code spans are fine), never a [label](…) link or another <Chapter>, since one click goes one place; nor may a <Chapter> sit inside a link. Use it where the prose hands the reader on — \"the retry policy is <Chapter label='Backoff' />'s job\" — not as a table of contents: the rail already lists every chapter.",
    example:
      "The resume path is <Chapter label='Subscription contract'>the next chapter</Chapter>.",
  },
  Finding: {
    placement: "block",
    children: "none",
    attributes: z.strictObject({
      at: TagLocation.meta({
        description:
          "The comment's anchor, exactly: path:start-end, with @deletions for an old-side comment — the file as the comment names it, and the comment's first and last line (a single-line comment is path:12).",
      }),
    }),
    description:
      "One of this review's comments, set into the prose as a compact card — its severity, its tag and the claim its body opens with — that opens the comment in the diff as the rail's row does. Named by its anchor, not by number: at is exactly the comment's file, side, first and last line — a line inside a comment's range is not its anchor, and rvw names the anchor to copy when at only overlaps one. Exactly one comment must carry the anchor; two comments on the same anchor cannot be told apart. Use it where the prose says why a finding matters, so the reader can go straight to it — not as a list of every finding: the rail already has one.",
    example: "<Finding at='src/client.ts:40-52' />",
  },
} as const satisfies Record<string, TagSpec>;

export type TagName = keyof typeof DOCUMENT_TAGS;

/** A tag's attributes once its schema has read them — a tone, not the string `"risk"`. */
export type TagAttributes<N extends TagName> = z.output<(typeof DOCUMENT_TAGS)[N]["attributes"]>;

/** A tag the catalog accepted: its name, and its attributes read. A union over the catalog, so
 * narrowing on `name` narrows the attributes with it. */
export type DocumentTag = { [N in TagName]: { name: N; attributes: TagAttributes<N> } }[TagName];

/** The catalog's names, in its order. */
export const TAG_NAMES = Object.keys(DOCUMENT_TAGS) as TagName[];

export function isTagName(name: string): name is TagName {
  return Object.hasOwn(DOCUMENT_TAGS, name);
}

/** One attribute as the parser saw it, before any schema: the four shapes JSX can spell, of
 * which only `literal` is legal here. Kept apart so the refusal can say which mistake it was
 * — `tone={x}` and `{...props}` are fixed differently from a misspelt tone. */
export const RawAttribute = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("literal"), name: z.string(), value: z.string() }),
  z.object({ kind: z.literal("valueless"), name: z.string() }),
  z.object({ kind: z.literal("expression"), name: z.string() }),
  z.object({ kind: z.literal("spread") }),
]);
export type RawAttribute = z.infer<typeof RawAttribute>;

/** A tag as the parser saw it, before the catalog: everything `readTag` decides from, and
 * nothing that would need the tree. A zod schema rather than a bare type because the renderer
 * carries it through the hast tree as a string (`lib/document-tags.ts`) and reads it back —
 * a boundary, if a short one. `name` is null for a fragment (`<>…</>`). */
export const RawTag = z.object({
  name: z.string().nullable(),
  placement: z.enum(["block", "inline"]),
  attributes: z.array(RawAttribute),
  hasChildren: z.boolean(),
});
export type RawTag = z.infer<typeof RawTag>;

/** Why a tag is not one the app can draw. A closed union: the gate's sentence for each
 * (`describeProblem`) and the renderer's chip are compile-time obligations.
 *
 * `unknownTag` is kept apart from `htmlTag` because the two mean different things to the
 * renderer: a PascalCase name the catalog does not know is most likely a tag from a *newer*
 * catalog — the artifact is fine and this build is old — while a lowercase name is HTML, which
 * no version of the app draws. */
export type TagIssue =
  | { kind: "unknownTag" }
  | { kind: "htmlTag" }
  | { kind: "fragment" }
  | { kind: "expressionAttribute"; attribute: string }
  | { kind: "spreadAttribute" }
  | { kind: "valuelessAttribute"; attribute: string }
  | { kind: "duplicateAttribute"; attribute: string }
  | { kind: "styleAttribute"; attribute: string }
  | { kind: "badAttributes"; issues: string[] }
  | { kind: "placement"; expected: TagPlacement }
  | { kind: "unexpectedChildren" };

/** A tag read against the catalog: drawable, or the reason it is not — with the name as
 * written, which a chip and a report both quote. */
export type TagReading =
  | { ok: true; tag: DocumentTag }
  | { ok: false; name: string | null; issue: TagIssue };

/** The attribute names an author reaching for HTML habit tries first, refused with their own
 * reason (the app draws every tag) rather than as one more unrecognised key. */
const STYLE_ATTRIBUTES = new Set(["class", "className", "style"]);

/** A tag against the catalog — the one reading the gate and the renderer share, so a tag the
 * gate passes is a tag the app draws and one the app chips is one the gate refused (or one a
 * newer catalog wrote). Order of the checks is the order of the fixes: what the tag *is*,
 * then how its attributes are spelt, then what they say, then where it stands and what it
 * holds. Only the first issue is reported: a tag with a wrong name has no attributes worth
 * checking, and one round per tag keeps the report about the fix rather than its echoes. */
export function readTag(raw: RawTag): TagReading {
  const fail = (issue: TagIssue): TagReading => ({ ok: false, name: raw.name, issue });
  if (raw.name === null) {
    return fail({ kind: "fragment" });
  }
  if (!isTagName(raw.name)) {
    return fail({ kind: /^[A-Z][A-Za-z0-9]*$/u.test(raw.name) ? "unknownTag" : "htmlTag" });
  }
  const name = raw.name;
  const spec = DOCUMENT_TAGS[name];

  // A Map, not assignments into `{}`: an attribute named `__proto__` assigned into a plain
  // object hits the prototype setter and silently vanishes.
  const values = new Map<string, string>();
  for (const attribute of raw.attributes) {
    switch (attribute.kind) {
      case "spread":
        return fail({ kind: "spreadAttribute" });
      case "expression":
        return fail({ kind: "expressionAttribute", attribute: attribute.name });
      case "valueless":
        return fail({ kind: "valuelessAttribute", attribute: attribute.name });
      case "literal":
        if (STYLE_ATTRIBUTES.has(attribute.name)) {
          return fail({ kind: "styleAttribute", attribute: attribute.name });
        }
        if (values.has(attribute.name)) {
          return fail({ kind: "duplicateAttribute", attribute: attribute.name });
        }
        values.set(attribute.name, attribute.value);
    }
  }

  // An attribute the row does not name is refused here, by the row's own shape, rather than
  // left to the strict schema: zod skips a `__proto__` key on purpose (so it cannot replace the
  // result's prototype), which means `<Callout __proto__='x'>` passed a strict object clean —
  // a hole in "no attribute the catalog does not name", and the gate's word against the
  // renderer's for whatever a later row might read off the raw attributes. Zod's own
  // unrecognized-key issue is dropped so the same name is not reported twice.
  const row = rowOf(name);
  const unknown = [...values.keys()].filter((key) => !Object.hasOwn(row.attributes.shape, key));
  const parsed = spec.attributes.safeParse(Object.fromEntries(values));
  const issues = [
    ...unknown.map((key) => `${key}: not an attribute of <${name}>`),
    ...(parsed.success
      ? []
      : parsed.error.issues
          .filter((issue) => issue.code !== "unrecognized_keys")
          .map((issue) => attributeIssue(issue))),
  ];
  if (!parsed.success || issues.length > 0) {
    return fail({ kind: "badAttributes", issues });
  }
  const { placement, children } = row;
  if (raw.placement !== placement) {
    return fail({ kind: "placement", expected: placement });
  }
  if (children === "none" && raw.hasChildren) {
    return fail({ kind: "unexpectedChildren" });
  }
  // `name` and `parsed` come from the same row, but TypeScript reads `DOCUMENT_TAGS[name]`
  // over a union of names as a union of schemas and cannot correlate the two back into one
  // `DocumentTag` arm — so the pairing this line makes is asserted rather than inferred.
  return { ok: true, tag: { name, attributes: parsed.data } as DocumentTag };
}

/** Every location a drawable tag carries, with the rule it is held to — what the gate places
 * against the diff. A `switch` with no `default`, so a row added to the catalog is a compile
 * error here until it says whether it names code (and an attribute that does is never left
 * unchecked because nobody remembered it was a location). */
export function tagLocations(tag: DocumentTag): LocatedAttribute[] {
  switch (tag.name) {
    case "Callout":
      return [];
    case "Diff":
      return [{ attribute: "at", location: tag.attributes.at, rule: "hunk" }];
    case "Code":
      return [{ attribute: "at", location: tag.attributes.at, rule: "head" }];
    case "Compare":
      return [
        { attribute: "left", location: tag.attributes.left, rule: "lines" },
        { attribute: "right", location: tag.attributes.right, rule: "lines" },
      ];
    case "Chapter":
    case "Finding":
      return [];
  }
}

/** One layer a tag names by its label: which attribute spelt it, and the label as written. */
export type NamedChapter = { attribute: string; label: string };

/** Every layer a drawable tag names — what the gate holds to "exactly one layer carries this
 * label". A `switch` with no `default` for the reason `tagLocations` has none: a tag that names
 * a chapter cannot reach the page with the name unchecked because nobody listed it here. */
export function tagChapters(tag: DocumentTag): NamedChapter[] {
  switch (tag.name) {
    case "Callout":
    case "Diff":
    case "Code":
    case "Compare":
    case "Finding":
      return [];
    case "Chapter":
      return [{ attribute: "label", label: tag.attributes.label }];
  }
}

/** One comment a tag names by its place: which attribute spelt it, and the place it read as. */
export type NamedFinding = { attribute: string; location: TagLocation };

/** Every comment a drawable tag names — what the gate holds to "exactly one comment's anchor
 * matches". A `switch` with no `default`, for `tagChapters`' reason. Kept apart from
 * `tagLocations` because a `<Finding>`'s place is not placed against the diff: it is matched
 * against the comments, which the gate already places on their own (a `<Finding>` of a comment
 * that has drifted is the comment's problem, reported once, as the comment's). */
export function tagFindings(tag: DocumentTag): NamedFinding[] {
  switch (tag.name) {
    case "Callout":
    case "Diff":
    case "Code":
    case "Compare":
    case "Chapter":
      return [];
    case "Finding":
      return [{ attribute: "at", location: tag.attributes.at }];
  }
}

/** The anchor fields a comment is matched by — generic so the gate (the wire comments) and the
 * renderer (the app's `Comment`s, with ids) resolve a `<Finding>` by one rule. */
type AnchoredComment = { file: string; side: string; startLine: number; endLine: number };

/** The comments a `<Finding at>` names, by the one rule the gate refuses anything but exactly
 * one match of and the renderer links only exactly one of: the comments whose anchor is
 * **exactly** the place — same file as the comment names it, same side, same first and last line.
 *
 * Exact only, never overlap, because the renderer runs this rule again over the session's live
 * comments, and those are not the artifact's: the reader adds comments in the app and deletes
 * them, and an added comment is stamped exactly like an imported one, with no origin. Under an
 * overlap fallback a place the gate passed on overlap with comment A would, once the reader wrote
 * a comment on line 12, open the reader's comment instead; and a place that exactly named C
 * would, once the reader deleted C, quietly open the A that overlapped it. An exact anchor can
 * only lose its comment (the card falls quiet) or gain a twin (ambiguous, quiet too) — never be
 * captured by another. The authoring convenience overlap bought is kept by the gate instead:
 * a place that only overlaps comments is refused with their exact anchors to copy
 * (`findingUnresolved`'s `overlapping`). The file is compared as written, with no rename
 * folding: a comment's `file` is the author's own string, and a `<Finding>` is written by the
 * same author from the same artifact. No nearest guess — a card for a comment the author did not
 * name would send the reader to the wrong finding with the app's confidence. */
export function findingMatches<T extends AnchoredComment>(
  comments: readonly T[],
  location: TagLocation,
): T[] {
  const { path, span } = location;
  return comments.filter(
    (comment) =>
      comment.file === path &&
      comment.side === span.side &&
      comment.startLine === span.startLine &&
      comment.endLine === span.endLine,
  );
}

/** The comments on a place's file and side whose lines overlap it — not a match (see
 * `findingMatches`), only what the gate offers an author whose `<Finding>` named lines
 * overlapping a comment's — inside it, around it or across its edge — rather than its anchor. */
export function findingOverlaps<T extends AnchoredComment>(
  comments: readonly T[],
  location: TagLocation,
): T[] {
  const { path, span } = location;
  return comments.filter(
    (comment) =>
      comment.file === path &&
      comment.side === span.side &&
      comment.startLine <= span.endLine &&
      comment.endLine >= span.startLine,
  );
}

/** The layers a `<Chapter label>` names: those whose label is exactly it — no trimming, no case
 * folding, because the label is copied from the artifact and a near match the app guessed at
 * would be a link to a chapter the author may not have meant. Generic over the layer's shape so
 * the gate (the authored, nested layers, walked flat) and the renderer (the app's flat
 * `ReviewLayer`s) resolve a label by one rule: the gate refuses anything but exactly one match,
 * and the renderer links only exactly one. */
export function chapterMatches<T extends { label: string }>(
  layers: readonly T[],
  label: string,
): T[] {
  return layers.filter((layer) => layer.label === label);
}

/** A row as the row type, widened from its literal: read off the `as const` catalog, a policy
 * no row uses yet (`children: "none"` today) would be a comparison TypeScript calls
 * impossible — and the check for it has to exist before the first row that needs it. */
function rowOf(name: TagName): TagSpec {
  return DOCUMENT_TAGS[name];
}

/** One schema issue as a phrase that names the attribute it is about — zod's own message
 * already says what was wrong; the attribute is what the author has to find. */
function attributeIssue(issue: z.core.$ZodIssue): string {
  const attribute = issue.path[0];
  return attribute === undefined ? issue.message : `${String(attribute)}: ${issue.message}`;
}
