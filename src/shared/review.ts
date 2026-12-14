import * as z from "zod";
import { errorMessage } from "./errors";
import { CommitSha, type GitFailure, ReviewRef, RepoInfo, RepoPath } from "./git";
import { PullRequest } from "./pull-request";
import {
  droppedKeys,
  leftOutOf,
  readOtherBuildShapes,
  ReviewLeftOut,
  withoutUnknownKeys,
} from "./review-left-out";

// The review domain contract: `.reviewer.json` is the single integration
// point, defined here as zod schemas — the schema *is* the format, so every read
// of disk/CLI JSON is parsed, never trusted. Ref-bearing fields reuse the git.ts
// schemas so a tampered artifact can't smuggle a spawn arg past the same
// validation that guards a `git` child.
//
// The wire shape is the *authored* shape and nothing else: no identifiers to invent, no
// field the app can derive. `importReview` stamps identity (a comment's `id`, a layer's
// `id`/`parent`) and derives what follows from what was written (the repo's display name
// from its path, the flat layer array from the nested one), so the artifact carries only
// decisions a reviewer actually made.

/** The A/D side an anchor lives on — the wire word matches `@pierre/diffs`'
 * `AnnotationSide`, so a range maps straight onto a rendered hunk. */
export const ReviewSide = z.enum(["deletions", "additions"]);
export type ReviewSide = z.infer<typeof ReviewSide>;

const LineNumber = z.number().int().positive();

/** An inclusive `startLine..endLine` run — the line half of every anchor, on its own
 * because the rules that only compare the two numbers (the ascending refine here, coverage's
 * span arithmetic) have no business knowing which file or side they came from. */
export type LineSpan = { startLine: number; endLine: number };

/** An inverted range is not a real anchor — reject it rather than represent it. */
const rangeIsAscending = (range: LineSpan): boolean => range.endLine >= range.startLine;
const ASCENDING_RANGE_RULE = "endLine must be greater than or equal to startLine";
/** Reported at `endLine`, not on the anchor object: the rule compares two siblings but only
 * one of them is the one to edit, so the path an authoring agent reads names the field it
 * has to change rather than the whole anchor. */
const rangeError = { error: ASCENDING_RANGE_RULE, path: ["endLine"] };

/** Carried as schema metadata, not just a `.refine` predicate, because the ascending
 * rule compares two sibling fields — a shape no JSON Schema keyword can express. It
 * survives the serialization `rvw schema` derives from these schemas, so an agent
 * authoring against that output still reads the rule the parse enforces. */
const anchorDescription = `An anchor: file + side + line range. ${ASCENDING_RANGE_RULE}.`;

/** `file + side + line range` — the unit the anchoring resolver places
 * or flags outdated. Persisted as authored; the placed line is recomputed on
 * load, never stored (the session.ts inputs-not-derived precedent).
 *
 * One schema rather than a field bag each user re-spreads: a layer range *is* an anchor,
 * and the wire comment and the in-app comment are `.extend()`s of it — the Range shape is
 * identical across comments and layers, so anchoring and the outdated rule apply unchanged.
 * `.extend()` carries the ascending refine along with the fields, so an anchor-shaped
 * schema derived from this one cannot forget it. */
export const ReviewAnchor = z
  .object({
    file: z.string().min(1),
    side: ReviewSide,
    startLine: LineNumber,
    endLine: LineNumber,
  })
  .refine(rangeIsAscending, rangeError)
  .meta({ description: anchorDescription });
export type ReviewAnchor = z.infer<typeof ReviewAnchor>;

/** The same `file + side + range` as a plain shape — `ReviewAnchor` minus the ascending
 * refine, which is a *parse-time* rule about untrusted input and says nothing about a range
 * the code derived itself. Every locator a tool reports is this: the validator's problem
 * anchors and coverage's uncovered spans are the same four fields, so they are the same
 * type, and a `ReviewAnchor` is assignable straight into one. */
export type AnchorSpan = LineSpan & { file: string; side: ReviewSide };

/** How much a finding should block, on the one axis the app is allowed to act on.
 *
 * Three levels and words rather than P-numbers: every scale in the field (P0–P2,
 * High/Medium/Low, critical/major/minor/trivial, P0–P3) collapses onto three without
 * losing a distinction anyone acts on, and a reader meeting the artifact cold reads
 * `blocking` where `P0` needs a legend. A fourth level is one authors would disagree
 * about — `trivial`, `info` and P3 all land on `minor`.
 *
 * Closed, unlike `tag` beside it, and that is the entire difference between them: this
 * is an axis the renderer sorts, colours and counts by, so its values have to mean the
 * same thing in every review. Provenance and stance — pre-existing, a decision, a
 * question — are *not* weight and live on `tag`. */
export const CommentSeverity = z.enum(["blocking", "important", "minor"]);
export type CommentSeverity = z.infer<typeof CommentSeverity>;

/** The longest a `tag` may be. The same job `MAX_REASON_LENGTH` does further down: the
 * field is free text on purpose, so the only thing worth enforcing is that a value cannot
 * break the row it renders in. A pill is a word or two; 24 characters is well past every
 * taxonomy in the field and well short of a sentence. */
const MAX_TAG_LENGTH = 24;

/** The three tag values the app knows, lower-cased. Every other tag is an opaque label it
 * only displays, and this list is the whole extent of Reviewer's opinion about what a
 * finding *is* — deliberately provenance and stance, never weight, which is `severity`.
 *
 * They are the three words `skills/present-review` once asked authors to open a body with, moved
 * off the body's first line and onto a field: a body that spends its title line on
 * `**Pre-existing**` spends it on a label instead of the claim, and prose is a convention
 * the app cannot see. Matched case-insensitively, because an author typing `Decision` and
 * one typing `decision` mean the same thing and neither is wrong. */
export const RESERVED_TAGS = ["pre-existing", "decision", "question"] as const;
export type ReservedTag = (typeof RESERVED_TAGS)[number];

/** Which reserved word a tag is, or null for a label the app has no opinion about. The one
 * place the comparison is written, so the rail, the card and any later grouping cannot
 * disagree about whether `Question ` is the reserved word. */
export function reservedTag(tag: string | undefined): ReservedTag | null {
  if (tag === undefined) {
    return null;
  }
  const normalized = tag.trim().toLowerCase();
  return RESERVED_TAGS.find((reserved) => reserved === normalized) ?? null;
}

/** A comment as written in the artifact — minimal on the wire; the app stamps
 * identity on import (mirrors `SessionId`, never renderer-chosen). `body` is prose in
 * the same markdown the overview and a layer description take, minus their component tags:
 * a comment is the *comment tier* (`shared/markdown.ts`), plain CommonMark + GFM, because it
 * is usually a sentence read beside the code, not a document.
 *
 * `body` is the only required half. The three optional fields beside it are the review
 * vocabulary every shipping reviewer converged on, split by what the app may *do* with
 * each: `severity` is closed and acted on, `tag` is free text and only displayed, and
 * `evidence` is the receipts folded under the claim.
 *
 * `postable` is the fourth optional field, and it is split from the others by *audience*
 * rather than by what the app does: `body` and `evidence` are written to the reader of the
 * review — a briefing, blunt, with the receipts attached — and `postable` is written to the
 * change's author, the comment as it would be posted on the pull request. Two readers who
 * want different things in a different tone, so two fields, written while the agent still
 * has the context, rather than one body the app rewrites for the author mechanically (the
 * tone and the content both differ, and no transform gets from one to the other). Nothing
 * ever posts `body`: every way a comment leaves the app for its author reads `postable`
 * alone (`shared/postable-comment.ts`), and the rail preview and the fix prompt keep
 * reading `body` untouched. The gate checks the file references in it as it checks the
 * overview's (`tools/review-validator.ts`), because a dead reference in `postable` is a
 * broken link on the code host, not a muted chip in the app.
 *
 * Each of the four carries its own `.meta({ description })` because `rvw schema` is derived
 * from this object and the authoring skill sends an agent there when a refusal surprises it —
 * an undescribed field is a field an agent guesses at. A description states the field's rule
 * and what the app does with it, and stops: *when* to write one is the skill's
 * (`skills/present-review/SKILL.md`), and saying it in both places made every agent that
 * fetched the schema pay for the same advice twice (912 bytes of it, measured). The skill
 * used to tell every agent to read the schema before writing; it now states the few limits
 * the schema alone carried (`tag`, `note`, nesting depth) and points here only as the
 * fallback, which saved the ~9 KB fetch on every run.
 *
 * A plain `z.object`, like every `ReviewAnchor` descendant, so an artifact carrying these
 * keys opens in 0.6.0 and earlier with them dropped without a word, where a `strictObject`'s
 * unknown key (`skim`, `reviewedHead`) makes those builds refuse the file outright. From this
 * build on, the open path drops an unknown key either way and says so on the overview
 * (`parseArtifactTolerantly`), and `rvw emit` refuses one either way (`cli/draft-keys.ts`). */
export const ReviewComment = ReviewAnchor.extend({
  body: z.string().min(1),
  tag: z
    .string()
    .min(1)
    .max(MAX_TAG_LENGTH)
    .optional()
    .meta({
      description: `A short free-form label, at most ${MAX_TAG_LENGTH} characters, shown as a pill beside the comment. The app knows ${RESERVED_TAGS.join(", ")}; any other value is printed as written.`,
    }),
  severity: CommentSeverity.optional().meta({
    description:
      "How much this finding should block, if your review already ranks findings: blocking (must be resolved before merge), important (should be addressed), minor (worth knowing, not worth blocking). Leave it unset rather than guessing; unset is not minor.",
  }),
  evidence: z.string().min(1).optional().meta({
    description:
      "Proof the comment's card cannot show — the verbatim output of something run, or lines from outside the diff headed by their path:line — as markdown, rendered folded under the body. Never the diff's own lines or the body's reasoning quoted back. File references in it are not links.",
  }),
  postable: z.string().min(1).optional().meta({
    description:
      "The comment as it should be posted to the change's author on the code host: self-contained markdown that never refers to the agent, the review, the evidence or the tour. The app shows it apart from `body` and copies or posts exactly it.",
  }),
}).meta({
  description: `${anchorDescription} \`body\` says why, never what, and is markdown (CommonMark + GFM).`,
});
export type ReviewComment = z.infer<typeof ReviewComment>;

/** The two prose fields of a comment the reader may rewrite in the app: the finding, and the
 * text for the author. `evidence` is not one of them — it is the author's receipts, and a
 * receipt the reader edited is no longer a receipt. Closed, so the editor, the store action
 * and the slot that says which one is open all switch on the same two words. */
export type CommentProse = "body" | "postable";

/** The in-app comment: the authored shape plus the app-assigned `id` stamped by
 * `importReview`. Non-optional — once imported a comment always has identity, so
 * the illegal "comment without an id" state is unrepresentable. Extended from
 * `ReviewComment` rather than rebuilt beside it, so the in-app shape cannot drift from
 * the wire one. */
export const Comment = ReviewComment.extend({ id: z.uuid() });
export type Comment = z.infer<typeof Comment>;

/** The longest a range `note` may be. A note is one row's worth of explanation, sitting in
 * the space a file row has left after its path and its counts — long enough for a clause a
 * reader takes in without stopping, short enough that it cannot become the paragraph the
 * layer's `description` already is. */
const MAX_NOTE_LENGTH = 120;

/** A layer's range: an anchor plus the one line saying what *this* slice of the layer
 * contributes to it. The overview lists a chapter's files with a tick and a `+`/`−` count;
 * before this, the only place to explain a particular file was the layer's prose, which does
 * not line up with the rows the reader is looking at while they choose where to start.
 *
 * Layer ranges only, and deliberately not `ReviewAnchor` itself: a comment already has
 * `body`, and the validator's problem anchors and coverage's uncovered spans are the same
 * four fields (`AnchorSpan`) and must stay incapable of carrying prose. So the note is
 * `.extend()`ed on here, where a range is a *place in a chapter*, rather than on the anchor
 * every tool in the codebase reports positions with.
 *
 * **First note wins.** A layer may anchor several ranges in one file; the row that file gets
 * shows the first note in authored order and never joins them — a sentence stitched out of
 * two notes is a sentence nobody wrote, and showing the longest is a rule no author could
 * predict. The `.meta` says so, because an author whose second note is silently unread has
 * to be able to find out why from the schema `rvw schema` publishes. */
export const ReviewLayerRange = ReviewAnchor.extend({
  note: z
    .string()
    .min(1)
    .max(MAX_NOTE_LENGTH)
    .optional()
    .meta({
      description: `One line, at most ${MAX_NOTE_LENGTH} characters: what this range contributes to its layer, not what changed in it. Shown beside the file's row in the layer's section of the Guide, the page the app draws the overview body and the layers on. When a layer anchors several ranges in one file, only the first note is shown.`,
    }),
});
export type ReviewLayerRange = z.infer<typeof ReviewLayerRange>;

/** A layer as written in the artifact: **nested**, and identity-free. A layer that
 * contains others carries them in `children`, so the outline is a real tree on the wire
 * rather than a flat array an author has to encode one into — no id to invent, no `parent`
 * to point back at it, no document order to hand-maintain. `label` is the row's name; the
 * optional `summary` is the one-line deck under it; the optional `description` is the
 * long-form prose the app reads both as this layer's section of the overview doc and above
 * the diff — the *document tier* of the artifact's prose (`shared/markdown.ts`): markdown
 * (CommonMark + GFM) plus the component tags `rvw components` lists, carried inside the
 * string so the schema itself never changed for them, with a path reference resolved to a
 * clickable file link at render; absent on a layer that carries only a label.
 *
 * A layer's **extent** is its own ranges plus every range under it. One rule, at every
 * level: a parent is not a different kind of node, it is a layer that happens to contain
 * others, exactly like a directory. So a parent is a real place to stand — soloing it
 * shows the whole group, soloing a child narrows to that section — and its counts are the
 * group's totals. Nothing has to arbitrate between a parent's files and its children's,
 * because they are the same claim at two scopes; a pure grouping layer just leaves
 * `ranges` empty.
 *
 * Nesting makes a dangling parent, a cycle, and a mis-ordered array unrepresentable, so
 * only two rules are left for the gate to check: at most `MAX_LAYER_DEPTH` levels deep,
 * and every layer reaching some code — its own ranges, or a descendant's. The app reads a
 * too-deep layer as un-nested (a hand-edited artifact still opens and still reads top to
 * bottom) while `rvw emit`/`check` refuse to produce one.
 *
 * `skim` is the one field that is not about what a layer *says* but about how much of it
 * there is to read: the lockfile, the generated client, the rename sweep. The skill used to
 * tell authors to fold that kind of thing into the layer it serves, which buried it inside a
 * real chapter, inflated that chapter's counts, and still asked the reader to get through it
 * before the chapter read as finished. Marked instead, it stays a chapter of its own —
 * covered, counted, navigable — and the app chips its heading `Skim` and opens its files folded. It
 * is deliberately the author's mark and not a score: CodeRabbit collapses a summary below a
 * model-assigned complexity threshold, which puts a judgement between the author and the
 * reader; this is the same effect with nobody in between. Nothing enforces where a skim
 * layer sits, either — ordering is the author's call everywhere else in this format.
 *
 * This object is a `strictObject`. For an author that means a key the layer has no place for is
 * refused, typo or not. For a reader it depends on the build: 0.6.0 and earlier *refuse* the
 * whole artifact over an unknown layer key (contrast `ReviewComment`'s optional fields, plain
 * `z.object` keys those builds drop without a word), which is why `skim` shipped with
 * `reviewedHead` as one compatibility break instead of two. This build and later open the file
 * without the key and say on the overview that it was left out (`parseArtifactTolerantly`): the
 * guided build's `focus` and `visual` are read that way. */
export const ReviewLayerInput = z
  .strictObject({
    label: z.string().min(1),
    summary: z.string().min(1).optional(),
    description: z.string().min(1).optional(),
    /** `ReviewLayerRange`, not a bare anchor: a range here is a place *in a chapter* and may
     * carry the one-line `note` that explains it on the overview's file row. Adding it there
     * rather than widening `ReviewAnchor` is what keeps every locator in the codebase four
     * fields. The range schema is a plain object, unlike this one, so a note reaching 0.6.0 or
     * earlier costs the note and nothing else, where an unknown key on the layer costs those
     * builds the file. */
    ranges: z.array(ReviewLayerRange).default([]),
    /** `true` or absent, never `false`: the flag is a mark an author puts on one layer, and
     * a `skim: false` on the other twelve would be twelve authored keys saying nothing. The
     * literal is what makes the absent form the only other form. */
    skim: z.literal(true).optional().meta({
      description:
        "Marks this layer as the mechanical remainder: lockfiles, generated output, a rename sweep, formatting. The app marks its heading Skim and opens its files folded in the diff; coverage still counts its lines.",
    }),
    /** A getter, not a `z.lazy` wrapper: it defers the self-reference the same way, but
     * leaves the schema's own type *inferable*, so the two exported types below are read
     * off this declaration instead of hand-written beside it and asserted onto it — a
     * field added here can no longer diverge from a type nothing checks. */
    get children() {
      return z.array(ReviewLayerInput).default([]);
    },
  })
  .meta({
    id: "reviewLayer",
    description:
      "A section of the review. Nest sub-sections in `children`; a layer with no `ranges` of its own is a grouping layer, and must have a descendant that has some.",
  });
export type ReviewLayerInput = z.infer<typeof ReviewLayerInput>;

/** The same layer before the schema fills its defaults in — the shape an author actually
 * writes, where a leaf is `{ label, ranges }` and nothing more. */
export type ReviewLayerDraft = z.input<typeof ReviewLayerInput>;

/** The in-app layer: the authored fields plus the identity `importReview` stamps —
 * `id`, and `parent` naming the id of the layer it hangs off. Flat, and in document order
 * by construction (the flatten walks the tree pre-order), so every surface renders the
 * array as it stands and nothing re-sorts it. Identity is app-assigned for the same reason
 * a comment's is: it is derived from the artifact, never authored into it. */
export const ReviewLayer = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  summary: z.string().min(1).optional(),
  description: z.string().min(1).optional(),
  ranges: z.array(ReviewLayerRange),
  parent: z.string().min(1).optional(),
  /** Carried through from the authored layer verbatim — the app reads it, it never
   * derives it. Absent, never `false`, on the same rule the wire shape keeps. */
  skim: z.literal(true).optional(),
});
export type ReviewLayer = z.infer<typeof ReviewLayer>;

/** One authored layer paired with the two things a report needs to name it now that it
 * carries no id: its **ordinal path** (`"4.2.1"` — its position in the array the author
 * wrote, and the same section number the rail shows) and its 1-based nesting depth. */
export type LayerInputEntry = { layer: ReviewLayerInput; ordinal: string; depth: number };

/** Every layer of an authored outline, depth-first — the same pre-order `importReview`
 * flattens by, so an ordinal names the row the reader will end up seeing. */
export function walkLayerInputs(layers: readonly ReviewLayerInput[]): LayerInputEntry[] {
  const entries: LayerInputEntry[] = [];
  const visit = (siblings: readonly ReviewLayerInput[], prefix: string, depth: number): void => {
    for (const [index, layer] of siblings.entries()) {
      const ordinal = prefix === "" ? String(index + 1) : `${prefix}.${index + 1}`;
      entries.push({ layer, ordinal, depth });
      visit(layer.children, ordinal, depth + 1);
    }
  };
  visit(layers, "", 1);
  return entries;
}

/** The author's answer to "should this land", on the one axis a reader triaging a queue of
 * reviews acts on. Three values, because every scale in the field collapses onto them without
 * losing a distinction anyone acts on — Greptile's 0–5 rubric, CodeRabbit's four-way merge
 * risk, Qodo's `safe_to_merge | merge_with_caution | changes_required` all read as these.
 *
 * A word and not a number, deliberately. Every other figure on the overview is *measured* by
 * the app from the diff, and a `4/5` beside them would be the one authored digit on a screen
 * of counted ones — read as a score the app computed, which it cannot and will not. Nothing
 * checks a verdict either: it is the reviewer's judgement, so the gate has no opinion about
 * it (`rvw check`'s 0/1/2 contract says nothing about whether the change is good) and no
 * comment severity rolls up into it. The app gives the claim a place to sit and stops there.
 *
 * On `ReviewOverview`, which is a plain `z.object` — so unlike `skim` and `reviewedHead`, an
 * artifact carrying a verdict still opens in a build from before the verdict, with the key dropped. */
export const ReviewVerdict = z.enum(["ready", "caution", "blocked"]);
export type ReviewVerdict = z.infer<typeof ReviewVerdict>;

/** The longest `about` and `because` may be (`ReviewOverview` says why 220). */
export const MAX_ABOUT_LENGTH = 220;
export const MAX_BECAUSE_LENGTH = 220;

/** A value with no line break in it. A regex rather than a refine, so `rvw schema` publishes it as
 * the field's `pattern` and the schema an agent reads refuses what the reader refuses. */
const ONE_LINE = /^[^\r\n]*$/u;

/** A non-empty one-line text of at most `max` characters. */
function oneLine(max: number): z.ZodString {
  return z.string().min(1).max(max).regex(ONE_LINE, { error: "one line: it holds a line break" });
}

/** The review's front matter — what the app's Summary and Guide are read from, before any diff.
 * `title` names the change the way its author would say it out loud; `body` is the
 * long-form "what this does, why it is shaped this way", written in the *same*
 * document tier a layer `description` takes — CommonMark + GFM parsed by remark, plus the
 * component tags in `shared/document-components.ts`, with `` `code` `` and `[label](path)`
 * naming a diff file resolved to a clickable reference — so the parser, the link gate, and
 * the renderer are shared rather than forked. The tags ride inside the string: an older build
 * that predates them opens the artifact unchanged and shows a tag as the text it is. The walkthrough itself is never authored here: the app derives the chapter
 * list, its files, and its counts from `layers` and the loaded diff, so the doc can
 * never drift from the layers it introduces. Optional — an artifact without one opens
 * straight onto the diff.
 *
 * `verdict` is the only authored *judgement* anywhere in the artifact: everything else on this
 * doc is either prose or a number the app measured. `because` is its reason in one sentence and
 * `about` what the change does and why in one or two, so a page can lead with whether the change
 * can land and what it is without reading either out of `body`. Both were positions inside the
 * body by convention (its opening sentence, its closing one), which the app cannot see; reading
 * prose by position was rejected for tags already (`RESERVED_TAGS`), and deriving them was rejected
 * because nothing on the overview is derived on the author's behalf (`document-components.ts`).
 *
 * All three are optional, so a review written before them opens as it did, and `because` without
 * `verdict` is a gate problem (`becauseWithoutVerdict` in `tools/review-validator.ts`) and not a
 * schema one: a reader must still open such a file, and only the author can fix it.
 *
 * `because` and `about` are one line each, at most 220 characters, and comment-tier inline
 * markdown: a code span or emphasis is drawn, while no file reference or tag is read, so the gate
 * has no link to check in them. 220 is the guided build's measured lede cap: 280 wrapped to four
 * lines, the paragraph a line at the top exists to replace. One line because they are front-matter
 * values, and a line break there is written as an escape no author edits by hand (`yamlScalar`).
 * Not named `lede` or `steps`, which `readOtherBuildShapes` folds into `body` on every tolerant
 * JSON read, nor `summary`, the layer's key, whose grammar-card note is keyed by name. */
export const ReviewOverview = z.object({
  title: z.string().min(1),
  body: z.string().min(1),
  verdict: ReviewVerdict.optional().meta({
    description:
      "Whether this should land: `ready` (as it stands), `caution` (landable once the comments are read), `blocked` (something has to change first). Shown as a chip on the review and on the picker row. Its reason goes in `because`.",
  }),
  because: oneLine(MAX_BECAUSE_LENGTH)
    .optional()
    .meta({
      description: `Why the verdict is what it is, in one sentence: one line, at most ${MAX_BECAUSE_LENGTH} characters, inline markdown (code spans, emphasis). Needs \`verdict\`: the gate refuses \`because\` without one. No file reference or tag is read in it, so none is linked or checked.`,
    }),
  about: oneLine(MAX_ABOUT_LENGTH)
    .optional()
    .meta({
      description: `What the change does and why, in one or two sentences: one line, at most ${MAX_ABOUT_LENGTH} characters, inline markdown (code spans, emphasis). No file reference or tag is read in it, so none is linked or checked.`,
    }),
});
export type ReviewOverview = z.infer<typeof ReviewOverview>;

/** The `.reviewer.json` artifact — every key a decision someone made, and nothing else.
 * `repo`/`base`/`head` say which diff this reviews: the work-tree toplevel and the two
 * refs, flat, because there has only ever been one kind of source and a wrapper around a
 * single arm is a key an author writes for no reason. The repo's display name is *not*
 * here — it is always the path's last segment, so `importReview` derives it.
 *
 * The `rvw` CLI emits **refs-only** artifacts — no `patch` — which the app re-derives
 * `base...head` from git on open; the anchors then resolve positionally against that diff.
 * A `patch` rides along on an artifact exported from a diff its refs cannot reproduce (a commit
 * range, or the working tree, where `base === head`), and on one emitted with `--embed-patch` to
 * be read where the repo is not. The app renders it verbatim whenever this machine cannot
 * reproduce it from the refs — see `pinReview` — so those anchors always place.
 *
 * `comments` and `layers` both default to empty: a review that only annotates lines and a
 * review that is only a walkthrough are both whole artifacts, and neither should have to
 * write the other's key as `[]`.
 *
 * A `strictObject`: unknown keys are refused rather than dropped, so a typo is an error the
 * author sees instead of a field that silently vanishes. That is the rule for *authoring* —
 * `rvw emit` and `rvw check` parse with this schema as it stands. *Reading* is tolerant from this
 * build on: the app's open path removes the keys this schema refuses, parses again, and tells the
 * reader on the overview what it left out (`parseArtifactTolerantly`), because the reader of a
 * file another build wrote cannot fix it, and refusing it left them nothing to read. 0.6.0 and
 * earlier refuse such a file. */
export const ReviewArtifact = z.strictObject({
  /** The work-tree toplevel, absolute — the same canonical root `git rev-parse
   * --show-toplevel` reports, whatever directory the review was authored from. */
  repo: RepoPath,
  base: ReviewRef,
  head: ReviewRef,
  /** The commit `head` resolved to when the review was written. Pure provenance: nothing
   * about placement, coverage or the pin reads it (`pinReview` takes `base`/`head` and
   * nothing else), so an artifact with it and the same artifact without it render
   * identically. It exists because `head` is usually a *branch name* — deliberately, so the
   * review follows the branch — and a review authored at A then opened at D has no way to
   * say that three commits landed in between. Every reviewer in the field states it
   * (CodeRabbit's `up to f31a1`, Codex's `Reviewed commit:`, Greptile's "Last reviewed
   * commit"); the app says it as one line on the overview and nowhere else.
   *
   * Written whether or not `head` is a branch. A sha-pinned review whose `reviewedHead`
   * equals its `head` costs one line in the file and removes a conditional from both sides.
   *
   * A key of this `strictObject`, added with `skim` as one compatibility break: a build from
   * before both refuses a file carrying either. Builds from this one on drop a top-level key they
   * do not know and say so on the overview instead (`parseArtifactTolerantly`). */
  reviewedHead: CommitSha.optional().meta({
    description:
      "The full commit sha `head` resolved to at emit time — provenance, so the app can tell a reader their branch has moved on since the review was written. `rvw emit` fills this in; do not write it by hand.",
  }),
  /** The pull request this review is of, on the code host — absent on every review that is
   * not of one, which is every review of the reader's own branch. Like `reviewedHead` it is
   * an address and not content: placement, coverage and the pin never read it. What reads it
   * is everything that sends a comment *to* that pull request — the postable text's file
   * references become blob links at `reviewedHead`, and a comment can open the PR's Files
   * view at its lines (`renderer/src/lib/github-links.ts`). The shape and its parsers are
   * `shared/pull-request.ts`, a union on `host` so a second host is a new arm.
   *
   * `rvw emit --pr` is the only writer; it records what it was told and checks nothing online.
   *
   * This object is a `strictObject`, so `pr` was the same trade `skim` and `reviewedHead` made:
   * a build from before it *refuses* an artifact carrying it rather than dropping the key.
   * Accepted for the same reason — a build that cannot act on the pull request would otherwise
   * lose, without a word, the one thing the artifact was emitted with `--pr` for — and it cost
   * only the reviews that carry it, which were new by construction. From this build on the
   * reason is kept another way: the open path drops a key it does not know and names it on the
   * overview (`parseArtifactTolerantly`), so the loss is no longer silent. 0.6.0 and earlier
   * still refuse. */
  pr: PullRequest.optional().meta({
    description:
      'The pull request this review is of: `{ host: "github.com", owner, repo, number }`. The app uses it to link comments to the pull request\'s lines. `rvw emit` fills this in from `--pr`; do not write it by hand.',
  }),
  patch: z.string().min(1).optional(),
  /** The overview the review opens on (its Summary and Guide); absent on an artifact that has none. */
  overview: ReviewOverview.optional(),
  comments: z.array(ReviewComment).default([]),
  layers: z
    .array(ReviewLayerInput)
    .meta({
      description:
        "The reading order the review is toured in — the diff cut into ordered chapters. Optional in shape only: write layers unless the review was asked for as comments alone.",
    })
    .default([]),
});
export type ReviewArtifact = z.infer<typeof ReviewArtifact>;

/** The artifact as authored — the input side of the contract, before the schema fills in
 * its array defaults. What `serializeReview` returns and writes: an exported review should
 * read like a hand-written one, so the keys an author never had to write (`comments: []`,
 * `children: []`) are not written back at them. */
export type ReviewArtifactDraft = z.input<typeof ReviewArtifact>;

/** The diff a review pins onto its session so the anchors place on their exact
 * authored lines, kept distinct from the user's mode pickers — a
 * review sha never lands in the branch fields. `frozenPatch` renders the artifact's
 * embedded diff verbatim: the diff can't have drifted, so `AnchorDiff.frozen`
 * places every anchor. `refs` re-derives `base..head` from git whenever this machine has
 * the repo and the refs (see `pinReview`); the anchors then resolve positionally against that
 * diff. */
export const ReviewDiff = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("frozenPatch"), patch: z.string().min(1) }),
  z.object({ kind: z.literal("refs"), base: ReviewRef, head: ReviewRef }),
]);
export type ReviewDiff = z.infer<typeof ReviewDiff>;

/** What main found on this machine when it went looking for a review's diff — the one input
 * the pin below cannot compute, because answering it spawns git (`main/review/source.ts`). Main
 * asks; this decides. Split that way so the decision is a table a test reads (`review.test.ts`),
 * not a branch inside an IPC handler.
 *
 * - `repoMissing` — no path this review could live at is a git work tree here; `failure` is
 *   git's own answer, so a refusal can still name the path it refused.
 * - `refsMissing` — a work tree, but `missing` (in `[base, head]` order) are not commits in it:
 *   a checkout that has not fetched the branch yet.
 * - `patchDiffers` — both refs resolve, but the diff they spell is not the embedded patch.
 * - `live` — both refs resolve and, when a patch rides along, reproduce it byte for byte. */
export type ReviewSourceCheck =
  | { kind: "repoMissing"; failure: GitFailure }
  | { kind: "refsMissing"; repo: RepoInfo; missing: ReviewRef[] }
  | { kind: "patchDiffers"; repo: RepoInfo }
  | { kind: "live"; repo: RepoInfo };

/** Why a review has no diff to show on this machine at all — only ever a review with no patch to
 * fall back to. The codes are `ReviewOpenFailure`'s, which carries them across IPC. */
export type ReviewPinFailure =
  | { code: "repoUnavailable"; reason: GitFailure }
  | { code: "refsUnavailable"; missing: ReviewRef[] };

/** A review seated on this machine: the repo its session reads, and the diff it pins. `repo` is
 * the checked work tree whenever there is one. Only a frozen review with no repo here keeps the
 * authored path, and nothing git-backed reads it — `deriveSession` skips git for a frozen pin and
 * context expansion refuses one — until a later check validates a path and thaws the review. */
export type ReviewPin =
  | { ok: true; repo: RepoInfo; reviewDiff: ReviewDiff }
  | { ok: false; failure: ReviewPinFailure };

/** The pin a review binds to its session, chosen by what this machine has rather than by what the
 * artifact carries: live refs whenever the repo and refs are here (and reproduce any embedded
 * patch), the embedded patch when they are not, and a failure only when there is neither.
 *
 * Presence used to decide it — a patch meant frozen, always — which is how an artifact emitted
 * with `--embed-patch` lost context expansion and the commit brush even beside its own checkout.
 * An empty embedded patch is not a usable frozen diff, so it counts as no patch at all. `review`
 * is the authored origin because a session re-pinned on launch has no `ImportedReview` left. */
export function pinReview(review: ReviewOrigin, check: ReviewSourceCheck): ReviewPin {
  const refs: ReviewDiff = { kind: "refs", base: review.base, head: review.head };
  const frozen: ReviewDiff | null =
    review.patch !== null && review.patch.length > 0
      ? { kind: "frozenPatch", patch: review.patch }
      : null;
  switch (check.kind) {
    case "live":
      return { ok: true, repo: check.repo, reviewDiff: refs };
    case "patchDiffers":
      // Only a review carrying a patch is ever compared, so `frozen` is set here; a patchless one
      // would have nothing but its refs to show anyway.
      return { ok: true, repo: check.repo, reviewDiff: frozen ?? refs };
    case "refsMissing":
      return frozen === null
        ? { ok: false, failure: { code: "refsUnavailable", missing: check.missing } }
        : { ok: true, repo: check.repo, reviewDiff: frozen };
    case "repoMissing":
      return frozen === null
        ? { ok: false, failure: { code: "repoUnavailable", reason: check.failure } }
        : { ok: true, repo: review.repo, reviewDiff: frozen };
  }
}

/** A validated review ready to bind to a session. `repo` is a full `RepoInfo`: the
 * artifact carries only the path, and the name is derived here (see `repoDisplayName`), so
 * every downstream consumer keeps reading the repo the same way a plain repo session's does.
 * `patch` models its absence as null rather than an optional key so consumers branch on a
 * real value. */
export type ImportedReview = {
  repo: RepoInfo;
  base: ReviewRef;
  head: ReviewRef;
  patch: string | null;
  /** The commit the review was written against, or null for an artifact that predates the
   * field — modelled as a real value, like `patch` and `overview` beside it. */
  reviewedHead: CommitSha | null;
  /** The pull request the review is of, or null for one that names none — a real value, like
   * `reviewedHead` beside it. */
  pr: PullRequest | null;
  /** The authored overview, or null for an artifact that carries none — modelled as
   * a real value (not an optional key) so consumers branch on it, like `patch`. */
  overview: ReviewOverview | null;
  comments: Comment[];
  layers: ReviewLayer[];
  /** What the read left out of a file another build of rvw wrote (`parseArtifactTolerantly`).
   * Absent when it left out nothing, the spelling `ReviewOrigin` persists it in, so the review
   * hands it to the origin as it is. */
  leftOut?: ReviewLeftOut;
  /** Whether a sealed folder or zip is still what `rvw emit` wrote (`ReviewDigest`). Absent for a
   * `.reviewer.json`, which nothing seals, the spelling `ReviewOrigin` persists it in. */
  digest?: ReviewDigest;
};

/** Whether a `.reviewer` folder or a `.reviewer.zip` still holds what `rvw emit` sealed: its
 * `review.json` digest against the digest of its other files (`shared/node/review-store/read.ts`
 * reads it). `absent` for one sealed without a digest (converted by hand, or written by another
 * tool). `differs` is the one the reader is told about: someone edited a file after the gate
 * passed it, so the review on screen is not the one the gate checked. */
export const ReviewDigest = z.enum(["matches", "differs", "absent"]);
export type ReviewDigest = z.infer<typeof ReviewDigest>;

/** The authored artifact provenance a review session carries so it can re-emit the
 * same `.reviewer.json` it opened: the repo and refs its diff came from, and the
 * optional embedded `patch`, exactly as imported. Kept apart from the session's
 * `reviewDiff` render pin, which is *cleared* the moment the reviewer navigates to
 * their own diff — the origin is stable, so export always reproduces the
 * authored repo, refs, and patch verbatim, whatever diff is on screen. `repo` is the
 * path the artifact named even when the session reads a relocated checkout (`rvw open
 * --repo`, Locate Repository…), so an export still names the machine the review was written
 * on. `patch` models absence as null (no optional key) so the serializer branches on a real
 * value.
 * Null for a plain repo session: there is no authored review to export. */
export const ReviewOrigin = z.object({
  repo: RepoInfo,
  base: ReviewRef,
  head: ReviewRef,
  patch: z.string().nullable(),
  /** The commit the artifact said it was written against. It rides on the origin rather
   * than being re-read from the file because the origin *is* what the session keeps of the
   * artifact — the drift line and the round-trip export both read it from here, and neither
   * has the bytes any more. `.default(null)` so a session persisted before this field
   * existed still parses strictly rather than falling to the salvage tier, which would take
   * the whole origin with it and strand an open review with nothing to export. */
  reviewedHead: CommitSha.nullable().default(null),
  /** The pull request the artifact said it was of. On the origin for `reviewedHead`'s reason
   * — the comment cards' GitHub link and the round-trip export both read it from here, long
   * after the bytes are gone — and `.default(null)` for the same one: a session persisted
   * before the field existed still parses strictly instead of losing its whole origin to the
   * salvage tier. */
  pr: PullRequest.nullable().default(null),
  /** What the open left out of the file (`ReviewLeftOut`), for the line that says so: on the
   * overview, or at the head of the rail for a review without one (`renderer/src/lib/left-out.ts`).
   * On the origin because it is a fact about the bytes the session was opened from, and
   * the bytes are not read again until the file is opened again: a relaunch reopens the session,
   * and the line has to come back with it. Absent when nothing was left out, never `null` and
   * never an empty record (`leftOutOf` makes none), on the rule `skim` keeps: one spelling of
   * "nothing", and it is the one every session 0.6.0 and earlier builds of this one wrote, so they
   * parse strictly as they are. Never exported: the round trip writes this build's format, which
   * has no place for what it left out. */
  leftOut: ReviewLeftOut.optional(),
  /** The digest status of the folder or zip the session was opened from (`ReviewDigest`), for the
   * overview's line saying it was edited since rvw wrote it. On the origin for `leftOut`'s reason:
   * a fact about the bytes opened, which a relaunch does not read again. Absent for a
   * `.reviewer.json` and for every session persisted before folders existed, so those parse
   * strictly as they are; a build from before this key drops it when it parses the origin. Never
   * exported, like `leftOut`. */
  digest: ReviewDigest.optional(),
});
export type ReviewOrigin = z.infer<typeof ReviewOrigin>;

/** The origin an imported review pins onto its session — the fields the round-trip
 * export needs that the `reviewDiff` render pin cannot retain (a frozen pin drops
 * the refs; a cleared pin drops everything).
 *
 * `worktreePullRequest` is the pull request main read off the review's repository path when that
 * path is one of Review Pull Request…'s worktrees (`main/pull-request/worktrees.ts`), or null. The
 * artifact's own `pr` wins over it: the agent named what it reviewed. Otherwise the worktree's is
 * as good as authored, because the app made that directory for exactly one pull request — so the
 * session names and links it, and an export writes it down, though nothing rewrites the artifact
 * on disk. Passed in rather than looked up here, which keeps this function pure. */
export function reviewOriginFor(
  review: ImportedReview,
  worktreePullRequest: PullRequest | null,
): ReviewOrigin {
  return {
    repo: review.repo,
    base: review.base,
    head: review.head,
    patch: review.patch,
    reviewedHead: review.reviewedHead,
    pr: review.pr ?? worktreePullRequest,
    ...(review.leftOut === undefined ? {} : { leftOut: review.leftOut }),
    ...(review.digest === undefined ? {} : { digest: review.digest }),
  };
}

export type ImportReviewResult =
  | { ok: true; review: ImportedReview }
  /** `reason` is what zod objected to first (see `firstIssueReason`), carried rather than
   * dropped so the banner over a hand-edited artifact can say which field is wrong instead
   * of only that the file is not a review. */
  | { ok: false; error: "invalidContent"; reason: string };

/** Injected identity so `importReview` stays pure and deterministic: main
 * supplies `crypto.randomUUID`, tests supply fixed values. */
export type ReviewStamp = {
  newId: () => string;
};

/** The repo's display name: the last segment of its work-tree toplevel. Never authored —
 * it is a function of the path, and a field an author could get wrong is a field the
 * artifact should not carry. The artifact's `repo` is a validated absolute path, so the last
 * non-empty segment is the name (and `/` stands for itself).
 *
 * The one derivation, exported rather than restated: the recent-reviews list names a repo
 * beside the tab that opening it will produce, and a second copy of this rule is a way for
 * the two to disagree about what the repo is called. The path fallback is part of the rule,
 * not something a caller adds — a segment-less path answers with itself. */
export function repoDisplayName(path: string): string {
  const segments = path.split("/").filter((segment) => segment.length > 0);
  return segments.at(-1) ?? path;
}

/** The authored tree flattened into the array every surface reads: depth-first over
 * `children`, each layer stamped with an app-assigned `id` and linked to its parent's — the
 * same stamping a comment's `id` gets, for the same reason. Document order is a property of
 * this walk rather than a promise the artifact had to keep, so "the array is the document"
 * is true by construction and there is nothing left to check. */
export function flattenLayers(
  inputs: readonly ReviewLayerInput[],
  stamp: ReviewStamp,
): ReviewLayer[] {
  const layers: ReviewLayer[] = [];
  const visit = (input: ReviewLayerInput, parent: string | undefined): void => {
    const id = stamp.newId();
    layers.push({
      id,
      label: input.label,
      ...(input.summary === undefined ? {} : { summary: input.summary }),
      ...(input.description === undefined ? {} : { description: input.description }),
      ranges: input.ranges,
      ...(parent === undefined ? {} : { parent }),
      // The absent-key rule the optionals either side of it take: a layer nobody marked
      // arrives without the key, never with a `false` the schema would refuse anyway.
      ...(input.skim === undefined ? {} : { skim: input.skim }),
    });
    for (const child of input.children) {
      visit(child, id);
    }
  };
  for (const input of inputs) {
    visit(input, undefined);
  }
  return layers;
}

/** A parse of artifact bytes: the validated artifact, or every issue that stopped it —
 * zod's own, so nothing about the failure is thrown away before the caller sees it. */
export type ParsedArtifactBytes =
  | { ok: true; artifact: ReviewArtifact }
  | { ok: false; issues: z.core.$ZodIssue[] };

/** The `format` on the issue reported for bytes that never were a JSON document. Not one of
 * zod's own string formats — no schema here parses JSON — so it is named once and matched
 * against, rather than spelled out at the one call site that separates "this was never a
 * document" from "this document is not a review". */
export const ARTIFACT_JSON_FORMAT = "json";

/** Untrusted bytes → a validated artifact, or every reason zod refused them: the author's parse,
 * which refuses a key the review has no place for. The CLI's pre-handoff check reads bytes
 * through it (`tools/review-validator.ts`); the app's readers take `parseArtifactTolerantly`
 * below, which is this parse with what it cannot read left out. Each reader used to run its own
 * `JSON.parse` in a try/catch followed by its own `safeParse`, then collapse both outcomes into
 * its own single word, and only one of them kept *why*. Both steps happen here once and the
 * issues survive, so each caller projects them into its own failure vocabulary instead of
 * discarding the diagnosis.
 *
 * Bytes that are not JSON at all report as an issue rather than as an arm of their own: the
 * caller that cares reads the distinction off the issue (`ARTIFACT_JSON_FORMAT`), and the ones
 * that only want a sentence get one list to render whichever way the parse failed. */
export function parseArtifactBytes(bytes: string): ParsedArtifactBytes {
  const parsedJson = parseJsonDocument(bytes);
  if (!parsedJson.ok) {
    return parsedJson;
  }
  const parsed = ReviewArtifact.safeParse(parsedJson.document);
  return parsed.success
    ? { ok: true, artifact: parsed.data }
    : { ok: false, issues: parsed.error.issues };
}

type ParsedJson = { ok: true; document: unknown } | { ok: false; issues: z.core.$ZodIssue[] };

/** How deep a document may nest, counting each object and array as one level. A review this
 * format describes is at most 13 deep (a range in a layer at `MAX_LAYER_DEPTH`), and the guided
 * build's pictures add a few more under an unknown key; 100 leaves room for a hand-made outline
 * deeper than the gate allows, which the app reads as flat.
 *
 * The bound exists because every reader after this one recurses as deep as the document goes:
 * zod's own parse follows `children` (it ran out of stack between 3,000 and 10,000 nested layers,
 * measured under bun), and so do `flattenLayers`, `walkLayerInputs`, the start screen's peek and
 * the tolerant read's walks in `review-left-out.ts`. A recursion in a library cannot be made a
 * loop from here, so the depth is checked once, with a loop, before any of them runs, and a file
 * deeper than this is refused with a sentence instead of throwing out of an open. It sits in the
 * JSON step both parses share (`parseJsonDocument`), so `rvw check` refuses such a file as a
 * problem rather than crashing too. `rvw emit` reads its draft through the same step, because its
 * key walk (`cli/draft-keys.ts`) and the artifact's assembly (`JSON.stringify` in
 * `tools/review-emit.ts`) recurse over the draft before the artifact's parse is reached: a draft
 * 100000 deep threw out of emit while one 101 deep was refused. */
const MAX_DOCUMENT_DEPTH = 100;

/** The sentence a file deeper than `MAX_DOCUMENT_DEPTH` is refused with. */
const TOO_DEEP_MESSAGE = `The file nests more than ${MAX_DOCUMENT_DEPTH} levels deep, and no review does.`;

/** Whether `document` nests deeper than `limit`. A loop over an explicit stack, not a recursion:
 * it is the check that keeps a deep file away from the recursions. */
function nestsDeeperThan(document: unknown, limit: number): boolean {
  const pending: { value: unknown; depth: number }[] = [{ value: document, depth: 0 }];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    const { value, depth } = next;
    if (typeof value !== "object" || value === null) {
      continue;
    }
    if (depth === limit) {
      return true;
    }
    for (const item of Object.values(value)) {
      pending.push({ value: item, depth: depth + 1 });
    }
  }
  return false;
}

/** Bytes → a JSON document no deeper than `MAX_DOCUMENT_DEPTH`, or the one issue that says they
 * were never one (`ARTIFACT_JSON_FORMAT`) or nest too deep to read. Every untrusted review
 * document is parsed here first: by both artifact parses, and as `rvw emit`'s draft, which is not
 * an artifact yet. */
export function parseJsonDocument(bytes: string): ParsedJson {
  const parsed = parseJsonText(bytes);
  if (parsed.ok && nestsDeeperThan(parsed.document, MAX_DOCUMENT_DEPTH)) {
    return { ok: false, issues: [{ code: "custom", path: [], message: TOO_DEEP_MESSAGE }] };
  }
  return parsed;
}

/** Bytes → a JSON document, or the one issue that says they were never one. */
function parseJsonText(bytes: string): ParsedJson {
  try {
    return { ok: true, document: JSON.parse(bytes) };
  } catch (error) {
    return {
      ok: false,
      issues: [
        {
          code: "invalid_format",
          format: ARTIFACT_JSON_FORMAT,
          // Root path: nothing in the document can be pointed at when the document did not
          // parse. `JSON.parse`'s own message carries the offset, which is the locator.
          path: [],
          message: errorMessage(error),
          // No `input`, deliberately: zod's own issues carry none, and an artifact is up to
          // 32 MiB of untrusted JSON — attaching it would make this issue the one value in
          // the parse result that holds the whole document, handed to every caller and one
          // `JSON.stringify` away from the unbounded leak `MAX_REASON_LENGTH` below exists to
          // prevent. The message is the diagnosis; the bytes are the caller's already.
        },
      ],
    };
  }
}

/** A tolerant read of artifact bytes: the artifact, and what was left out of it to get there. */
export type ReadArtifactBytes =
  | { ok: true; artifact: ReviewArtifact; leftOut: ReviewLeftOut | null }
  | { ok: false; issues: z.core.$ZodIssue[] };

/** Untrusted bytes → the artifact this build can read out of them, and what it left out; or every
 * reason it could not. The reader's parse, where `parseArtifactBytes` is the author's: the app's
 * open path (`importReview`), the recents lister's peek and the pull request history read through
 * this one, so a file the start screen lists is a file that opens; `rvw emit` and `rvw check`
 * (`tools/review-validator.ts`) keep the strict one. `review-left-out.ts`'s header is the
 * argument for the split.
 *
 * Three steps. The shapes another build wrote that are not a key (`readOtherBuildShapes`) are read
 * first. Then the strict schema: when it objects to keys it does not know, they are removed where
 * zod found them and the document is parsed once more. One more pass is enough, and only one is
 * made. zod checks a `strictObject`'s known keys whatever else it holds, so the first pass reports
 * every unknown key in the tree at once, and removing a key changes nothing a known key is checked
 * against; a key inside an unknown key is never reported because zod never looks inside one. No
 * union anywhere in `ReviewArtifact` has a `strictObject` arm (an arm's unknown key would come back
 * folded inside an `invalid_union` and never be removed, so the file would be refused). Both are
 * held in `review.test.ts`: the one more pass by an outline with unknown keys at two depths, and
 * the unions by a walk over the schema itself. Last, what reached the artifact is compared with
 * what was read (`droppedKeys`), which names every key the parse did not keep, the ones a plain
 * `z.object` drops without a word among them.
 *
 * A file that fails for any reason but unknown keys fails with the second pass's issues: the same
 * as before for a file with no unknown key, and for one with both, the problem that is still
 * there rather than a key that is no longer one. */
export function parseArtifactTolerantly(bytes: string): ReadArtifactBytes {
  const parsedJson = parseJsonDocument(bytes);
  if (!parsedJson.ok) {
    return parsedJson;
  }
  const shapes = readOtherBuildShapes(parsedJson.document);
  let parsed = ReviewArtifact.safeParse(shapes.document);
  if (!parsed.success) {
    const unknown = parsed.error.issues.filter(
      (issue): issue is z.core.$ZodIssueUnrecognizedKeys => issue.code === "unrecognized_keys",
    );
    if (unknown.length === 0) {
      return { ok: false, issues: parsed.error.issues };
    }
    parsed = ReviewArtifact.safeParse(withoutUnknownKeys(shapes.document, unknown));
    if (!parsed.success) {
      return { ok: false, issues: parsed.error.issues };
    }
  }
  return {
    ok: true,
    artifact: parsed.data,
    leftOut: leftOutOf(
      [...shapes.fields, ...droppedKeys(shapes.document, parsed.data)],
      shapes.wholeFileRanges,
    ),
  };
}

/** Bound on the sentence below, because part of it can be the file's own text, and an artifact
 * is up to 32 MiB of untrusted JSON: an absurd piece of it would otherwise ride into the
 * open-failure banner as one unbreakable text node — the bound `RepoPath` carries, for the same
 * reason. zod names an unrecognized key back, which the open path no longer reports (it drops the
 * key, `parseArtifactTolerantly`), but a JSON engine's message quotes the bytes it stopped at, and
 * how much of them is the engine's choice: V8 quotes about ten characters, JavaScriptCore over
 * two hundred. No honest message comes close. */
const MAX_REASON_LENGTH = 200;

/** The first thing zod objected to, as one line a reader can act on: `path — message`, or the
 * message alone when the objection is about the document as a whole (bytes that are not JSON,
 * an unrecognized key at the root). Only the first, because this ends up in a banner — the
 * full list is a report, and `rvw check` already prints one.
 *
 * The locator is zod's own `toDotPath` rather than a `join(".")`, for the reason the validator
 * uses it: it brackets array indices (`comments[2].endLine`) and escapes a key containing a
 * dot, so the path names exactly one place in the file the reader has open. */
export function firstIssueReason(issues: readonly z.core.$ZodIssue[]): string {
  const issue = issues[0];
  if (issue === undefined) {
    // Unreachable: a failed parse reports at least one issue, and the JSON arm above builds
    // its own. Answered rather than asserted — an open must not throw on the way to a banner.
    return "The file is not a valid review.";
  }
  const path = z.core.toDotPath(issue.path);
  const reason = path === "" ? issue.message : `${path} — ${issue.message}`;
  return reason.length > MAX_REASON_LENGTH ? `${reason.slice(0, MAX_REASON_LENGTH)}…` : reason;
}

/** What an open knows about a review beyond its artifact: what the tolerant read left out of it,
 * and, for a folder or a zip, its digest status. */
export type ImportFacts = { leftOut: ReviewLeftOut | null; digest: ReviewDigest | null };

/** Untrusted artifact text → a validated review, or a typed failure — never a throw. Parses with
 * `parseArtifactTolerantly` (never trusts disk/CLI bytes, and says what it left out), then
 * `importArtifact`. The app's open reads every kind through `shared/node/review-store/` and calls
 * `importArtifact` itself; this is the same import for a JSON text in hand. */
export function importReview(bytes: string, stamp: ReviewStamp): ImportReviewResult {
  const parsed = parseArtifactTolerantly(bytes);
  if (!parsed.ok) {
    return { ok: false, error: "invalidContent", reason: firstIssueReason(parsed.issues) };
  }
  return {
    ok: true,
    review: importArtifact(parsed.artifact, { leftOut: parsed.leftOut, digest: null }, stamp),
  };
}

/** A parsed artifact → the review a session is made from. Stamps app-assigned identity onto each
 * comment and each layer, and derives what the artifact deliberately does not carry: the repo's
 * name from its path, the flat layer array from the nested one. Separate from any parse, so a
 * folder, a zip and a `.reviewer.json` are stamped by one function whichever read made the
 * artifact. */
export function importArtifact(
  artifact: ReviewArtifact,
  facts: ImportFacts,
  stamp: ReviewStamp,
): ImportedReview {
  const comments: Comment[] = artifact.comments.map((comment) => ({
    ...comment,
    id: stamp.newId(),
  }));
  return {
    repo: { path: artifact.repo, name: repoDisplayName(artifact.repo) },
    base: artifact.base,
    head: artifact.head,
    patch: artifact.patch ?? null,
    reviewedHead: artifact.reviewedHead ?? null,
    pr: artifact.pr ?? null,
    overview: artifact.overview ?? null,
    comments,
    layers: flattenLayers(artifact.layers, stamp),
    ...(facts.leftOut === null ? {} : { leftOut: facts.leftOut }),
    ...(facts.digest === null ? {} : { digest: facts.digest }),
  };
}
