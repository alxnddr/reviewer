import * as z from "zod";
import { ReviewComment, ReviewLayerInput, ReviewOverview } from "../review";

export const OverviewKeys = z.object({
  title: ReviewOverview.shape.title,
  verdict: ReviewOverview.shape.verdict,
  because: ReviewOverview.shape.because,
  about: ReviewOverview.shape.about,
});
export const LayerKeys = z.object({
  label: ReviewLayerInput.shape.label,
  summary: ReviewLayerInput.shape.summary,
  skim: z.literal("true").optional(),
  ranges: z.unknown().optional(),
});
export const FindingKeys = z.object({
  at: z.string(),
  severity: ReviewComment.shape.severity,
  tag: ReviewComment.shape.tag,
});
