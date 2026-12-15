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

export type ProseLinks = {
  paths: readonly string[];
  onSelect: (path: string, span: ReferenceSpan | null) => void;
};

const InFence = createContext(false);

type FileChipProps = {
  label: ReactNode;
  path: string;
  span: ReferenceSpan | null;
  onSelect: () => void;
};

function FileChip({ label, path, span, onSelect }: FileChipProps): ReactElement {
  return (
    <Button
      type="button"
      variant="chrome"
      size="xs"
      onClick={onSelect}
      // inline-block, not inline-flex: a flex box takes its baseline from the icon and lifts the chip off the text.
      className="mx-0.5 inline-block h-auto rounded-[5px] bg-field px-1.5 align-baseline text-sm leading-5 text-foreground hover:bg-border"
    >
      <FileTypeIcon path={path} className="mr-1 inline size-3.5 align-[-0.2em]" />
      {label}
      {span !== null && (
        <span className="font-mono text-xs text-text-muted">{lineMarker(span)}</span>
      )}
    </Button>
  );
}

function DeadRef({ label }: { label: ReactNode }): ReactElement {
  return (
    <TooltipHint content="Not in this diff" side="top" align="center">
      <span className="mx-0.5 rounded-[5px] px-1.5 text-sm text-text-muted">{label}</span>
    </TooltipHint>
  );
}

function InertRef({ label, path }: { label: ReactNode; path: string }): ReactElement {
  return (
    <TooltipHint content={path} side="top" align="center">
      <span className="underline decoration-text-faint decoration-dotted underline-offset-2">
        {label}
      </span>
    </TooltipHint>
  );
}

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

const LIST_CLASS = "space-y-1 pl-5 marker:text-text-faint";

const TAG_COMPONENTS: Components = {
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
};

const PLAIN_COMPONENTS: Components = {
  p: ({ children }) => <p className="wrap-anywhere">{children}</p>,
  h1: ({ children }) => <h3 className="text-base font-medium wrap-anywhere">{children}</h3>,
  h2: ({ children }) => <h3 className="text-base font-medium wrap-anywhere">{children}</h3>,
  h3: ({ children }) => <h4 className="text-sm font-medium wrap-anywhere">{children}</h4>,
  h4: ({ children }) => <h4 className="text-sm font-medium wrap-anywhere">{children}</h4>,
  h5: ({ children }) => <h4 className="text-sm font-medium wrap-anywhere">{children}</h4>,
  h6: ({ children }) => <h4 className="text-sm font-medium wrap-anywhere">{children}</h4>,
  ul: ({ children, className }) => (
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
  input: ({ checked, type }) =>
    type === "checkbox" ? (
      <input type="checkbox" checked={checked} readOnly className="mr-1.5 align-[-0.1em]" />
    ) : null,
  blockquote: ({ children }) => (
    <blockquote className="border-l-2 border-border-strong pl-3 wrap-anywhere text-text-muted">
      {children}
    </blockquote>
  ),
  code: ({ children }) => <CodeSpan>{children}</CodeSpan>,
  hr: () => <hr className="border-border" />,
  strong: ({ children }) => <strong className="font-semibold">{children}</strong>,
  em: ({ children }) => <em className="italic">{children}</em>,
  del: ({ children }) => <del className="text-text-muted line-through">{children}</del>,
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

function proseComponents(
  links: ProseLinks | undefined,
  diagrams: boolean,
  tags: boolean,
): Components {
  const diffFiles = new Set(links?.paths ?? []);

  return {
    ...(tags ? TAG_COMPONENTS : {}),
    ...PLAIN_COMPONENTS,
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
        return <DiagramFence language={diagram} source={fenceSource(code.text)} fence={fence} />;
      }
      const language = fenceLanguage(code.language);
      return language === null ? fence : <CodeFence language={language} text={code.text} />;
    },
    a: ({ children, href }) => (
      <ProseLink href={href ?? ""} links={links} files={diffFiles}>
        {children}
      </ProseLink>
    ),
    img: ({ alt, src }) => (
      <ProseLink href={typeof src === "string" ? src : ""} links={links} files={diffFiles}>
        {alt === undefined || alt === "" ? "Image" : alt}
      </ProseLink>
    ),
  };
}

// react-markdown's default transform blanks "index.ts:12"; references pass through, external URLs keep its sanitizer.
function referenceAwareUrlTransform(url: string): string {
  return readLinkTarget(url).kind === "external" ? defaultUrlTransform(url) : url;
}

function CodeSpan({ children }: { children: ReactNode }): ReactElement {
  return useContext(InFence) ? <code>{children}</code> : <InlineCode>{children}</InlineCode>;
}

type ProseLinkProps = {
  href: string;
  links: ProseLinks | undefined;
  files: ReadonlySet<string>;
  children: ReactNode;
};

function ProseLink({ href, links, files, children }: ProseLinkProps): ReactElement {
  const { diffPaths, head } = useContext(DocumentFiguresContext);
  const inLink = useContext(InLink);
  if (inLink) {
    return <span>{children}</span>;
  }
  const label = <InLink value={true}>{children}</InLink>;
  const target = readLinkTarget(href);
  if (target.kind === "external" && !isAllowedExternalUrl(href)) {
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
  links?: ProseLinks | undefined;
  className?: string;
  tier?: ProseTier;
  figures?: FigureFiles | undefined;
  head?: HeadSource | null | undefined;
  chapters?: ChapterLinks | undefined;
  findings?: FindingLinks | undefined;
  github?: PullRequest | null | undefined;
  descriptionHtml?: boolean;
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

  // A document-tier text that does not parse falls back to the comment tier rather than throw inside react-markdown.
  const tagged = useMemo(() => diagrams && parseDocument(text).ok, [diagrams, text]);

  // Keyed on paths, not on the links object callers build inline: a new plugin list re-parses the prose.
  const plugins = useMemo<PluggableList>(
    () => [
      ...(tagged ? [...DOCUMENT_PLUGINS, remarkTagMarks] : MARKDOWN_PLUGINS),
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

  // Comment cards hang inside the diff's white-space: pre; prose resets it.
  return (
    <div ref={ref} className={cn("whitespace-normal", className)}>
      {diagrams ? (
        <DocumentFiguresContext value={figureContext}>{rendered}</DocumentFiguresContext>
      ) : (
        rendered
      )}
    </div>
  );
}

const INLINE_COMPONENTS: Components = {
  ...proseComponents(undefined, false, false),
  p: ({ children }) => children,
  a: ({ children }) => children,
  img: ({ alt }) => alt,
};

type InlineProseProps = { text: string; className?: string };

export function InlineProse({ text, className }: InlineProseProps): ReactElement {
  return (
    <span className={cn("whitespace-normal break-words", className)}>
      <ReactMarkdown remarkPlugins={INLINE_MARKDOWN_PLUGINS} components={INLINE_COMPONENTS}>
        {text}
      </ReactMarkdown>
    </span>
  );
}
