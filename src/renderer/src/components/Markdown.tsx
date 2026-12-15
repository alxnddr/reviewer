import {
  createContext,
  useContext,
  useMemo,
  type ReactElement,
  type ReactNode,
  type RefObject,
} from "react";
import ReactMarkdown, { defaultUrlTransform, type Components } from "react-markdown";
import type { PluggableList } from "unified";
import { isAllowedExternalUrl } from "../../../shared/external-url";
import {
  INLINE_MARKDOWN_PLUGINS,
  MARKDOWN_PLUGINS,
  readLinkTarget,
  remarkFileReferences,
  type ProseTier,
  type ReferenceSpan,
} from "../../../shared/markdown";
import { DOCUMENT_PLUGINS, parseDocument } from "../../../shared/document";
import { diagramLanguage, fenceSource, type DiagramLanguage } from "../../../shared/diagrams";
import { remarkGitHubReferences } from "../../../shared/markdown-autolinks";
import type { PullRequest } from "../../../shared/pull-request";
import { Button } from "@/components/ui/button";
import { TooltipHint } from "@/components/ui/tooltip";
import { FileTypeIcon } from "@/components/FileTypeIcon";
import { InlineCode } from "@/components/InlineCode";
import { MermaidDiagram } from "@/components/MermaidDiagram";
import { DocumentTagElement } from "@/components/document/tags";
import { CodeFence } from "@/components/document/CodeFence";
import { ReladrawDiagram } from "@/components/document/ReladrawDiagram";
import {
  DocumentFiguresContext,
  InLink,
  type DocumentFigures,
} from "@/components/document/context";
import { OutsideReference } from "@/components/document/OutsideReference";
import { remarkTagMarks, TAG_MARK } from "@/lib/document-tags";
import {
  fenceLanguage,
  lineMarker,
  outsideDiffPaths,
  type FigureFiles,
} from "@/lib/document-figures";
import type { HeadSource } from "@/lib/head-files";
import type { ChapterLinks } from "@/lib/chapter-link";
import type { FindingLinks } from "@/lib/finding-link";
import { githubReferenceUrl } from "@/lib/github-links";
import { remarkDescriptionHtml } from "@/lib/description-html";
import { readFence } from "@/lib/mermaid";
import { cn } from "@/lib/utils";

// The app's prose, rendered: the markdown a layer `description`, the overview `body`, and a
// comment body all share. remark parses it (CommonMark + GFM, see `shared/markdown.ts`);
// everything below is *presentation* — the app's face for each element, and nothing about the
// grammar. One component so the chapter band, the Guide, and the comment card can never
// render the same prose three different ways, and so a surface added later inherits the whole
// language instead of re-deciding which slice of it to support.
//
// `links` is what a surface can *navigate*, and it is optional because navigation is the
// one thing that differs: the artifact's own prose resolves file references against the
// diff, so a chip always lands on something on screen and an absent target is inert — the
// rule `rvw check` gates against. A comment carries no such contract (it is written
// against one line, and a stranded one names a file that left the diff), so it renders
// the same prose with every reference inert. Web links work on every surface: the main
// process hands an outbound navigation to the OS browser, and drops anything not https.
//
// `tier` is the other thing a surface chooses — which of the two prose tiers
// `shared/markdown.ts` describes it is — and it is opt-in: the overview and a layer
// description are `tier="document"`, a comment is the default. The document tier draws a
// ```mermaid or ```reladraw fence as a diagram (`MermaidDiagram`, `document/ReladrawDiagram`) and
// a component tag with its component (`components/document/tags.tsx`); the comment tier does
// neither. A comment is read beside
// the code, and a card that unfolds into a figure has stopped being a comment — so there a
// mermaid fence stays what every fence is, its source. Comment by default rather than
// document, so a surface added later gets the quiet answer until someone decides otherwise,
// and `MermaidDiagram.test.ts` holds the comment surfaces to it.
//
// A document-tier field is parsed with `DOCUMENT_PLUGINS` — the gate's own list — and may fail
// to parse where the comment tier cannot (an unclosed tag, a stray `<`). The gate refuses such
// a field, but this component reads artifacts nobody gated, so it never throws on one: a field
// that does not parse is drawn exactly as it was before tags existed, as comment-tier
// markdown (its mermaid fences still drawn), with any tag in it shown as the text it is.
//
// The document tier also draws *code* the way the diff does: a fence that names a language is
// highlighted by `@pierre/diffs` in the diff pane's worker pool (`components/document/
// CodeFence.tsx`), and a `<Diff>` tag cuts its lines out of the loaded diff
// (`components/document/DiffSlice.tsx`). The diff they cut from is `figures` — the one thing a
// figure needs that its own attributes cannot say — handed down through a context because
// react-markdown hands a tag's renderer nothing but the element (`components/document/
// context.ts`).
//
// Code *outside* the diff is read at the review's head (`head`, `lib/head-files.ts`): a `<Code>`
// tag draws its lines as an excerpt, and a reference to a file the diff does not carry — which
// the gate now checks against the head rather than refusing — opens those lines in a popover
// over the prose (`components/document/OutsideReference.tsx`) instead of navigating the diff pane
// to a file that is not in it. Only the document tier does either; a comment's references stay
// inert, as they always were.
//
// A `<Chapter>` names another chapter of the review and opens it (`components/document/
// ChapterLink.tsx`) through `chapters` — the session's layers and the store's layer navigation,
// handed in by a surface that navigates, like `links`. Absent, it reads as its words. A
// `<Finding>` opens one of the review's comments the same way, through `findings` — the
// session's comments and the rail row's own `focusComment` (`components/document/FindingCard.tsx`).
//
// `github` is another choice, opt-in the same way and read on either tier: the pull request a
// review is of, which turns GitHub's own shorthand in the prose — `#123`, `owner/repo#123`, a
// commit sha, `@login` — into links (`shared/markdown-autolinks.ts` says what counts and what never does). A surface passes
// it only for a review that names a pull request, because a bare `#123` means an issue in *that*
// repository. The "For the author" text never takes it: that is what gets posted, and GitHub
// links it itself once it is there.
//
// `descriptionHtml` is one more, and only a pull request's description passes it — comment-tier
// prose, since the document tier's grammar has no raw HTML to read (`shared/document.ts`): GitHub's
// editor fills descriptions with raw HTML (a pasted screenshot's `<img>`, `<details>`), which
// this renderer never draws as HTML, so there it is read as the prose it shows first
// (`lib/description-html.ts`). Everywhere else a tag stays its source, which an agent writing
// about HTML means.
//
// A web link is drawn as a link only when main will open it (`shared/external-url.ts`, https
// only). An `http:` or `mailto:` target used to render as a link and do nothing when clicked;
// now it renders as its words.
//
// `InlineProse`, below `Markdown`, is the comment tier restricted to inline, for the overview's
// one-line `about` and `because` on the Summary: the same element faces, parsed with
// `INLINE_MARKDOWN_PLUGINS` — the comment tier's grammar with its block constructs switched off
// in the tokenizer, so a `# ` or a fence opening the line is the characters typed — and with a
// link or an image drawn as its words. Inline is held by the grammar rather than by dropping
// block elements after the parse, which would have eaten the `# ` and kept the heading's words,
// and the link by the renderer, because the keys promise the gate no reference to check: a
// `[x](src/a.ts:1)` there is the word x, never a chip.

/** Where a reference may land, on a surface that can navigate; undefined on one that
 * cannot, which is the whole difference between the artifact's prose and a comment body —
 * so the set and the way into it arrive together or not at all, rather than as two props
 * that can disagree. */
export type ProseLinks = {
  /** The files a reference may resolve to — the soloed subset in a chapter band, the
   * whole diff on the Guide and the Summary. Paths only: whether the *line* a reference names still
   * places is the store's question to answer, since it holds the diff's hunks — so a
   * reference into a file that is here is live, and one whose line has drifted lands on
   * the file the way a stranded comment does. The gate is what makes that rare. */
  paths: readonly string[];
  onSelect: (path: string, span: ReferenceSpan | null) => void;
};

/** Set inside a fenced block, where the `code` element is quoted source rather than an
 * inline token — the one thing the element itself cannot say (hast spells both `code`,
 * and a fence carries a language class only when its author wrote one). */
const InFence = createContext(false);

type FileChipProps = {
  /** What the prose calls it — a link's label, or the path itself. */
  label: ReactNode;
  /** What it resolves to, which is what the icon is drawn from: a chip may be labelled
   * anything, but it always stands for one real file in the diff. */
  path: string;
  /** The line range it points at, or null for the whole file. */
  span: ReferenceSpan | null;
  onSelect: () => void;
};

/** A resolved file reference: a chip that jumps the diff to the file. Set in the prose's
 * own face, not mono — it names a file, it does not quote code, and a mono run inside a
 * sentence reads as a foreign body. Sized and padded a step tighter than the button's `xs`
 * so the chip sits *in* the line rather than swelling it.
 *
 * Laid out `inline-block`, not the button's default `inline-flex`: a flex box takes its
 * baseline from its *first item*, which here is the icon — a glyph with no baseline of its
 * own, so the browser synthesises one at its bottom edge and the whole chip rides above the
 * sentence it sits in. As an inline block the baseline comes from the chip's own line of
 * text, which is the label, so the label sits on the prose's baseline exactly as the words
 * either side of it do. Height then follows from the line box (no fixed `h-*`, which an
 * inline block would honour and force the text off-centre inside its own border), and the
 * icon goes back to being an inline glyph nudged onto the text's optical middle. */
function FileChip({ label, path, span, onSelect }: FileChipProps): ReactElement {
  return (
    <Button
      type="button"
      variant="chrome"
      size="xs"
      onClick={onSelect}
      className="mx-0.5 inline-block h-auto rounded-[5px] bg-field px-1.5 align-baseline text-sm leading-5 text-foreground hover:bg-border"
    >
      {/* The file's own type glyph, exactly as the tree and the doc's file rows draw it —
          a file looks like itself wherever the app names it, mid-sentence included. */}
      <FileTypeIcon path={path} className="mr-1 inline size-3.5 align-[-0.2em]" />
      {label}
      {/* Mono and quiet, and no space before it: a line number is a coordinate, not a word,
          and set in the prose face at full contrast it read as part of the label. */}
      {span !== null && (
        <span className="font-mono text-xs text-text-muted">{lineMarker(span)}</span>
      )}
    </Button>
  );
}

/** Unresolved reference on a surface that navigates: the target is not in this diff.
 * Shown as a label, never a dead click — and in the same face and inset as the live chip,
 * so the only difference a reader sees is the one that matters (no border weight, no
 * hover, no icon). */
function DeadRef({ label }: { label: ReactNode }): ReactElement {
  return (
    <TooltipHint content="Not in this diff" side="top" align="center">
      <span className="mx-0.5 rounded-[5px] px-1.5 text-sm text-text-muted">{label}</span>
    </TooltipHint>
  );
}

/** A reference on a surface that navigates nowhere — a comment's `[label](path)`. It reads
 * as its label, in the sentence's own face: a chip would promise a click the surface cannot
 * honour, and the raw path inline would be noise in a body that is three lines long. The
 * dotted underline is the standard "there is more behind this word" mark, and the hint
 * carries what it stands for, so nothing the author wrote is lost. */
function InertRef({ label, path }: { label: ReactNode; path: string }): ReactElement {
  return (
    <TooltipHint content={path} side="top" align="center">
      <span className="underline decoration-text-faint decoration-dotted underline-offset-2">
        {label}
      </span>
    </TooltipHint>
  );
}

/** The diagram a fence names, drawn — one arm per `DiagramLanguage` and no default, so a language
 * added to `shared/diagrams.ts` (which the gate then checks) cannot reach the page undrawn. */
function DiagramFence({
  language,
  source,
  fence,
}: {
  language: DiagramLanguage;
  source: string;
  fence: ReactElement;
}): ReactElement {
  switch (language) {
    case "mermaid":
      return <MermaidDiagram source={source} fence={fence} />;
    case "reladraw":
      return <ReladrawDiagram source={source} fence={fence} />;
  }
}

/** Markers in the faint ink: they structure the text, they are not the text. */
const LIST_CLASS = "space-y-1 pl-5 marker:text-text-faint";

/** How each element of the grammar is set. Built per surface because three things differ —
 * the anchor (where a reference can go), whether a mermaid fence is drawn, and whether
 * component tags are; everything else is the app's fixed face for prose. */
function proseComponents(
  links: ProseLinks | undefined,
  diagrams: boolean,
  tags: boolean,
): Components {
  const diffFiles = new Set(links?.paths ?? []);

  return {
    // A component tag arrives as a `div` (block) or `span` (inline) carrying its mark
    // (`lib/document-tags.ts`); nothing else in this grammar produces either element, and one
    // that carries no mark is drawn as the plain element it is.
    ...(tags
      ? {
          div: ({ node, children }) => (
            <DocumentTagElement mark={node?.properties[TAG_MARK]} placement="block">
              {children}
            </DocumentTagElement>
          ),
          span: ({ node, children }) => (
            <DocumentTagElement mark={node?.properties[TAG_MARK]} placement="inline">
              {children}
            </DocumentTagElement>
          ),
        }
      : {}),
    p: ({ children }) => <p className="wrap-anywhere">{children}</p>,
    // Two ranks, both under the section headings the prose already sits beneath: `#`/`##`
    // read at the body size in the medium weight (what a nested overview section takes),
    // deeper levels drop to the small size. Rendered as h3/h4 — every surface that shows
    // prose puts its own h1/h2 above it.
    h1: ({ children }) => <h3 className="text-base font-medium wrap-anywhere">{children}</h3>,
    h2: ({ children }) => <h3 className="text-base font-medium wrap-anywhere">{children}</h3>,
    h3: ({ children }) => <h4 className="text-sm font-medium wrap-anywhere">{children}</h4>,
    h4: ({ children }) => <h4 className="text-sm font-medium wrap-anywhere">{children}</h4>,
    h5: ({ children }) => <h4 className="text-sm font-medium wrap-anywhere">{children}</h4>,
    h6: ({ children }) => <h4 className="text-sm font-medium wrap-anywhere">{children}</h4>,
    ul: ({ children, className }) => (
      // A task list carries its own boxes, so it drops the discs it would otherwise
      // double up on (the class is GFM's own mark on the element).
      <ul
        className={`${className?.includes("contains-task-list") === true ? "list-none" : "list-disc"} ${LIST_CLASS}`}
      >
        {children}
      </ul>
    ),
    ol: ({ children, start }) => (
      <ol start={start} className={`list-decimal ${LIST_CLASS}`}>
        {children}
      </ol>
    ),
    li: ({ children }) => <li className="wrap-anywhere">{children}</li>,
    // Inert by construction — a checkbox in read-only prose reports the author's state,
    // it does not take the reader's.
    input: ({ checked, type }) =>
      type === "checkbox" ? (
        <input type="checkbox" checked={checked} readOnly className="mr-1.5 align-[-0.1em]" />
      ) : null,
    blockquote: ({ children }) => (
      <blockquote className="border-l-2 border-border-strong pl-3 wrap-anywhere text-text-muted">
        {children}
      </blockquote>
    ),
    // Quoted code is a foreign body and dresses like one: hairline frame, faint tinted
    // ground, mono a step under the reading size — the diff snippet's own surface. It
    // scrolls sideways rather than wrapping; wrapped code lies about its line breaks. Its
    // inline-size containment keeps a long line out of every ancestor's intrinsic width, so
    // it scrolls in place instead of widening a diff column or a sheet.
    //
    // A diagram fence (mermaid, reladraw) is decided here and not in `code`, one element
    // down, where the language class actually arrives: by then the block is already inside
    // this `<pre>`, and a diagram is not preformatted text. So the hast node is read for its
    // language (`readFence`, then `diagramLanguage` — the gate's own reading of an info
    // string), and the fence built below is handed over whole — it is what the diagram shows
    // while it loads and what it falls back to when the text does not draw.
    //
    // A fence naming a language the highlighter knows is the document tier's other figure
    // (`CodeFence`), decided at the same element for the same reason. The comment tier keeps
    // every fence plain: a comment is plain CommonMark by rule.
    pre: ({ children, node }) => {
      const fence = (
        <pre className="overflow-x-auto rounded-md contain-inline-size border border-border bg-border/20 px-3 py-2 font-mono text-sm leading-6 whitespace-pre">
          <InFence value={true}>{children}</InFence>
        </pre>
      );
      if (!diagrams) {
        return fence;
      }
      const code = readFence(node);
      if (code === null) {
        return fence;
      }
      const diagram = diagramLanguage(code.language);
      if (diagram !== null) {
        // `fenceSource`: the hast text carries a newline the gate's source does not, and the
        // drawer must be handed the very string `rvw` checked.
        return <DiagramFence language={diagram} source={fenceSource(code.text)} fence={fence} />;
      }
      const language = fenceLanguage(code.language);
      return language === null ? fence : <CodeFence language={language} text={code.text} />;
    },
    code: ({ children }) => <CodeSpan>{children}</CodeSpan>,
    // The hairline the doc already draws at its section boundaries.
    hr: () => <hr className="border-border" />,
    // A step past the headings' `font-medium`: a heading gets its contrast from size and
    // placement, an inline bold has only weight — at 500 it disappears into the sentence.
    strong: ({ children }) => <strong className="font-semibold">{children}</strong>,
    em: ({ children }) => <em className="italic">{children}</em>,
    del: ({ children }) => <del className="text-text-muted line-through">{children}</del>,
    a: ({ children, href }) => (
      <ProseLink href={href ?? ""} links={links} files={diffFiles}>
        {children}
      </ProseLink>
    ),
    // An image is its alt text, linked to where it is. The app draws no remote image — the
    // window's CSP would block one and leave a broken frame — and a pull request's description,
    // full of screenshots, is prose this renderer draws too.
    img: ({ alt, src }) => (
      <ProseLink href={typeof src === "string" ? src : ""} links={links} files={diffFiles}>
        {alt === undefined || alt === "" ? "Image" : alt}
      </ProseLink>
    ),
    // A table is a small figure inside the prose, not a page element: hairlines, a tinted
    // header row, and its own horizontal scroll so a wide one never widens the column (the
    // fence's containment); its words break only at spaces, whatever the prose around it does.
    table: ({ children }) => (
      <div className="overflow-x-auto contain-inline-size">
        <table className="w-full border-collapse text-sm break-normal">{children}</table>
      </div>
    ),
    thead: ({ children }) => <thead className="bg-border/20">{children}</thead>,
    tr: ({ children }) => <tr className="border-b border-border last:border-0">{children}</tr>,
    th: ({ children, style }) => (
      <th style={style} className="px-2 py-1 text-left font-medium">
        {children}
      </th>
    ),
    td: ({ children, style }) => (
      <td style={style} className="px-2 py-1 align-top">
        {children}
      </td>
    ),
  };
}

/** react-markdown's own href sanitizer, minus the one case it gets wrong for this app: it
 * blanks any target whose first colon precedes a `/` and is not a known protocol, which is
 * `index.ts:12` — a line reference to a file at the repo root. A reference is handed through
 * untouched (`ProseLink` renders it as a chip or a dead label, never as an `<a href>`, so
 * nothing it returns can become a navigation), and everything else keeps the library's
 * default, which is what keeps `javascript:` and `data:` out of an href in prose the app did
 * not write. */
function referenceAwareUrlTransform(url: string): string {
  return readLinkTarget(url).kind === "external" ? defaultUrlTransform(url) : url;
}

/** A `code` element, which hast spells the same inside a fence and inside a sentence: in a
 * fence it is the block's own text and takes the block's face, inline it is the chip. */
function CodeSpan({ children }: { children: ReactNode }): ReactElement {
  return useContext(InFence) ? <code>{children}</code> : <InlineCode>{children}</InlineCode>;
}

type ProseLinkProps = {
  href: string;
  links: ProseLinks | undefined;
  /** The files the surface can navigate to, which a reference's *path* is matched against. */
  files: ReadonlySet<string>;
  children: ReactNode;
};

/** A link, read the app's way (`readLinkTarget`, shared with the gate): the web opens in the
 * browser (the main process routes an outbound navigation and refuses anything but https),
 * and a path — with or without a line suffix — is a file reference: a chip when the surface
 * can go there, inert when it cannot.
 *
 * A malformed target takes the dead-reference path rather than one of its own, which is
 * exactly what it is: a reference to a place that is not in this diff, because no such place
 * exists. It is also the one arm the artifact's own prose cannot reach — the gate refuses a
 * draft carrying one — so what it really serves is a comment body, which nothing gates. */
function ProseLink({ href, links, files, children }: ProseLinkProps): ReactElement {
  // Read before any return, as a hook must be: what a document surface knows about the whole
  // diff and the head, for a reference to a file outside it. A comment surface has no provider
  // and reads the context's empty default.
  const { diffPaths, head } = useContext(DocumentFiguresContext);
  const inLink = useContext(InLink);
  // Inside another link's words — a `<Chapter>`'s, in an artifact nobody gated (the gate
  // refuses it as `linkInLink`) — the words alone: a chip or an anchor here would be a
  // control inside that link's button. Everything drawn below holds its own words under
  // `InLink` for the same reason, the other way round.
  if (inLink) {
    return <span>{children}</span>;
  }
  const label = <InLink value={true}>{children}</InLink>;
  const target = readLinkTarget(href);
  if (target.kind === "external" && !isAllowedExternalUrl(href)) {
    // Main would refuse it (`main/external-links.ts`), so it is not offered as a click. The
    // words stay; the address is in the hint for a reader who wants to copy it by hand.
    return (
      <TooltipHint
        content={href === "" ? "Not a link Reviewer opens" : href}
        side="top"
        align="center"
      >
        <span>{children}</span>
      </TooltipHint>
    );
  }
  if (target.kind === "external") {
    return (
      <a href={href} className="underline decoration-text-faint underline-offset-2">
        {label}
      </a>
    );
  }
  const path = target.kind === "reference" ? target.path : href;
  const span = target.kind === "reference" ? target.span : null;
  if (links === undefined) {
    return <InertRef label={label} path={href} />;
  }
  if (!files.has(path)) {
    // Outside the *whole* diff, on a surface with a head to read it at: the lines open in a
    // reader where the reference is. A file another chapter shows is not outside the diff — it is
    // outside what this soloed surface navigates — and stays dead, as it always was; so does
    // every reference while the diff is still loading (`diffPaths` null), and every one on a
    // review with no repository behind it.
    return target.kind === "reference" &&
      head !== null &&
      diffPaths !== null &&
      !diffPaths.has(path) ? (
      <OutsideReference label={label} path={path} span={span} />
    ) : (
      <DeadRef label={label} />
    );
  }
  return (
    <FileChip label={label} path={path} span={span} onSelect={() => links.onSelect(path, span)} />
  );
}

type MarkdownProps = {
  text: string;
  /** Where a reference may land, on a surface that can navigate; omitted on one that
   * cannot, which renders every reference inert. */
  links?: ProseLinks | undefined;
  className?: string;
  /** Which prose tier this is. The artifact's own prose (the overview body, a layer
   * description) is `"document"`: diagram fences drawn as diagrams, component tags drawn by
   * their components. A comment surface leaves it at `"comment"` — see the header. */
  tier?: ProseTier;
  /** The diff a document's code figures are cut from — the *whole* loaded diff, whatever subset
   * `links` navigates — on a document-tier surface. Omitted, a `<Diff>` draws a quiet line in
   * place of its lines; a comment surface has no figures to feed. */
  figures?: FigureFiles | undefined;
  /** Where code outside the diff is read, on a document-tier surface — a `<Code>`'s lines, and
   * the reader a reference to a file the diff does not carry opens. Null or omitted, both draw a
   * quiet unavailable line and such a reference is dead. */
  head?: HeadSource | null | undefined;
  /** The review's chapters and the way into one, on a document-tier surface that navigates —
   * what a `<Chapter>` opens. Omitted, a `<Chapter>` reads as its words. Hold it stable
   * (`useMemo`): every figure on the surface re-reads the context when it changes. */
  chapters?: ChapterLinks | undefined;
  /** The review's comments and the way into one, on a document-tier surface that navigates —
   * what a `<Finding>` opens. Omitted, its card is drawn without the door. Hold it stable
   * (`useMemo`), for `chapters`' reason. */
  findings?: FindingLinks | undefined;
  /** Read GitHub's shorthand as links into this pull request's repository. Only the artifact's
   * prose and a comment's body and evidence of a review that names one pass it — see the
   * header. */
  github?: PullRequest | null | undefined;
  /** Read raw HTML as the words, images and breaks it shows, rather than as its source. Only a
   * pull request's description passes it — see the header. */
  descriptionHtml?: boolean;
  /** The measured block when a caller fits a panel to the prose's own height
   * (`lib/fit-panel.ts`); absent everywhere the prose just flows. */
  ref?: RefObject<HTMLDivElement | null> | undefined;
};

export function Markdown({
  text,
  links,
  tier = "comment",
  figures,
  head = null,
  chapters,
  findings,
  github = null,
  descriptionHtml = false,
  className,
  ref,
}: MarkdownProps): ReactElement {
  const paths = links?.paths;
  const onSelect = links?.onSelect;
  const diagrams = tier === "document";

  // Whether this text is read as the document tier, which is a question about the text: one
  // that does not parse falls back to the comment tier's grammar (see the header). The parse
  // is the gate's own, run once per text — react-markdown parses again to render, which is
  // the price of never handing it a text that would throw inside it.
  const tagged = useMemo(() => diagrams && parseDocument(text).ok, [diagrams, text]);

  // Keyed on the file set rather than the `links` object, which callers build inline: a
  // new plugin list re-parses the prose, and prose does not change because its parent
  // re-rendered. The pull request is a value off the session's origin, which keeps its
  // identity for the session's life.
  const plugins = useMemo<PluggableList>(
    () => [
      ...(tagged ? [...DOCUMENT_PLUGINS, remarkTagMarks] : MARKDOWN_PLUGINS),
      // Before the shorthand, so `#12` in a `<summary>` is linked like any other words.
      ...(descriptionHtml ? [remarkDescriptionHtml] : []),
      ...(paths === undefined ? [] : [remarkFileReferences(new Set(paths))]),
      ...(github === null
        ? []
        : [remarkGitHubReferences((reference) => githubReferenceUrl(github, reference))]),
    ],
    [paths, tagged, github, descriptionHtml],
  );
  const components = useMemo(
    () =>
      proseComponents(
        paths === undefined || onSelect === undefined ? undefined : { paths, onSelect },
        diagrams,
        tagged,
      ),
    [paths, onSelect, diagrams, tagged],
  );

  // The pipeline runs on render, and a comment card re-renders with the diff it hangs in —
  // so the parse is held against its three real inputs. Nothing here changes because a
  // parent scrolled.
  const rendered = useMemo(
    () => (
      <ReactMarkdown
        remarkPlugins={plugins}
        components={components}
        urlTransform={referenceAwareUrlTransform}
      >
        {text}
      </ReactMarkdown>
    ),
    [plugins, components, text],
  );

  // What the figures read, held so a figure re-renders only when the diff or the links it reads
  // change, not whenever the prose's parent does.
  const figureContext = useMemo((): DocumentFigures => {
    const files: FigureFiles = figures ?? { phase: "unavailable" };
    return {
      files,
      diffPaths: outsideDiffPaths(files),
      head,
      links: paths === undefined || onSelect === undefined ? undefined : { paths, onSelect },
      chapters,
      findings,
    };
  }, [figures, head, paths, onSelect, chapters, findings]);

  return (
    // Prose sets its own whitespace mode wherever it is mounted. A comment card hangs
    // *inside* the diff, which renders `white-space: pre` so a code line keeps its own
    // spaces — inherited into prose, that turns every insignificant newline between two
    // markdown blocks into a blank line on the card. A fence opts back in (above); it is
    // the only part of prose whose line breaks are the author's.
    <div ref={ref} className={cn("whitespace-normal", className)}>
      {diagrams ? (
        <DocumentFiguresContext value={figureContext}>{rendered}</DocumentFiguresContext>
      ) : (
        rendered
      )}
    </div>
  );
}

/** The faces `InlineProse` draws with: the prose's own, less every way out. A paragraph is the
 * run of words it holds, and a link or an image is its words, since nothing in a key is a place
 * to go (the header). */
const INLINE_COMPONENTS: Components = {
  ...proseComponents(undefined, false, false),
  p: ({ children }) => children,
  a: ({ children }) => children,
  img: ({ alt }) => alt,
};

type InlineProseProps = { text: string; className?: string };

/** A one-line value read as comment-tier inline markdown: code spans and emphasis drawn, nothing
 * else read (the header). An inline element, so the caller's block sets the line's size, clamp
 * and wrap. */
export function InlineProse({ text, className }: InlineProseProps): ReactElement {
  return (
    <span className={cn("whitespace-normal break-words", className)}>
      <ReactMarkdown remarkPlugins={INLINE_MARKDOWN_PLUGINS} components={INLINE_COMPONENTS}>
        {text}
      </ReactMarkdown>
    </span>
  );
}
