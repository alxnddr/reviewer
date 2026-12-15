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

  const openLayer = (layerId: string): void => setActiveLayer(layerId);

  const island = (resumeLayerId !== null || firstLayerId !== null) && (
    <div className="pointer-events-none absolute inset-x-0 bottom-0 z-20 flex justify-center pb-6">
      <div data-glass className="pointer-events-auto flex items-center rounded-full p-1">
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

      {model.chapters.length > 0 && (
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

      {loaded && model.read.total > 0 && model.read.read === model.read.total && (
        <p className="mt-8 flex items-center gap-1.5 text-sm text-text-muted">
          <ReadRing tally={model.read} />
          {`Every file in this review is read — all ${model.read.total} of them.`}
        </p>
      )}
    </DocPageFrame>
  );
}
