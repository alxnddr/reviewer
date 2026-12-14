import type { ReactElement } from "react";
import { ArrowRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { GLASS_PRIMARY } from "@/components/Glass";
import { ReadRing } from "@/components/ReadRing";
import { OverviewLayerSection } from "@/components/OverviewLayerSection";
import { Markdown } from "@/components/Markdown";
import { ChangeStats, DriftLine } from "@/components/ChangeFacts";
import { DocPageFrame, useDocumentProse } from "@/components/DocPage";
import { cn } from "@/lib/utils";
import { useReviewStore } from "@/stores/review";

// The Guide: the one place the whole review can be *read* rather than clicked through, one move
// from the Summary the review opens on (`O` there, `⇧O` here). The author's prose opens it, then
// every layer follows as a section of the same document — its heading, its own long-form
// description in full, and the files it covers. A reader who never leaves this page still gets
// the argument of the change end to end; the doors are there for when they want the code (the
// heading and the files open that layer in the diff, the comment count lands on its first
// finding).
//
// It was the page a review opened on, as the overview, and carried the pull request's block and
// the author's verdict on its title. Both moved to the Summary when that page took the first
// screen, because they answer the question it answers — which pull request, and can it land —
// and a page that says them twice is two places for them to go stale. Everything else stayed.
//
// Every number on it is measured here, against the layers and the loaded diff — the
// artifact's prose is never asked to state a count it would then have to keep in sync.

export function GuideScreen(): ReactElement | null {
  const {
    overview,
    layers,
    files,
    overviewModel: model,
    filePaths,
    figures,
    head,
    chapters,
    findings,
    pr,
    drift,
    setActiveLayer,
    focusReference,
  } = useDocumentProse();
  const setLayerRead = useReviewStore((state) => state.setLayerRead);
  const openLayerFile = useReviewStore((state) => state.openLayerFile);
  const openLayerComment = useReviewStore((state) => state.openLayerComment);

  if (overview === null) {
    return null;
  }
  const loaded = files !== null;
  const firstLayerId = layers[0]?.id ?? null;
  const resumeLayerId = model.resumeLayerId;

  // A layer is opened by soloing it. The file and comment doors solo it *and* point the diff
  // at the exact place the reader clicked, and each is one store action rather than two calls
  // from here: two calls would be two steps in history, and Back from the file would stop on a
  // chapter top the reader never stood on (`openLayerFile`).
  const openLayer = (layerId: string): void => setActiveLayer(layerId);

  // The island. Pinned to the pane, outside the scroll box, so the two ways on are one
  // click away from anywhere in the document rather than one click away from its end.
  //
  // It floats rather than docking as a bar for the same reason it is glass: a solid
  // footer strip would draw a permanent horizontal line under the reading column and
  // cut the page short, which is exactly the shape the header bar above had and exactly
  // why it went. A pill hovering clear of both edges reads as something laid over the
  // page, which is what it is.
  //
  // The outer row is `pointer-events-none` so only the pill itself takes the pointer —
  // the strip beside it stays the document's, and text under it is still selectable.
  //
  // Drawn only while it holds a way on. A review with no layers has none, and the pill
  // drawn around nothing was a bare glass circle at the foot of the page.
  const island = (resumeLayerId !== null || firstLayerId !== null) && (
    <div className="pointer-events-none absolute inset-x-0 bottom-0 z-20 flex justify-center pb-6">
      <div data-glass className="pointer-events-auto flex items-center rounded-full p-1">
        {/* One action. "Browse all files" left when the rail grew a permanent "View all"
          in its Layers header — same call, same destination, on screen the whole time
          and next to the rows it is about. Two doors to one room, and this was the one
          that had to be carried.

          Nothing here is filled either. The app's one saturated accent, parked over a
          reading column for as long as the reader is on the page, is a blue lozenge in
          the corner of their eye on every line — and the eye keeps going back to it. The
          glass already says "this is a control, above the page"; the label only has to
          be legible, so the weight comes from ink at 500 and hover is a wash faint
          enough to read as glass catching light. */}
        {resumeLayerId === null ? (
          firstLayerId !== null && (
            <Button
              variant="ghost"
              className={cn("rounded-full", GLASS_PRIMARY)}
              onClick={() => setActiveLayer(firstLayerId)}
            >
              Open the first layer
              <ArrowRight aria-hidden="true" data-icon="inline-end" />
            </Button>
          )
        ) : (
          <Button
            variant="ghost"
            className={cn("rounded-full", GLASS_PRIMARY)}
            onClick={() => setActiveLayer(resumeLayerId)}
          >
            {model.read.read === 0 ? "Start reviewing" : "Continue reviewing"}
            <ArrowRight aria-hidden="true" data-icon="inline-end" />
          </Button>
        )}
      </div>
    </div>
  );

  return (
    <DocPageFrame page="guide" overlay={island}>
      <h1 className="text-lg leading-7 font-medium text-foreground">{overview.title}</h1>
      {loaded && <ChangeStats className="mt-2" counts={model} />}
      {drift !== null && <DriftLine drift={drift} />}

      {/* The body's diagrams may use the pane's width, not the column's: a wide one is
              unreadable squeezed to the prose measure. Only here — a layer section's
              description sits inside a section's own furniture and keeps to its column. */}
      <div data-diagram-room className="mt-5">
        <Markdown
          text={overview.body}
          links={{ paths: filePaths, onSelect: focusReference }}
          tier="document"
          figures={figures}
          head={head}
          chapters={chapters}
          findings={findings}
          github={pr}
          className="space-y-3 text-base leading-relaxed text-foreground"
        />
      </div>

      {/* No chapter index here. One stood between the prose and the sections — a line
              per chapter with its summary, read ring, file count and line counts — and the
              reader, using it on a sixteen-chapter review, called it useless: the rail's
              Layers list names the same chapters in the same order on the same screen, and
              every other fact on a row is said again by the section a scroll below. It cost
              most of a first screen at ten chapters to say nothing new. With the sidebar
              hidden the page has no chapter list at all, and that is accepted: the sections
              are the list, and ⌘B brings the rail back. Do not re-add it without a new
              reason. */}

      {/* The layers, in authored order, as the rest of the document — no section
              heading over them: they *are* the document past the opening prose, and each
              one's own heading already names it. A rollup is followed by the sections it
              stands for, each saying which rollup it belongs to, so the reading order is
              the one the rail steps rather than a tree the reader has to reassemble. */}
      {model.chapters.length > 0 && (
        // No spacing of its own: each section owns the gap above it (and a top-level
        // one splits that gap either side of its rule), so the first section's margin
        // is the space under the prose.
        <div>
          {model.chapters.map((chapter) => (
            <OverviewLayerSection
              key={chapter.layer.id}
              chapter={chapter}
              filePaths={filePaths}
              figures={figures}
              head={head}
              chapters={chapters}
              findings={findings}
              onOpen={() => openLayer(chapter.layer.id)}
              onOpenFile={(path) => openLayerFile(chapter.layer.id, path)}
              onSelectReference={focusReference}
              github={pr}
              onToggleRead={() =>
                setLayerRead(chapter.layer.id, chapter.read.read < chapter.read.total)
              }
              onOpenComments={
                chapter.firstCommentId === null
                  ? null
                  : () => {
                      if (chapter.firstCommentId !== null) {
                        openLayerComment(chapter.layer.id, chapter.firstCommentId);
                      }
                    }
              }
            />
          ))}
        </div>
      )}

      {/* Nothing but the ending. The two ways *on* moved to the island below, which is
              on screen the whole time — reaching them here meant scrolling past the entire
              review first, which is backwards for the control a reader wants at the moment
              they decide to stop reading the summary and go.

              "Mark all unread" went too, and not for room: the rail's tree already ends in a
              Reset that clears the same files by the same call, and it is on screen from the
              first render rather than at the bottom of a long page. Two buttons, one job, one
              of them permanently visible — the page's copy was the one adding nothing. */}
      {/* The end of the walkthrough, stated once, where the reader lands when they come
              back to the hub after the last chapter. */}
      {loaded && model.read.total > 0 && model.read.read === model.read.total && (
        <p className="mt-8 flex items-center gap-1.5 text-sm text-text-muted">
          <ReadRing tally={model.read} />
          {`Every file in this review is read — all ${model.read.total} of them.`}
        </p>
      )}
    </DocPageFrame>
  );
}
