import { useState, type ReactElement } from "react";
import { AlertTriangle, MessageSquare } from "lucide-react";
import { clamp } from "../../../shared/clamp";
import { countLabel } from "../../../shared/plural";
import type { PullRequest } from "../../../shared/pull-request";
import { chapterCommentLabel, type OverviewChapter, type OverviewFileEntry } from "@/lib/overview";
import type { ReadTally } from "@/lib/read-progress";
import type { FigureFiles } from "@/lib/document-figures";
import type { HeadSource } from "@/lib/head-files";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { TooltipHint } from "@/components/ui/tooltip";
import { FileTypeIcon } from "@/components/FileTypeIcon";
import { ReadRing } from "@/components/ReadRing";
import { Markdown, type ProseLinks } from "@/components/Markdown";
import type { ChapterLinks } from "@/lib/chapter-link";
import type { FindingLinks } from "@/lib/finding-link";

const FILES_SHOWN = 6;

const READ_ONE: ReadTally = { read: 1, total: 1 };

export function layerSectionDomId(layerId: string): string {
  return `overview-layer-${layerId}`;
}

function layerHeadingDomId(layerId: string): string {
  return `${layerSectionDomId(layerId)}-heading`;
}

const HEADING_TAGS = ["h2", "h3", "h4", "h5", "h6"] as const;

function headingTag(depth: number): (typeof HEADING_TAGS)[number] {
  const index = clamp(depth, 0, HEADING_TAGS.length - 1);
  return HEADING_TAGS[index] ?? "h2";
}

function LineCounts({
  additions,
  deletions,
}: {
  additions: number;
  deletions: number;
}): ReactElement {
  return (
    <span className="shrink-0 text-xs tabular-nums">
      {additions > 0 && <span className="text-diff-add-fg">+{additions}</span>}
      {additions > 0 && deletions > 0 && " "}
      {deletions > 0 && <span className="text-diff-del-fg">−{deletions}</span>}
      {additions === 0 && deletions === 0 && <span className="text-text-faint">0</span>}
    </span>
  );
}

function ChapterChip({ children }: { children: string }): ReactElement {
  return <span className="shrink-0 text-xs font-normal text-text-muted">{children}</span>;
}

type FileRowProps = {
  entry: OverviewFileEntry;
  onOpen: () => void;
};

function FileNote({ note }: { note: string | null }): ReactElement {
  if (note === null) {
    return <span className="min-w-0 flex-1" />;
  }
  return (
    <TooltipHint content={note} whenTruncated side="top" align="start">
      <span className="ml-1.5 flex min-w-0 flex-1 items-center text-xs text-text-faint">
        <span className="min-w-0 truncate">{note}</span>
      </span>
    </TooltipHint>
  );
}

function FileRow({ entry, onOpen }: FileRowProps): ReactElement {
  const missing = entry.status === null;
  return (
    <button
      type="button"
      disabled={missing}
      onClick={onOpen}
      className={cn(
        "flex w-full items-center gap-2 rounded px-1.5 py-0.5 text-left",
        missing ? "cursor-default" : "hover:bg-border/50",
      )}
    >
      <span className="flex size-3 shrink-0 items-center justify-center">
        {entry.read && <ReadRing tally={READ_ONE} />}
      </span>
      <FileTypeIcon path={entry.path} className={cn("size-4", missing && "opacity-40")} />
      <TooltipHint content={entry.path} whenTruncated side="top" align="start">
        <span
          className={cn(
            "min-w-0 shrink truncate text-sm",
            missing ? "text-text-faint line-through" : "text-text-muted",
          )}
        >
          {entry.path}
        </span>
      </TooltipHint>
      <FileNote note={entry.note} />
      {missing ? (
        <span className="shrink-0 text-xs text-text-faint">not in this diff</span>
      ) : (
        <LineCounts additions={entry.additions} deletions={entry.deletions} />
      )}
    </button>
  );
}

function rankStyle(depth: number): { section: string; heading: string } {
  if (depth === 0) {
    return {
      section: "mt-7 border-t border-border pt-7",
      heading: "text-lg leading-7 font-medium",
    };
  }
  if (depth === 1) {
    return { section: "mt-6", heading: "text-base font-medium" };
  }
  return { section: "mt-5", heading: "text-base font-medium" };
}

type OverviewLayerSectionProps = {
  chapter: OverviewChapter;
  filePaths: string[];
  figures: FigureFiles;
  head: HeadSource | null;
  chapters: ChapterLinks;
  findings: FindingLinks;
  onOpen: () => void;
  onOpenFile: (path: string) => void;
  onSelectReference: ProseLinks["onSelect"];
  github: PullRequest | null;
  onOpenComments: (() => void) | null;
  onToggleRead: () => void;
};

export function OverviewLayerSection({
  chapter,
  filePaths,
  figures,
  head,
  chapters,
  findings,
  onOpen,
  onOpenFile,
  onSelectReference,
  github,
  onOpenComments,
  onToggleRead,
}: OverviewLayerSectionProps): ReactElement {
  const { layer, files, hasChildren } = chapter;
  const rank = rankStyle(chapter.depth);
  const Heading = headingTag(chapter.depth);
  const headingId = layerHeadingDomId(layer.id);

  return (
    <section
      id={layerSectionDomId(layer.id)}
      aria-labelledby={headingId}
      className={cn("scroll-mt-6", rank.section)}
    >
      <Heading
        id={headingId}
        className={cn("flex flex-wrap items-baseline gap-x-2 gap-y-1", rank.heading)}
      >
        <span className="shrink-0 tabular-nums text-foreground">
          {chapter.ordinal ?? (
            <AlertTriangle aria-hidden="true" className="size-3.5 text-text-muted" />
          )}
        </span>
        <TooltipHint content={layer.label} whenTruncated side="top" align="start">
          <button
            type="button"
            onClick={onOpen}
            className="max-w-full truncate text-left text-foreground hover:underline"
          >
            {layer.label}
          </button>
        </TooltipHint>
        {chapter.outdated && <ChapterChip>Outdated</ChapterChip>}
        {chapter.skim && (
          <TooltipHint
            content="Mechanical — the author marked this layer skim, and its files open folded in the diff"
            side="top"
            align="start"
          >
            <ChapterChip>Skim</ChapterChip>
          </TooltipHint>
        )}
      </Heading>

      {layer.summary !== undefined && (
        <p className="mt-1.5 text-sm text-text-muted">{layer.summary}</p>
      )}
      {layer.description !== undefined && (
        <Markdown
          text={layer.description}
          links={{ paths: filePaths, onSelect: onSelectReference }}
          tier="document"
          figures={figures}
          head={head}
          chapters={chapters}
          findings={findings}
          github={github}
          className="mt-3 space-y-3 text-base leading-relaxed text-foreground"
        />
      )}

      {files.length > 0 && !hasChildren && <ChapterFiles files={files} onOpenFile={onOpenFile} />}

      <ChapterFacts chapter={chapter} onOpenComments={onOpenComments} onToggleRead={onToggleRead} />
    </section>
  );
}

type ChapterFilesProps = {
  files: OverviewChapter["files"];
  onOpenFile: (path: string) => void;
};

function ChapterFiles({ files, onOpenFile }: ChapterFilesProps): ReactElement {
  const [expanded, setExpanded] = useState(false);
  const shown = expanded ? files : files.slice(0, FILES_SHOWN);
  const rest = files.length - shown.length;
  return (
    <div className="mt-4 flex flex-col gap-0.5">
      {shown.map((entry) => (
        <FileRow key={entry.path} entry={entry} onOpen={() => onOpenFile(entry.path)} />
      ))}
      {(rest > 0 || expanded) && (
        <Button
          variant="ghost"
          size="xs"
          className="self-start text-text-muted hover:bg-border/50 dark:hover:bg-border/50"
          onClick={() => setExpanded((value) => !value)}
        >
          {expanded ? "Show fewer files" : `Show ${countLabel(rest, "more file")}`}
        </Button>
      )}
    </div>
  );
}

type ChapterFactsProps = Pick<
  OverviewLayerSectionProps,
  "chapter" | "onOpenComments" | "onToggleRead"
>;

function ChapterFacts({ chapter, onOpenComments, onToggleRead }: ChapterFactsProps): ReactElement {
  const { files, hasChildren } = chapter;
  const allRead = chapter.read.read === chapter.read.total;
  return (
    <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-2 text-xs text-text-faint tabular-nums">
      {chapter.read.total > 0 && (
        <TooltipHint
          side="top"
          align="start"
          content={allRead ? "Mark this layer’s files unread" : "Mark this layer’s files read"}
        >
          <button
            type="button"
            aria-pressed={allRead}
            onClick={onToggleRead}
            className="-mx-1 flex items-center gap-1.5 rounded px-1 tabular-nums hover:bg-border/50 hover:text-foreground"
          >
            <ReadRing tally={chapter.read} />
            {allRead ? "Read" : `${chapter.read.read} of ${chapter.read.total} read`}
          </button>
        </TooltipHint>
      )}
      <span>
        {countLabel(files.length, "file")}
        {hasChildren && " across the sections below"}
      </span>
      {(chapter.additions > 0 || chapter.deletions > 0) && (
        <LineCounts additions={chapter.additions} deletions={chapter.deletions} />
      )}
      {onOpenComments !== null && (
        <TooltipHint content="Open the layer on the first of them" side="top" align="end">
          <button
            type="button"
            onClick={onOpenComments}
            className="ml-auto flex shrink-0 items-center gap-1 rounded px-1 text-xs text-text-muted tabular-nums hover:bg-border/50 hover:text-foreground"
          >
            <MessageSquare aria-hidden="true" className="size-3.5" />
            {chapterCommentLabel(chapter.comments, chapter.blocking)}
          </button>
        </TooltipHint>
      )}
    </div>
  );
}
