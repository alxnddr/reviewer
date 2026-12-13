import * as z from "zod";
import {
  ARTIFACT_JSON_FORMAT,
  parseArtifactBytes,
  walkLayerInputs,
  type AnchorSpan,
  type ReviewArtifact,
  type ReviewComment,
  type ReviewLayerInput,
  type ReviewSide,
} from "../shared/review";
import { resolveAnchor } from "../shared/diff/anchor";
import { hunkSpan } from "../shared/diff/walk";
import {
  ANALYSIS_CACHE_KEY,
  filesByAnchorPath,
  parsePatch,
  type PatchFile,
} from "../shared/diff/patch";
import {
  parseMarkdown,
  placeSpelling,
  proseReferences,
  treeReferences,
  type MalformedForm,
  type ProseReferences,
  type ReferenceSpan,
} from "../shared/markdown";
import {
  documentTags,
  nestedLinks,
  parseDocument,
  rawTagOf,
  type DocumentLinkKind,
} from "../shared/document";
import {
  chapterMatches,
  findingMatches,
  findingOverlaps,
  isTagName,
  readTag,
  tagChapters,
  tagFindings,
  tagLocations,
  type DocumentTag,
  type LocatedAttribute,
  type TagIssue,
  type TagName,
} from "../shared/document-components";
import {
  diagramFences,
  type DiagramCheckers,
  type DiagramFinding,
  type DiagramLanguage,
} from "../shared/diagrams";
import { isHeadPath, type HeadLookup } from "../shared/head-file";
import { MAX_LAYER_DEPTH } from "../shared/layers";
import type { Root } from "mdast";
import { OVERVIEW_WORD_BUDGET, overviewProseWords } from "./review-words";

// The pre-handoff check an agent runs on a `.reviewer.json` before giving it over. It reuses
// the review domain rather than re-deriving it: the *same* `resolveAnchor`/`parsePatch`/
// `parseMarkdown` the app anchors and renders with — run in **derived** mode against
// the review's diff, so a pass provably implies "it opens in Reviewer with zero manual
// fixing"; a re-implemented checker would drift and break that guarantee. Split into two pure
// steps: `parseReviewArtifact` turns untrusted bytes into a typed artifact (or schema
// problems), and `validatePlacement` places every anchor against a diff the caller supplies —
// the CLI captures it at emit time and re-derives it from the artifact's own repo/refs
// afterward, so the same check runs whether the diff is embedded/frozen or freshly derived.
// Pure and I/O-free: the CLI shell owns the filesystem read, the git spawn, and
// `process.exit`; this module only decides.
//
// The document tier (`shared/document.ts`: the overview body and layer descriptions, which may
// carry component tags) is checked here too, by the same parser the renderer draws it with:
// a field that does not parse, and a tag the catalog would not draw, are problems located by
// line and column *within that field's string*. Advice that does not make an artifact wrong —
// an overview body past its word budget — is a `ValidationWarning` instead, a separate channel
// that never moves the exit code (`reviewWarnings`).
//
// A diagram fence in that tier is checked by a drawer this module never imports: the CLI shell
// hands one in per language (`ValidationDeps`, built by `cli/diagrams.ts`), because `src/tools/`
// is bundled into the window and a diagram library imported here would ride into its entry
// chunk. A source the drawer cannot draw is a problem (`diagramInvalid`); what it draws but
// finds fault with is a warning (`diagramFinding`). A language with no checker — every language
// when the caller passes none — is drawn by the app and not gated. A checker is synchronous even
// where its library is not (`mermaid.parse` is async): the shell resolves those verdicts before
// it calls in (`cli/diagrams.ts`), so this module stays a pure function the window can run.
//
// Code *outside* the diff is checked the same way: through a lookup the shell hands in
// (`ValidationDeps.head`, built by `cli/head-files.ts` with git), which reads a file at the
// review's head (`shared/head-file.ts`). A reference to a file the diff does not carry, and a
// `<Code>` location, must name a file present there and lines inside its length. Without a
// lookup a reference outside the diff is refused as it always was (`unresolvedLink`), and a
// `<Code>` cannot be checked at all, so it is refused as unreadable — a gate with nothing to read
// the head from cannot promise the app will have it either. A `<Compare>` side may be either kind
// of place (`LocationRule` `lines`): lines inside one hunk, read from the diff, else lines at the
// head.
//
// A `<Chapter>` names a layer by its label, and is held to the one rule the app links it by
// (`chapterMatches`): exactly one layer carries that label. The artifact's own outline is the
// whole of what it is checked against — no diff, no git. A `<Finding>` names a comment by its
// anchor, the same way (`findingMatches`): exactly one comment carries it, checked against the
// artifact's own comments and nothing else. Exact only — `findingMatches` says why the app
// cannot follow an overlap — so a place overlapping a comment's lines is refused with that
// comment's anchor to copy, which is the whole of the convenience an overlap rule would have bought.

/** Which prose a reference problem was found in: the overview's body, which sits under no
 * layer to name; one layer's description, named by the same ordinal path every other
 * layer problem uses; or one comment's `postable`, named by its anchor — the locator every
 * other comment problem reports, since a wire comment carries no identity of its own.
 *
 * A closed union rather than a nullable `layer`, so no locator can be built empty — the
 * reason the two link problems used to be two variants. One `site` on three rules is three
 * variants instead of nine, and every new rule about prose inherits every tier rather than
 * choosing to support one.
 *
 * A comment's `body` is deliberately not a site: the app draws every reference on a comment
 * inert (`CommentBody` passes `Markdown` no `links`), so a dead one there costs the reader
 * nothing a live one would have given them. Its `postable` is held to the artifact's rule
 * because it leaves the app — posted, a dead reference is a broken link in front of the
 * change's author. */
export type ProseSite =
  | { at: "overview" }
  | { at: "layer"; layer: string }
  | { at: "comment"; anchor: AnchorSpan };

/** The prose sites in the *document* tier — the two that may carry component tags, and so the
 * two a tag or a syntax problem can be found in. A `postable` is comment tier (it is posted to
 * GitHub, which draws no tag), so it is not one of these by construction. */
export type DocumentSite = Extract<ProseSite, { at: "overview" | "layer" }>;

/** One hunk an anchor could have been placed in: inclusive, in its side's own line numbers. */
export type PlaceableSpan = { startLine: number; endLine: number };

/** Why lines read at the review's head (`shared/head-file.ts`) are not there to show. A closed
 * union, so each reason's sentence is a compile-time obligation:
 *
 * - `absent`: no file at that path at the head — never there, deleted by the change, or the old
 *   name of a file it renamed.
 * - `binary`: the file is there but is not text, so it has no lines a range could name.
 * - `beyond`: the range runs past the file's last line; `lines` is how many it has.
 * - `tooLarge`: the file is `bytes` long, past the `limit` a git read returns — the app's read
 *   would overflow the same cap, so its lines could not be drawn. Refused whether or not the
 *   reference names lines: the app's reader would only say it could not read the file.
 * - `oldSide`: the span names the pre-change side (`@deletions`) of a file read at the head,
 *   which has one text and so one side. Refused rather than read as the head's lines, because
 *   everything downstream of the gate takes `@deletions` at its word: a `postable` reference
 *   with it leaves the app as an unlinked location "(before this change)"
 *   (`shared/postable-comment.ts`), which for an unchanged file is false. (`<Code>`'s schema
 *   refuses the suffix before this is reached; the arm is the reference's.)
 * - `noCheckout`: the gate was given nothing to read the head with (an embedded review checked
 *   away from its repository), so it cannot say the lines exist — and the app, which reads them
 *   the same way, would not be able to draw them either. */
export type HeadMiss =
  | { why: "absent" }
  | { why: "binary" }
  | { why: "beyond"; lines: number }
  | { why: "tooLarge"; bytes: number; limit: number }
  | { why: "oldSide" }
  | { why: "noCheckout" };

/** One reason an artifact is not ready to hand over. Each variant carries enough
 * locator for the authoring agent to find and fix the offending anchor, range, or
 * link — illegal states (e.g. a comment problem with no line range) can't be built.
 *
 * A layer is named by its **ordinal path** (`"4.2.1"`), not an id: layers are authored
 * nested and carry no identity, so the locator that helps is the position in the array the
 * author wrote — which is also the section number the app will show for that row. */
export type ValidationProblem =
  | { kind: "invalidJson"; message: string }
  | { kind: "schema"; path: string; message: string }
  | { kind: "missingPatch" }
  /** The three `…Outdated` kinds carry `nearestHunks` — where on that file and side an anchor
   * *would* place — because the locator alone says what is wrong and not what is right: the
   * author's next move was `rvw diff`, a whole round trip and the diff's bytes again, to read
   * off the two numbers that are already in hand here. On a layer range `null` means the file
   * is not in the diff at all, which is a different fix from moving the lines. */
  | { kind: "commentAnchorOutdated"; anchor: AnchorSpan; nearestHunks: PlaceableSpan[] }
  | { kind: "commentFileAbsent"; anchor: AnchorSpan }
  /** `range` is the range's 1-based position in that layer's own `ranges` — the ordinal
   * names the layer, and a layer of five ranges on one file would otherwise leave the author
   * matching line numbers to find which one to move. */
  | {
      kind: "layerRangeOutdated";
      layer: string;
      range: number;
      anchor: AnchorSpan;
      nearestHunks: PlaceableSpan[] | null;
    }
  /** A draft's whole-file range (`{ "file": path }`, `tools/whole-file-ranges.ts`) that `rvw
   * emit` could not expand: the file is not in the diff — `renamedTo` names the new path when
   * the one written is a renamed file's old one, which is the commonest way to get here — or it
   * is, but carries no line to range over (a binary, a pure rename, a mode change). `range` is
   * the 1-based position the author wrote it at, like `layerRangeOutdated`'s. Never produced by
   * `rvw check`: a written artifact only ever holds the expanded form. */
  | {
      kind: "wholeFileRange";
      layer: string;
      range: number;
      file: string;
      miss: { why: "absent"; renamedTo: string | null } | { why: "noLines" };
    }
  /** What is left of the outline contract once `children` carries the shape: an outline no
   * deeper than the reader can follow, in which every layer reaches some code — its own, or
   * its children's. A chain past the cap reports once, at its shallowest offender — the one
   * layer there is to unnest — so `depth` is always exactly one past the cap. */
  | { kind: "nestingTooDeep"; layer: string; depth: number }
  | { kind: "layerWalksNothing"; layer: string }
  /** The overview's `because`, the reason for a verdict, on an overview with no `verdict`: a page
   * that draws the reason inside the verdict has nowhere to put it. A gate problem rather than a
   * schema rule, because a reader must still open such a file (`ReviewOverview` says why). */
  | { kind: "becauseWithoutVerdict" }
  /** A reference naming a file this diff does not carry: the app renders it muted and
   * dead, so the gate refuses it. `url` is the target as written, line suffix included, so the
   * report quotes the link the author has to find; `path` is the file it named. */
  | { kind: "unresolvedLink"; site: ProseSite; label: string; url: string; path: string }
  /** A reference whose *line* range no hunk covers. The file is here; the lines are not —
   * a distinct fix from the above, and the one thing no interchange format's "related
   * location" is: a second place in the change, proven to exist in it. */
  | {
      kind: "referenceOutdated";
      site: ProseSite;
      anchor: AnchorSpan;
      nearestHunks: PlaceableSpan[];
    }
  /** A target that reached for the line grammar and missed (`src/app.ts:abc`), or a path
   * behind a reference-style definition (`[r]: src/app.ts`), which no reader of references
   * resolves — `why` says which (`MalformedForm`), because the two are fixed differently.
   * Reported with the target as written, because the thing to fix is those characters —
   * reading the suffix as part of the filename instead would report a file the author never
   * named. */
  /** A reference to a file the diff does not carry, read at the review's head (`rev`) and not
   * found there as written — the outside-the-diff counterpart of `unresolvedLink` and
   * `referenceOutdated` together, since for a file outside the diff "is it there" and "are the
   * lines there" are one read. Reported only when the shell handed the gate a head to read
   * (`ValidationDeps.head`); without one, a reference outside the diff is `unresolvedLink`. */
  | {
      kind: "referenceNotAtHead";
      site: ProseSite;
      label: string;
      url: string;
      path: string;
      rev: string;
      miss: Exclude<HeadMiss, { why: "noCheckout" }>;
    }
  | {
      kind: "malformedReference";
      site: ProseSite;
      label: string;
      url: string;
      why: MalformedForm;
    }
  /** A document-tier field the parser cannot read — an unclosed tag, a stray `<`, raw HTML.
   * `line`/`column` are 1-based within the field's own string. The app would draw such a field
   * as plain markdown with every tag shown as text, which is not what its author wrote. */
  | { kind: "documentSyntax"; site: DocumentSite; line: number; column: number; message: string }
  /** A tag the catalog would not draw, located where it opens: `tag` is the name as written
   * (null for a fragment), `issue` the catalog's reason (`readTag`). */
  | {
      kind: "documentTag";
      site: DocumentSite;
      line: number;
      column: number;
      tag: string | null;
      issue: TagIssue;
    }
  /** A tag the catalog draws whose location attribute names lines the diff cannot show — the
   * tag's counterpart of `referenceOutdated`, located where the tag opens and quoting the
   * attribute, because the fix is in those characters. `nearestHunks` is null when the file is
   * not in the diff at all, which is a different fix from moving the lines. */
  | {
      kind: "tagLocationOutdated";
      site: DocumentSite;
      line: number;
      column: number;
      tag: TagName;
      attribute: string;
      anchor: AnchorSpan;
      nearestHunks: PlaceableSpan[] | null;
    }
  /** A tag whose location is read at the review's head (`LocationRule` `head`: a `<Code>`) and
   * names lines that are not there — located where the tag opens, quoting the attribute, like
   * `tagLocationOutdated`. `rev` is the commit read, null when there was none to read. */
  | {
      kind: "tagLocationNotAtHead";
      site: DocumentSite;
      line: number;
      column: number;
      tag: TagName;
      attribute: string;
      anchor: AnchorSpan;
      rev: string | null;
      miss: HeadMiss;
    }
  /** A diagram fence its drawer cannot draw, with the drawer's own sentence. `line` is within the
   * field's string — the source line the drawer named, counted from the fence — or the fence's
   * own line when it named none; `column` is the column the drawer named on that line (mermaid
   * names one), else where the fence opens. The app would show the fence's source and a "not
   * drawn" line in place of the picture. */
  | {
      kind: "diagramInvalid";
      site: DocumentSite;
      line: number;
      column: number;
      language: DiagramLanguage;
      message: string;
    }
  /** A tag naming a chapter (`<Chapter label>`) by a label that is not exactly one layer's —
   * `layers` lists the ordinals of the layers that carry it: none, or more than one. `nearest`
   * is a label that differs only in case or spacing, the likeliest slip, else null. Located where
   * the tag opens, quoting the attribute, like every tag problem. */
  | {
      kind: "chapterUnresolved";
      site: DocumentSite;
      line: number;
      column: number;
      tag: TagName;
      attribute: string;
      label: string;
      layers: string[];
      nearest: string | null;
    }
  /** A tag naming a comment by its anchor (`<Finding at>`) that does not match exactly one —
   * `matches` are the anchors of the comments it matched (none, or more than one on the very
   * same anchor, by `findingMatches`' exact rule). When it matched none, `overlapping` are the
   * anchors of the comments whose lines it overlaps — the ones the author most likely meant,
   * offered to copy — and, when it overlaps none either, `onFile` those of the comments on that
   * file and side, so the hint can say where the comments there are. Located where the tag
   * opens, quoting the attribute, like every tag problem. */
  | {
      kind: "findingUnresolved";
      site: DocumentSite;
      line: number;
      column: number;
      tag: TagName;
      attribute: string;
      anchor: AnchorSpan;
      matches: AnchorSpan[];
      overlapping: AnchorSpan[];
      onFile: AnchorSpan[];
    }
  /** Something a reader follows written inside another — a reference or a `<Chapter>` in a
   * `<Chapter>`'s words, a `<Chapter>` inside a `[label](…)` (`nestedLinks` says why each is
   * refused). Located where the inner one opens. */
  | {
      kind: "linkInLink";
      site: DocumentSite;
      line: number;
      column: number;
      inner: DocumentLinkKind;
      outer: DocumentLinkKind;
    };

/** What the gate is handed by the shell that runs it — the checks that need something this pure
 * module must not import or must not do. Every member is optional, so the validator's own
 * tests, and any caller with nothing to hand in, check everything else exactly as before:
 *
 * - `diagrams`: a drawer per diagram language; absent, a diagram is not gated.
 * - `head`: a read of a file at the review's head (`shared/head-file.ts`); absent, a reference
 *   outside the diff is refused as `unresolvedLink`, and a `<Code>` as `noCheckout`. */
export type ValidationDeps = { diagrams?: DiagramCheckers; head?: HeadLookup };

/** Advice about an artifact that is otherwise ready: printed by `rvw`, never a reason to
 * refuse, so it changes no exit code (the 0/1/2 contract stays exactly what it was). A closed
 * union like `ValidationProblem`, so `describeWarning` owes every kind a sentence. */
export type ValidationWarning =
  /** The overview body is past the length a reader reads before starting on the diff. */
  | { kind: "overviewLong"; words: number; budget: number }
  /** A code figure (`<Diff>`, `<Code>`, `<Compare>`) longer than a figure — located like a tag
   * problem, since the fix is the range in that tag. For a `<Compare>`, `lines` is its longer
   * side. */
  | {
      kind: "sliceLong";
      tag: CodeFigureTag;
      site: DocumentSite;
      line: number;
      column: number;
      lines: number;
      budget: number;
    }
  /** Something a diagram's drawer found about a picture it did draw (`DiagramFinding`), located
   * at the source line it is about, within the field's string. */
  | {
      kind: "diagramFinding";
      site: DocumentSite;
      line: number;
      column: number;
      language: DiagramLanguage;
      finding: DiagramFinding;
    };

/** The tags that draw code, and so have a length a figure can outgrow. */
export type CodeFigureTag = "Diff" | "Code" | "Compare";

export type ValidationReport = { ok: true } | { ok: false; problems: ValidationProblem[] };

/** Untrusted bytes turned into a typed artifact, or the schema problems that stopped it —
 * the parse-don't-trust step every CLI verb runs before it can place an anchor. */
export type ParsedArtifact =
  | { ok: true; artifact: ReviewArtifact }
  | { ok: false; problems: ValidationProblem[] };

/** Untrusted artifact bytes → a typed artifact, or every reason it could not parse. Never
 * throws: malformed JSON and schema violations are reported as typed problems (the input is
 * untrusted). Placement is not checked here — the caller supplies the diff to place against
 * (`validatePlacement`), which the CLI re-derives from the artifact's own repo/refs.
 *
 * The parse itself is `parseArtifactBytes` (shared), the author's strict parse: a key the review
 * has no place for is a problem here, where the app's readers drop it and say so
 * (`parseArtifactTolerantly`). This is the reader of that seam that keeps every issue, and
 * projecting them here is what it exists for. */
export function parseReviewArtifact(bytes: string): ParsedArtifact {
  const parsed = parseArtifactBytes(bytes);
  if (!parsed.ok) {
    // Can't anchor an artifact we couldn't parse — report every issue and stop.
    return { ok: false, problems: parsed.issues.map(problemOfIssue) };
  }

  // Structure is checked here, with the parse: it needs no diff, and an artifact whose
  // layers do not form a legal outline is not ready to hand over however well its anchors
  // place. The app reads a broken outline as flat rather than refusing to open — this is
  // the seam that keeps one from ever being emitted.
  const structural = validateOutline(parsed.artifact.layers);
  if (structural.length > 0) {
    return { ok: false, problems: structural };
  }

  return { ok: true, artifact: parsed.artifact };
}

/** One parse issue in the report's own vocabulary. Bytes that were never a JSON document are
 * their own problem kind — an authoring agent that wrote a trailing comma has nothing to do
 * with a *path* in a document that does not exist, so it is told that plainly rather than
 * handed a schema problem rooted at `(root)`.
 *
 * The locator is zod's own `toDotPath` rather than a `join(".")`: it brackets array indices
 * (`comments[0].side`) and escapes a key that contains a dot, so the path an authoring agent
 * reads back names exactly one place in the document. `rvw emit` reads its draft's JSON step
 * (`parseJsonDocument`) through this too, so a draft too deep to read is refused in the words
 * `rvw check` uses for an artifact. */
export function problemOfIssue(issue: z.core.$ZodIssue): ValidationProblem {
  return issue.code === "invalid_format" && issue.format === ARTIFACT_JSON_FORMAT
    ? { kind: "invalidJson", message: issue.message }
    : { kind: "schema", path: z.core.toDotPath(issue.path), message: issue.message };
}

/** What is left of the outline contract once the outline is a real tree on the wire:
 *
 * - it is at most `MAX_LAYER_DEPTH` levels deep, and
 * - every layer reaches some code — its own ranges, or a descendant's.
 *
 * The three rules this used to also carry — a `parent` naming a real layer, a `parent`
 * chain that terminates, and the array being the tree in document order — are gone because
 * `children` makes all three unrepresentable, not because they stopped mattering. What
 * remains is what nesting cannot say: a depth a reader can still follow, and a group with
 * an actual review behind it (a layer that walks nothing at all is an outline entry naming
 * a part of the change that does not exist). Ranges on a parent are *allowed* — a layer's
 * extent is its own ranges plus its descendants', one rule at every level — so nothing here
 * has to arbitrate between the two. */
export function validateOutline(layers: readonly ReviewLayerInput[]): ValidationProblem[] {
  const problems: ValidationProblem[] = [];
  const reaching = reachingLayers(layers);

  for (const { layer, ordinal, depth } of walkLayerInputs(layers)) {
    // Only the *shallowest* layer past the cap, which is always the one at exactly
    // `MAX_LAYER_DEPTH + 1`: everything below it is too deep only because this one is, so
    // reporting each would turn one authoring mistake into a problem per layer for an agent
    // that has a single chain to unnest.
    if (depth === MAX_LAYER_DEPTH + 1) {
      problems.push({ kind: "nestingTooDeep", layer: ordinal, depth });
    }
    if (!reaching.has(layer)) {
      problems.push({ kind: "layerWalksNothing", layer: ordinal });
    }
  }

  return problems;
}

/** What is wrong with an overview's keys that its schema admits: a `because` with no `verdict` to
 * give the reason for. It takes the two keys alone, as strings, so it can judge a `review.md` the
 * strict read refuses, one with no body yet among them, whose keys never reach an artifact: a
 * verdict the enum refuses is still a verdict to this rule, and its own problem says the rest.
 * `validatePlacement` runs it for every gate that reads (a draft's, a sealed folder's, a
 * `.reviewer.json`'s); `cli/review-source.ts`'s `overviewKeyProblems` runs it on the front matter
 * for `rvw add overview` before it writes, and for `check` and `emit` when the read refuses. */
export function validateOverview(keys: {
  readonly verdict?: string | undefined;
  readonly because?: string | undefined;
}): ValidationProblem[] {
  return keys.because !== undefined && keys.verdict === undefined
    ? [{ kind: "becauseWithoutVerdict" }]
    : [];
}

/** The layers that reach code — their own ranges, or a descendant's — collected in one
 * post-order pass, so the answer for a parent is read off the answers its children already
 * recorded rather than re-walked from it. Asking each node to re-walk its own subtree instead
 * costs the sum of every subtree's size — one full walk per level of nesting — and the depth
 * cap is a rule this pass runs to *enforce*, not one it may assume holds, so the outline that
 * turns that into a quadratic walk is exactly the over-nested one it is here to diagnose. No
 * short-circuit on the children: every one of them has to be visited to record *its* answer,
 * which the caller needs too. */
function reachingLayers(layers: readonly ReviewLayerInput[]): ReadonlySet<ReviewLayerInput> {
  const reaching = new Set<ReviewLayerInput>();
  const visit = (layer: ReviewLayerInput): boolean => {
    let reaches = layer.ranges.length > 0;
    for (const child of layer.children) {
      reaches = visit(child) || reaches;
    }
    if (reaches) {
      reaching.add(layer);
    }
    return reaches;
  };
  for (const layer of layers) {
    visit(layer);
  }
  return reaching;
}

/** Every reason a parsed artifact's anchors would not place against `patch`, or `[]` when
 * they all do. The `patch` is the review's diff — captured at emit time, re-derived from the
 * artifact's own repo/refs afterward, or a rare embedded frozen patch; this places against
 * whichever the caller resolved. Carrying a diff is a property of the parsed content, not the
 * bytes' length: a patch that parses to no file describes no change (absent, empty, or prose
 * that was never a diff), so there is nothing to place against — the root `missingPatch`
 * problem, not a silent pass. It also runs `validateOverview`, which needs no diff, because this
 * is the one pass every gate runs on a review that reads. */
export function validatePlacement(
  artifact: ReviewArtifact,
  patch: string,
  deps: ValidationDeps = {},
): ValidationProblem[] {
  const files = parsePatch(patch, ANALYSIS_CACHE_KEY);
  if (files.length === 0) {
    return [{ kind: "missingPatch" }];
  }

  const byPath = new Map(files.map((file) => [file.path, file]));
  const problems: ValidationProblem[] = [];
  // Every layer, flat and named by its ordinal — what a `<Chapter label>` is resolved against.
  const chapters: Chapter[] = walkLayerInputs(artifact.layers).map(({ layer, ordinal }) => ({
    label: layer.label,
    ordinal,
  }));
  const fields: FieldContext = { byPath, deps, chapters, comments: artifact.comments };

  // The overview's prose runs through the same parser and the same reference rules as a
  // layer description — it is the same document tier, rendered by the same
  // component, so a link the app would render dead fails the gate here too.
  if (artifact.overview !== undefined) {
    collectDocumentProblems({ at: "overview" }, artifact.overview.body, fields, problems);
    problems.push(...validateOverview(artifact.overview));
  }

  // A comment places the way the app's comment surface places it, and there a file
  // answers to both of its names (`filesByAnchorPath`): an anchor authored before a
  // rename hosts on the renamed file, so calling its file absent would fail a review
  // the app renders correctly. Only the comments read through it — a layer range on a
  // pre-rename path is still a real failure, because the app's layer scroll finds a
  // layer's file by its current path alone, and a gate that passed what the app cannot
  // show would be worse than one that fails what it can.
  const commentFiles = filesByAnchorPath(files);
  for (const comment of artifact.comments) {
    const file = commentFiles.get(comment.file);
    if (file === undefined) {
      problems.push({ kind: "commentFileAbsent", anchor: pickAnchor(comment) });
      continue;
    }
    if (resolveAnchor(comment, { kind: "derived", file: file.fileDiff }).status === "outdated") {
      problems.push({
        kind: "commentAnchorOutdated",
        anchor: pickAnchor(comment),
        nearestHunks: nearestHunks(file, comment),
      });
    }
  }

  // A comment's `postable` is the one comment prose the gate reads (`ProseSite` says why).
  // Checked whether or not the comment itself placed: its references are their own claims
  // about the diff, and a draft that fixes one problem at a time should hear about both.
  for (const comment of artifact.comments) {
    if (comment.postable !== undefined) {
      collectReferenceProblems(
        { at: "comment", anchor: pickAnchor(comment) },
        proseReferences(comment.postable),
        byPath,
        deps,
        problems,
      );
    }
  }

  // Depth-first, so a problem's ordinal names the layer the same way the outline will.
  for (const { layer, ordinal } of walkLayerInputs(artifact.layers)) {
    // Empty `ranges` is a valid parent rollup, not a "nothing
    // placed" failure: the loop simply has no range to check.
    for (const [index, range] of layer.ranges.entries()) {
      const file = byPath.get(range.file) ?? null;
      const resolution = resolveAnchor(range, { kind: "derived", file: file?.fileDiff ?? null });
      if (resolution.status === "outdated") {
        problems.push({
          kind: "layerRangeOutdated",
          layer: ordinal,
          range: index + 1,
          anchor: pickAnchor(range),
          nearestHunks: file === null ? null : nearestHunks(file, range),
        });
      }
    }
    if (layer.description !== undefined) {
      collectDocumentProblems({ at: "layer", layer: ordinal }, layer.description, fields, problems);
    }
  }

  return problems;
}

/** A `[label](path)` link whose target is a path is an explicit navigation target; a path
 * not in the diff renders muted and dead, which the validator promotes to a hard error. A
 * web link is not a file reference and is left alone — it opens in the browser. A
 * `` `code` `` span is *not* checked either: inline code is ordinarily prose (a symbol
 * name), and its file-chip promotion is an opt-in nicety — flagging every non-file
 * span would reject legitimate descriptions, breaking the "zero manual fixing" bar.
 *
 * A `path:12` reference is held to one rule more: the line range is placed by the *same*
 * `resolveAnchor` a comment anchor is, against the same file, in derived mode — so a
 * reference that survives this is a second location the reader can actually be sent to,
 * and the drift that strands a comment strands a reference identically rather than
 * scrolling the reader to a line that moved. The path is looked up by its current name
 * only, exactly as a layer range is: the reference chip navigates through the same
 * path-keyed item the layer scroll does, and a gate that passed what the app cannot show
 * would be worse than one that fails what it can.
 *
 * A path the diff does not carry is read at the review's head instead, when the shell handed
 * the gate a way to (`ValidationDeps.head`): the file is unchanged, so its one text is there,
 * and the app opens those lines in a reader of their own rather than in the diff. It must exist
 * there and the lines must be inside it (`headMiss`), and the span may not say `@deletions`: an
 * unchanged file has no pre-change side, and a postable that claimed one would reach GitHub as
 * an unlinked "before this change" location (`HeadMiss` `oldSide`). */
function collectReferenceProblems(
  site: ProseSite,
  { references, malformed }: ProseReferences,
  byPath: ReadonlyMap<string, PatchFile>,
  deps: ValidationDeps,
  problems: ValidationProblem[],
): void {
  for (const reference of malformed) {
    problems.push({
      kind: "malformedReference",
      site,
      label: reference.label,
      url: reference.url,
      why: reference.why,
    });
  }
  for (const reference of references) {
    const file = byPath.get(reference.path);
    if (file === undefined && deps.head !== undefined) {
      const miss = headMiss(deps.head, reference.path, reference.span);
      if (miss !== undefined && miss.why !== "noCheckout") {
        problems.push({
          kind: "referenceNotAtHead",
          site,
          label: reference.label,
          url: reference.url,
          path: reference.path,
          rev: deps.head.rev,
          miss,
        });
      }
      continue;
    }
    if (file === undefined) {
      problems.push({
        kind: "unresolvedLink",
        site,
        label: reference.label,
        url: reference.url,
        path: reference.path,
      });
      continue;
    }
    if (reference.span === null) {
      continue;
    }
    const anchor = { file: reference.path, ...reference.span };
    if (resolveAnchor(anchor, { kind: "derived", file: file.fileDiff }).status === "outdated") {
      problems.push({
        kind: "referenceOutdated",
        site,
        anchor: pickAnchor(anchor),
        nearestHunks: nearestHunks(file, anchor),
      });
    }
  }
}

/** A layer as a `<Chapter>` is resolved against it: its label, and the ordinal a report names
 * it by. */
type Chapter = { label: string; ordinal: string };

/** What every document-tier field is checked against, gathered once per artifact. */
type FieldContext = {
  byPath: ReadonlyMap<string, PatchFile>;
  deps: ValidationDeps;
  chapters: readonly Chapter[];
  /** The artifact's comments, as written — what a `<Finding>` is matched against. */
  comments: readonly ReviewComment[];
};

/** One document-tier field: whether it parses, whether every tag in it is one the catalog
 * draws, and its references — the last over whichever tree the app would actually draw. When
 * the field does not parse the renderer falls back to the comment tier, so its references are
 * read that way: a draft with a stray `<` and a dead link hears about both in one round, and
 * the link it hears about is the one the fallback would have shown dead. Its diagrams are read
 * from that same tree, for the same reason: the fallback still draws them. */
function collectDocumentProblems(
  site: DocumentSite,
  prose: string,
  { byPath, deps, chapters, comments }: FieldContext,
  problems: ValidationProblem[],
): void {
  const parsed = parseDocument(prose);
  if (!parsed.ok) {
    problems.push({ kind: "documentSyntax", site, ...parsed.failure });
    collectReferenceProblems(site, proseReferences(prose), byPath, deps, problems);
    collectDiagramProblems(site, parseMarkdown(prose), deps, problems);
    return;
  }
  collectDiagramProblems(site, parsed.tree, deps, problems);
  for (const tag of documentTags(parsed.tree)) {
    const reading = readTag(rawTagOf(tag));
    const line = tag.position?.start.line ?? 1;
    const column = tag.position?.start.column ?? 1;
    if (!reading.ok) {
      problems.push({
        kind: "documentTag",
        site,
        line,
        column,
        tag: reading.name,
        issue: reading.issue,
      });
      continue;
    }
    for (const located of tagLocations(reading.tag)) {
      const problem = locationProblem(located, byPath, deps);
      if (problem !== undefined) {
        problems.push({
          site,
          line,
          column,
          tag: reading.tag.name,
          attribute: located.attribute,
          anchor: locatedAnchor(located),
          ...problem,
        });
      }
    }
    for (const named of tagChapters(reading.tag)) {
      const matches = chapterMatches(chapters, named.label);
      if (matches.length !== 1) {
        problems.push({
          kind: "chapterUnresolved",
          site,
          line,
          column,
          tag: reading.tag.name,
          attribute: named.attribute,
          label: named.label,
          layers: matches.map((chapter) => chapter.ordinal),
          nearest: matches.length === 0 ? nearestChapter(chapters, named.label) : null,
        });
      }
    }
    for (const named of tagFindings(reading.tag)) {
      const matches = findingMatches(comments, named.location);
      if (matches.length !== 1) {
        const anchor = { file: named.location.path, ...named.location.span };
        const overlapping =
          matches.length === 0
            ? findingOverlaps(comments, named.location)
                .map((comment) => pickAnchor(comment))
                .toSorted((a, b) => a.startLine - b.startLine)
                .slice(0, MAX_LISTED_COMMENTS)
            : [];
        problems.push({
          kind: "findingUnresolved",
          site,
          line,
          column,
          tag: reading.tag.name,
          attribute: named.attribute,
          anchor,
          matches: matches.map((comment) => pickAnchor(comment)),
          overlapping,
          onFile:
            matches.length === 0 && overlapping.length === 0
              ? comments
                  .filter((comment) => comment.file === anchor.file && comment.side === anchor.side)
                  .map((comment) => pickAnchor(comment))
                  .toSorted((a, b) => a.startLine - b.startLine)
                  .slice(0, MAX_LISTED_COMMENTS)
              : [],
        });
      }
    }
  }
  for (const nested of nestedLinks(parsed.tree)) {
    problems.push({ kind: "linkInLink", site, ...nested });
  }
  collectReferenceProblems(site, treeReferences(parsed.tree), byPath, deps, problems);
}

/** A layer label that differs from `label` only in case and spacing — the slip a hand-copied
 * label most often makes, and the one a hint can name outright. Null when none does, or when
 * more than one does (a guess between two is not a hint). */
function nearestChapter(chapters: readonly Chapter[], label: string): string | null {
  const fold = (value: string): string => value.trim().replaceAll(/\s+/gu, " ").toLowerCase();
  const wanted = fold(label);
  const near = new Set(
    chapters.filter((chapter) => fold(chapter.label) === wanted).map((chapter) => chapter.label),
  );
  return near.size === 1 ? ([...near][0] ?? null) : null;
}

/** Every diagram fence in a field that its checker cannot draw. A fence whose language has no
 * checker is skipped — not gated, never failed. */
function collectDiagramProblems(
  site: DocumentSite,
  tree: Root,
  deps: ValidationDeps,
  problems: ValidationProblem[],
): void {
  for (const fence of diagramFences(tree)) {
    const check = deps.diagrams?.[fence.language]?.(fence.source);
    if (check !== undefined && !check.ok) {
      problems.push({
        kind: "diagramInvalid",
        site,
        line: check.line === null ? fence.line : fence.line + check.line,
        // A column within the source line lands that far into the field's line, past the
        // fence's own indentation (a fence in a list item is indented, and its content lines
        // with it); with no line, or no column, the fence's opening is the locator.
        column:
          check.line === null || check.column === undefined
            ? fence.column
            : fence.column + check.column - 1,
        language: fence.language,
        message: check.message,
      });
    }
  }
}

/** A tag's location as the anchor it is placed as. */
function locatedAnchor({ location }: LocatedAttribute): AnchorSpan {
  return { file: location.path, ...location.span };
}

/** What is wrong with a tag's location, in the shape of the problem that reports it — the part
 * that differs by rule; the caller adds where the tag is. `undefined` when it can be drawn. One
 * arm per `LocationRule`, so a rule added to the catalog cannot reach a tag unchecked. */
type LocationFault =
  | { kind: "tagLocationOutdated"; nearestHunks: PlaceableSpan[] | null }
  | { kind: "tagLocationNotAtHead"; rev: string | null; miss: HeadMiss };

/** Whether an anchor places inside one hunk of its file, under its current path — the `hunk`
 * rule's test, which `lines` asks first. */
function placesInHunk(file: PatchFile | undefined, anchor: AnchorSpan): boolean {
  return (
    file !== undefined &&
    resolveAnchor(anchor, { kind: "derived", file: file.fileDiff }).status === "placed"
  );
}

/** `hunk` is placed by the *same* `resolveAnchor`, in derived mode, against the file under its
 * current path alone — exactly a layer range's rule and a `path:12` reference's — because the
 * app cuts a `<Diff>` slice out of that file's hunk by that path (`lib/diff/slice.ts`), and a
 * range that straddles two hunks has collapsed lines in the middle that no slice can show.
 *
 * `head` is read at the review's head through the shell's lookup (`headMiss`), the read the app
 * makes to draw a `<Code>` (`components/document/CodeExcerpt.tsx`).
 *
 * `lines` is the two in the order the app reads them (`lib/document-figures.ts`'s
 * `compareSideSource`): a range that places in a hunk is read from the diff; any other is read at
 * the head, which has no `@deletions` side — so an old-side range outside every hunk is reported
 * as the hunk rule reports it, with the hunks it could have named. */
function locationProblem(
  located: LocatedAttribute,
  byPath: ReadonlyMap<string, PatchFile>,
  deps: ValidationDeps,
): LocationFault | undefined {
  const anchor = locatedAnchor(located);
  switch (located.rule) {
    case "hunk": {
      const file = byPath.get(anchor.file);
      if (file === undefined) {
        return { kind: "tagLocationOutdated", nearestHunks: null };
      }
      return resolveAnchor(anchor, { kind: "derived", file: file.fileDiff }).status === "placed"
        ? undefined
        : { kind: "tagLocationOutdated", nearestHunks: nearestHunks(file, anchor) };
    }
    case "head": {
      const miss = headMiss(deps.head, located.location.path, located.location.span);
      return miss === undefined
        ? undefined
        : { kind: "tagLocationNotAtHead", rev: deps.head?.rev ?? null, miss };
    }
    case "lines": {
      const file = byPath.get(anchor.file);
      if (placesInHunk(file, anchor)) {
        return undefined;
      }
      if (anchor.side === "deletions") {
        return {
          kind: "tagLocationOutdated",
          nearestHunks: file === undefined ? null : nearestHunks(file, anchor),
        };
      }
      const miss = headMiss(deps.head, located.location.path, located.location.span);
      return miss === undefined
        ? undefined
        : { kind: "tagLocationNotAtHead", rev: deps.head?.rev ?? null, miss };
    }
  }
}

/** Whether a path, and the lines a span names in it, are there to read at the review's head —
 * `undefined` when they are, else why not. A whole-file reference (`span` null) asks only that
 * the file is there, binary or not: naming an image or a lockfile is a fair thing for prose to
 * do, and the app's reader says it has no lines to show. A path no repository could hold (`..`,
 * absolute) is `absent` without a read. An `unread` answer is the shell's failure, not the
 * review's, and passes here: the shell that saw it refuses to go on (`cli/head-files.ts`). */
function headMiss(
  lookup: HeadLookup | undefined,
  path: string,
  span: ReferenceSpan | null,
): HeadMiss | undefined {
  if (lookup === undefined) {
    return { why: "noCheckout" };
  }
  if (span?.side === "deletions") {
    return { why: "oldSide" };
  }
  if (!isHeadPath(path)) {
    return { why: "absent" };
  }
  const file = lookup.read(path);
  switch (file.kind) {
    case "unread":
      return undefined;
    case "absent":
      return { why: "absent" };
    case "binary":
      return span === null ? undefined : { why: "binary" };
    case "tooLarge":
      return { why: "tooLarge", bytes: file.bytes, limit: file.limit };
    case "text":
      return span === null || span.endLine <= file.lines
        ? undefined
        : { why: "beyond", lines: file.lines };
  }
}

/** The longest code figure — a `<Diff>` slice or a `<Code>` excerpt — in lines of its range,
 * before it is a warning. A slice is a
 * figure set into prose — the few lines that make the point — and past about a screen of code
 * the reader has stopped reading the document and started reading the diff, which is one click
 * away and does it better (folding, search, the comments beside it). Counted off the authored
 * range, not the rows drawn, so the warning needs no diff: the other-side rows a range carries
 * with it (`lib/diff/slice.ts` takes only those facing its lines, plus the rest of a change
 * whose end it reaches) add rows, never the author's intent. */
export const DIFF_SLICE_LINE_BUDGET = 40;

/** Advice about an artifact — nothing here refuses it. Pure, and takes the parsed artifact and
 * the shell's checkers: no current warning needs the diff. */
export function reviewWarnings(
  artifact: ReviewArtifact,
  deps: ValidationDeps = {},
): ValidationWarning[] {
  const warnings: ValidationWarning[] = [];
  if (artifact.overview !== undefined) {
    const words = overviewProseWords(artifact.overview.body);
    if (words > OVERVIEW_WORD_BUDGET) {
      warnings.push({ kind: "overviewLong", words, budget: OVERVIEW_WORD_BUDGET });
    }
    collectTagWarnings({ at: "overview" }, artifact.overview.body, deps, warnings);
  }
  for (const { layer, ordinal } of walkLayerInputs(artifact.layers)) {
    if (layer.description !== undefined) {
      collectTagWarnings({ at: "layer", layer: ordinal }, layer.description, deps, warnings);
    }
  }
  return warnings;
}

/** The style advice about one document-tier field's tags and diagrams. A field that does not
 * parse has nothing to advise on (the gate has already refused it), and a tag the catalog will
 * not draw — or a diagram its drawer cannot — is the gate's problem, not a style question. */
function collectTagWarnings(
  site: DocumentSite,
  prose: string,
  deps: ValidationDeps,
  warnings: ValidationWarning[],
): void {
  const parsed = parseDocument(prose);
  if (!parsed.ok) {
    return;
  }
  for (const fence of diagramFences(parsed.tree)) {
    const check = deps.diagrams?.[fence.language]?.(fence.source);
    for (const finding of check?.ok === true ? check.findings : []) {
      warnings.push({
        kind: "diagramFinding",
        site,
        line: fence.line + finding.line,
        column: fence.column,
        language: fence.language,
        finding,
      });
    }
  }
  for (const tag of documentTags(parsed.tree)) {
    const reading = readTag(rawTagOf(tag));
    const figure = reading.ok ? figureLength(reading.tag) : null;
    if (figure !== null && figure.lines > DIFF_SLICE_LINE_BUDGET) {
      warnings.push({
        kind: "sliceLong",
        tag: figure.tag,
        site,
        line: tag.position?.start.line ?? 1,
        column: tag.position?.start.column ?? 1,
        lines: figure.lines,
        budget: DIFF_SLICE_LINE_BUDGET,
      });
    }
  }
}

/** How long a code figure is, in authored lines — a `<Compare>`'s longer side, since that is
 * the taller column — or null for a tag that draws no code. A `switch` with no `default`, so a
 * new figure tag has to say whether it has a length to outgrow. */
function figureLength(tag: DocumentTag): { tag: CodeFigureTag; lines: number } | null {
  const length = (span: ReferenceSpan): number => span.endLine - span.startLine + 1;
  switch (tag.name) {
    case "Callout":
    case "Chapter":
    case "Finding":
      return null;
    case "Diff":
    case "Code":
      return { tag: tag.name, lines: length(tag.attributes.at.span) };
    case "Compare":
      return {
        tag: tag.name,
        lines: Math.max(length(tag.attributes.left.span), length(tag.attributes.right.span)),
      };
  }
}

/** How many hunks a problem names. A generated file can carry a hundred, and a hint that long
 * is the `rvw diff` output it exists to replace; the few nearest the authored lines are the
 * ones the author meant. */
const MAX_NEAREST_HUNKS = 4;

/** The same-side hunks closest to where the anchor was authored, in file order. Spans are
 * `hunkSpan`'s — the header geometry `resolveAnchor` itself asks — so every span named here
 * is one the gate will accept an anchor inside. A side with no lines in a hunk (additions on
 * a pure deletion) yields an empty span and is left out. */
function nearestHunks(file: PatchFile, anchor: AnchorSpan): PlaceableSpan[] {
  const side: ReviewSide = anchor.side;
  const distance = (span: PlaceableSpan): number =>
    Math.max(0, span.startLine - anchor.endLine, anchor.startLine - span.endLine);
  return file.fileDiff.hunks
    .map((hunk) => hunkSpan(hunk, side))
    .filter((span) => span.end >= span.start)
    .map((span) => ({ startLine: span.start, endLine: span.end }))
    .toSorted((a, b) => distance(a) - distance(b))
    .slice(0, MAX_NEAREST_HUNKS)
    .toSorted((a, b) => a.startLine - b.startLine);
}

/** The locator alone, picked out of whatever anchor-shaped value carried it: a comment also
 * carries its `body` and its `postable`, which are prose the report has no business repeating
 * back — `--json` serializes a problem whole. A layer range is already exactly these four
 * fields and goes through it anyway, so a problem's anchor is the locator and nothing else
 * however the anchor reached here. */
function pickAnchor(source: AnchorSpan): AnchorSpan {
  return {
    file: source.file,
    side: source.side,
    startLine: source.startLine,
    endLine: source.endLine,
  };
}

/** A one-line, human-readable rendering of a problem for the CLI's stderr report.
 * Pure so the effectful shell stays a thin `map` + `write`. */
export function describeProblem(problem: ValidationProblem): string {
  switch (problem.kind) {
    case "invalidJson":
      return `not valid JSON: ${problem.message}`;
    case "schema":
      return `schema: ${problem.path === "" ? "(root)" : problem.path} — ${problem.message}`;
    case "missingPatch":
      return "no diff to place anchors against — the range has no changes";
    case "commentAnchorOutdated":
      return `comment anchor does not place in the diff: ${locator(problem.anchor)}${hunkHint(problem.anchor, problem.nearestHunks)}`;
    case "commentFileAbsent":
      return `comment references a file absent from the diff: ${locator(problem.anchor)}`;
    case "layerRangeOutdated":
      return `layer ${problem.layer}, range ${problem.range} does not place in the diff: ${locator(problem.anchor)}${hunkHint(problem.anchor, problem.nearestHunks)}`;
    case "wholeFileRange":
      return `layer ${problem.layer}, range ${problem.range} names the whole of ${problem.file}, ${wholeFileHint(problem.miss)}`;
    case "nestingTooDeep":
      return `layer ${problem.layer} is ${problem.depth} levels deep — nesting stops at ${MAX_LAYER_DEPTH}`;
    case "layerWalksNothing":
      return `layer ${problem.layer} walks no code: it has no ranges, and nothing under it has any`;
    case "becauseWithoutVerdict":
      return "the overview's because is the reason for a verdict, and it has none — set verdict, or remove because";
    case "unresolvedLink":
      return `${proseAt(problem.site)} links [${problem.label}](${problem.url}) — ${problem.path} is not in the diff`;
    case "referenceOutdated":
      return `${proseAt(problem.site)} references a line range that does not place in the diff: ${locator(problem.anchor)}${hunkHint(problem.anchor, problem.nearestHunks)}`;
    case "referenceNotAtHead":
      return `${proseAt(problem.site)} links [${problem.label}](${problem.url}) — ${problem.path} is not in the diff, so it is read at the head (${revLabel(problem.rev)}): ${headMissHint(problem.miss)}`;
    case "malformedReference":
      return `${proseAt(problem.site)} ${malformedHint(problem.why, problem.label, problem.url)}`;
    case "documentSyntax":
      return `${proseAt(problem.site)} ${problem.line}:${problem.column} does not parse: ${problem.message}${syntaxHint(problem.message)}`;
    case "documentTag":
      return `${proseAt(problem.site)} ${problem.line}:${problem.column} ${tagIssueHint(problem.tag, problem.issue)}`;
    case "tagLocationOutdated":
      return `${proseAt(problem.site)} ${problem.line}:${problem.column} <${problem.tag}> ${problem.attribute} does not place in the diff: ${locator(problem.anchor)}${hunkHint(problem.anchor, problem.nearestHunks)}`;
    case "tagLocationNotAtHead":
      return `${proseAt(problem.site)} ${problem.line}:${problem.column} <${problem.tag}> ${problem.attribute} is read at the head${problem.rev === null ? "" : ` (${revLabel(problem.rev)})`}: ${locator(problem.anchor)} — ${headMissHint(problem.miss)}`;
    case "diagramInvalid":
      return `${proseAt(problem.site)} ${problem.line}:${problem.column} the ${problem.language} diagram does not draw: ${problem.message}`;
    case "chapterUnresolved":
      return `${proseAt(problem.site)} ${problem.line}:${problem.column} <${problem.tag}> ${problem.attribute}='${problem.label}' ${chapterHint(problem.layers, problem.nearest)}`;
    case "findingUnresolved":
      return `${proseAt(problem.site)} ${problem.line}:${problem.column} <${problem.tag}> ${problem.attribute}='${locator(problem.anchor)}' ${findingHint(problem.anchor, problem.matches, problem.overlapping, problem.onFile)}`;
    case "linkInLink":
      return `${proseAt(problem.site)} ${problem.line}:${problem.column} ${linkPhrase(problem.inner)} sits inside ${linkPhrase(problem.outer)} — one click goes one place: a link's words are plain text, so move it out beside the other`;
  }
}

/** A followable thing as a report names it — one arm per `DocumentLinkKind`. */
function linkPhrase(kind: DocumentLinkKind): string {
  switch (kind) {
    case "link":
      return "a [label](…) link";
    case "Chapter":
      return "a <Chapter>";
  }
}

/** Why a chapter label did not name one layer, and the fix. */
function chapterHint(layers: readonly string[], nearest: string | null): string {
  if (layers.length === 0) {
    return nearest === null
      ? "names no layer — write a layer's label exactly as it is in layers[].label"
      : `names no layer — the label is '${nearest}', written exactly`;
  }
  return `names ${layers.length} layers (${layers.join(", ")}) — a chapter is linked by a label one layer carries; make the labels distinct`;
}

/** How many comments a `<Finding>` that matched none lists from its file — the nearest-hunks
 * cap's reason: a file with thirty comments is a list the author reads off the artifact. */
const MAX_LISTED_COMMENTS = 4;

/** Why a `<Finding>`'s place did not name one comment, and the fix. A place overlapping one
 * comment's lines is fixed by copying that comment's anchor, which the hint spells as the tag
 * takes it; overlapping several, by copying the one meant; two comments on the very same anchor
 * cannot be fixed from the tag at all. The single-overlap sentence says "inside" only when the
 * place lies within the comment's lines, and "overlaps" otherwise: `findingOverlaps` returns any
 * overlap, so a place that contains a comment, or straddles its edge, is not inside it, and a
 * hint that says it is sends the author looking for the wrong mistake. */
function findingHint(
  place: AnchorSpan,
  matches: readonly AnchorSpan[],
  overlapping: readonly AnchorSpan[],
  onFile: readonly AnchorSpan[],
): string {
  const spans = (anchors: readonly AnchorSpan[]): string =>
    anchors.map((anchor) => `${anchor.startLine}-${anchor.endLine}`).join(", ");
  if (matches.length > 0) {
    return `matches ${matches.length} comments on that very anchor — a <Finding> cannot tell them apart; merge them, or point the prose at one with a reference instead`;
  }
  const [only] = overlapping;
  if (overlapping.length === 1 && only !== undefined) {
    const relation =
      place.startLine >= only.startLine && place.endLine <= only.endLine
        ? "it is inside"
        : "it overlaps";
    return `is no comment's anchor — ${relation} the comment at ${spans(overlapping)}; write at='${placeSpelling(only)}', the comment's own first and last line`;
  }
  if (overlapping.length > 1) {
    return `is no comment's anchor — it overlaps the comments at ${spans(overlapping)}; write the anchor of the one you mean exactly, its first and last line`;
  }
  return onFile.length === 0
    ? "matches no comment — no comment is anchored on that file and side; a <Finding> names one of this review's comments by its anchor (file, side, lines)"
    : `matches no comment — the comments on that file and side are at ${spans(onFile)}; write one's anchor exactly, its first and last line`;
}

/** Why the lines are not at the head, and the fix — one arm per `HeadMiss`. */
function headMissHint(miss: HeadMiss): string {
  switch (miss.why) {
    case "absent":
      return "there is no file at that path there — a path is repo-relative, and a file's name from before a rename is not at the head";
    case "binary":
      return "the file is binary and has no lines — link the whole file, without a line suffix";
    case "beyond":
      return `the file has ${miss.lines} line${miss.lines === 1 ? "" : "s"} — name lines inside it`;
    case "oldSide":
      return "an unchanged file has one side — drop the @deletions suffix";
    case "tooLarge":
      return `the file is ${miss.bytes} bytes, more than the ${miss.limit} Reviewer reads — name it in backticks instead`;
    case "noCheckout":
      return "there is no checkout to read it from — check the review where its repository is";
  }
}

/** Why a whole-file range could not be expanded, and the fix — one arm per miss. */
function wholeFileHint(
  miss: Extract<ValidationProblem, { kind: "wholeFileRange" }>["miss"],
): string {
  switch (miss.why) {
    case "absent":
      return miss.renamedTo === null
        ? "which is not in the diff — `rvw diff --json` lists the files that are"
        : `which is not in the diff under that name — it was renamed; name it by its new path, ${miss.renamedTo}`;
    case "noLines":
      return "which has no lines in the diff to range over (a binary, a pure rename, or a mode change) — leave it out of the ranges";
  }
}

/** A commit as a report names it: a full sha shortened to the twelve characters a reader can
 * still paste, anything else (a branch) as written. */
function revLabel(rev: string): string {
  return /^[0-9a-f]{40,64}$/u.test(rev) ? rev.slice(0, 12) : rev;
}

/** One sentence per warning kind, printed after `warning: `. */
export function describeWarning(warning: ValidationWarning): string {
  switch (warning.kind) {
    case "overviewLong":
      return `the overview body is ${warning.words} words of prose (paragraphs, list items and callout text — not headings, tables, code, diagrams or tag attributes) — past about ${warning.budget} it is skimmed, not read, so move detail into the layer descriptions it is about; ${warning.budget} is a default, and a prompt that asks for a longer overview may exceed it`;
    case "sliceLong":
      return `${proseAt(warning.site)} ${warning.line}:${warning.column} <${warning.tag}> shows ${warning.lines} lines — past about ${warning.budget} a slice is the file, not a figure; cut it to the lines that make the point and let the reader open the rest`;
    case "diagramFinding":
      return `${proseAt(warning.site)} ${warning.line}:${warning.column} ${warning.language} diagram: ${diagramFindingHint(warning.finding)}`;
  }
}

/** What a diagram finding says, and the fix — one arm per `DiagramFinding` kind. */
function diagramFindingHint(finding: DiagramFinding): string {
  switch (finding.kind) {
    case "layout":
      return `${finding.message} (${finding.check}) — it is drawn as written; fix the source, or turn the check off with \`diagram checks: (${finding.check}: off)\``;
    case "color":
      return `${finding.key}: ${finding.value} is a colour written by hand, which stays that colour on every theme the reader may use — write a theme colour instead (theme-primary, theme-fill, theme-border, theme-line, theme-muted, …)`;
    case "link":
      return "a url: is not followed in Reviewer, which draws a diagram as a picture — put the link in the prose around the diagram instead";
  }
}

/** The fix for the commonest ways to break the document tier, appended to the parser's own
 * sentence, which names a tokenizer state rather than anything the author wrote. In this prose
 * `<` opens a component tag, so the HTML, the generic type in running text (`Map<string,
 * number>`, `Array<Foo>`, `a<b`) and the `<url>` autolink that were harmless in plain markdown
 * are now tags that never close — and they fail in many tokenizer states (before, in or after
 * a name, a member name, an attribute name), not one. An earlier match on two of those states
 * and on a lowercase unclosed name caught `<br>`, `<url>` and `<!--` and gave none of the
 * three generic-type cases above a hint, though they are the likelier slip.
 *
 * The one `<` this advice is wrong for is a catalog tag the author really did open and then
 * failed to close: telling them to backtick `<Callout>` would teach them to delete it. That
 * case gets the closing tag instead. */
function syntaxHint(message: string): string {
  // A quote where an attribute name should be is, in practice, always a quote that ended a
  // value early — `title='the parser's fallback'`, or `\'` tried as an escape, which JSX does
  // not have. The `<` advice below would be wrong for it, so it gets its own.
  if (/^Unexpected character `["']` \(U\+002[27]\) (?:in|after|before) attribute/u.test(message)) {
    return " — a quote ended the attribute value early: inside '…' write an apostrophe as &apos; (or &#39;), inside \"…\" a double quote as &quot;, or switch the value to the other quote; there is no backslash escape";
  }
  const unclosed = /closing tag for `<([^>`]*)>`/u.exec(message)?.[1];
  if (unclosed !== undefined && isTagName(unclosed)) {
    return ` — close it with </${unclosed}> on a line of its own (or write it self-closing, <${unclosed} … />, if it holds nothing)`;
  }
  return unclosed !== undefined ||
    /(?:before|in|after) (?:local |member )?(?:attribute )?name\b/u.test(message)
    ? " — in this prose `<` opens a component tag: put code in backticks, write a literal one as \\<, and a link as [text](url); HTML is not accepted"
    : "";
}

/** What is wrong with a tag and how to write it instead — one arm per `TagIssue`, so a new
 * issue cannot reach the report without its fix. */
function tagIssueHint(name: string | null, issue: TagIssue): string {
  const tag = name === null ? "<>" : `<${name}>`;
  switch (issue.kind) {
    case "unknownTag":
      return `${tag} is not a component — \`rvw components\` lists the ones there are`;
    case "htmlTag":
      return `${tag} is HTML, which this prose does not take — write markdown, or a component from \`rvw components\`; a literal < goes in backticks or as \\<`;
    case "fragment":
      return "<>…</> is a fragment, not a component — write the content without it";
    case "expressionAttribute":
      return `${tag} ${issue.attribute}={…} is an expression; attribute values are quoted strings: ${issue.attribute}="…" (or '…' inside a JSON string)`;
    case "spreadAttribute":
      return `${tag} {...} is a spread; write each attribute as name="value"`;
    case "valuelessAttribute":
      return `${tag} ${issue.attribute} has no value; write ${issue.attribute}="…"`;
    case "duplicateAttribute":
      return `${tag} sets ${issue.attribute} twice`;
    case "styleAttribute":
      return `${tag} takes no ${issue.attribute} — components carry no class or style; the app draws them`;
    case "badAttributes":
      return `${tag} ${issue.issues.join("; ")}`;
    case "placement":
      return issue.expected === "block"
        ? `${tag} is a block: start it on a line of its own, not inside a sentence`
        : `${tag} sits inside a sentence and holds only inline text, not blocks`;
    case "unexpectedChildren":
      return `${tag} takes no content — write it self-closing: ${tag.slice(0, -1)} … />`;
  }
}

/** The malformed reference as written, and the fix — one sentence per form, closed so a third
 * form cannot reach the report without one. */
function malformedHint(why: MalformedForm, label: string, url: string): string {
  switch (why) {
    case "suffix":
      return `links [${label}](${url}) — a line reference reads path:12, path:12-20 or path:12-20@deletions`;
    case "definition":
      return `defines [${label}]: ${url} — write the reference inline: [label](path:lines)`;
  }
}

/** The prose a reference problem was found in, as the report names it — the phrase the two
 * link problems used to spell out in a message each. */
function proseAt(site: ProseSite): string {
  switch (site.at) {
    case "overview":
      return "overview body";
    case "layer":
      return `layer ${site.layer} description`;
    case "comment":
      return `postable of the comment at ${locator(site.anchor)}`;
  }
}

/** What to change the lines *to*, appended to an outdated locator. States the rule once (one
 * hunk, never two) because a range that straddles two hunks is the commonest way to miss, then
 * offers one place spelt to paste (`nearestPlace`), so the fix is a copy rather than arithmetic. */
function hunkHint(anchor: AnchorSpan, hunks: readonly PlaceableSpan[] | null): string {
  if (hunks === null) {
    return " — that file is not in the diff";
  }
  const place = nearestPlace(anchor, hunks);
  if (place === null) {
    return " — that file has no hunk on that side";
  }
  const spans = hunks.map((span) => `${span.startLine}-${span.endLine}`).join(", ");
  const why = place.fit === "inside" ? "its lines inside the nearest hunk" : "hunk extent";
  return ` — it must sit inside one hunk; nearest on that side: ${spans}; did you mean \`${placeSpelling(place.anchor)}\` (${why})`;
}

/** The one place an anchor that did not place most likely meant, on its own file and side: its
 * lines cut to the nearest hunk when it overlaps one (`inside` — a range that ran past a hunk's
 * edge, or straddled two), else the nearest hunk whole (`extent`). Nearest is the gate's own
 * distance (`nearestHunks`); among hunks it overlaps, the one sharing the most lines; then the
 * earlier. Null when the side has no hunk at all.
 * Every place it returns sits inside one hunk, so it places by construction. */
export function nearestPlace(
  anchor: AnchorSpan,
  hunks: readonly PlaceableSpan[],
): { anchor: AnchorSpan; fit: "inside" | "extent" } | null {
  const distance = (span: PlaceableSpan): number =>
    Math.max(0, span.startLine - anchor.endLine, anchor.startLine - span.endLine);
  const shared = (span: PlaceableSpan): number =>
    Math.min(anchor.endLine, span.endLine) - Math.max(anchor.startLine, span.startLine);
  const nearer = (a: PlaceableSpan, b: PlaceableSpan): boolean =>
    distance(a) < distance(b) || (distance(a) === distance(b) && shared(a) > shared(b));
  let nearest: PlaceableSpan | null = null;
  for (const span of hunks) {
    if (nearest === null || nearer(span, nearest)) {
      nearest = span;
    }
  }
  if (nearest === null) {
    return null;
  }
  const { file, side } = anchor;
  if (distance(nearest) > 0) {
    return { anchor: { file, side, ...nearest }, fit: "extent" };
  }
  return {
    anchor: {
      file,
      side,
      startLine: Math.max(anchor.startLine, nearest.startLine),
      endLine: Math.min(anchor.endLine, nearest.endLine),
    },
    fit: "inside",
  };
}

function locator(anchor: AnchorSpan): string {
  return `${anchor.file} ${anchor.side} ${anchor.startLine}-${anchor.endLine}`;
}
