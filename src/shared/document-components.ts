import * as z from "zod";
import { readLinkTarget, type ReferenceSpan } from "./markdown";

export type TagPlacement = "block" | "inline";

export type TagChildren = "markdown" | "none";

type TagSpec = {
  readonly placement: TagPlacement;
  readonly children: TagChildren;
  readonly attributes: z.ZodObject<z.core.$ZodShape, z.core.$strict>;
  readonly description: string;
  readonly example: string;
};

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

const HeadLocation = TagLocation.refine((location) => location.span.side === "additions", {
  message:
    "reads the file at the review's head, which has no @deletions side — drop the suffix, or show the old lines with <Diff at='…@deletions'>",
});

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

export const COMPARE_MODES = ["diff", "side"] as const;
export type CompareMode = (typeof COMPARE_MODES)[number];

export type LocationRule = "hunk" | "head" | "lines";

export type LocatedAttribute = {
  attribute: string;
  location: TagLocation;
  rule: LocationRule;
};

const MAX_TITLE_LENGTH = 120;

export const CALLOUT_TONES = ["note", "risk", "decision", "question"] as const;
export type CalloutTone = (typeof CALLOUT_TONES)[number];

const MAX_CHAPTER_LABEL_LENGTH = 200;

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

export type TagAttributes<N extends TagName> = z.output<(typeof DOCUMENT_TAGS)[N]["attributes"]>;

export type DocumentTag = { [N in TagName]: { name: N; attributes: TagAttributes<N> } }[TagName];

export const TAG_NAMES = Object.keys(DOCUMENT_TAGS) as TagName[];

export function isTagName(name: string): name is TagName {
  return Object.hasOwn(DOCUMENT_TAGS, name);
}

export const RawAttribute = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("literal"), name: z.string(), value: z.string() }),
  z.object({ kind: z.literal("valueless"), name: z.string() }),
  z.object({ kind: z.literal("expression"), name: z.string() }),
  z.object({ kind: z.literal("spread") }),
]);
export type RawAttribute = z.infer<typeof RawAttribute>;

export const RawTag = z.object({
  name: z.string().nullable(),
  placement: z.enum(["block", "inline"]),
  attributes: z.array(RawAttribute),
  hasChildren: z.boolean(),
});
export type RawTag = z.infer<typeof RawTag>;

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

export type TagReading =
  | { ok: true; tag: DocumentTag }
  | { ok: false; name: string | null; issue: TagIssue };

const STYLE_ATTRIBUTES = new Set(["class", "className", "style"]);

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
  return { ok: true, tag: { name, attributes: parsed.data } as DocumentTag };
}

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

export type NamedChapter = { attribute: string; label: string };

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

export type NamedFinding = { attribute: string; location: TagLocation };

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

type AnchoredComment = { file: string; side: string; startLine: number; endLine: number };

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

export function chapterMatches<T extends { label: string }>(
  layers: readonly T[],
  label: string,
): T[] {
  return layers.filter((layer) => layer.label === label);
}

function rowOf(name: TagName): TagSpec {
  return DOCUMENT_TAGS[name];
}

function attributeIssue(issue: z.core.$ZodIssue): string {
  const attribute = issue.path[0];
  return attribute === undefined ? issue.message : `${String(attribute)}: ${issue.message}`;
}
