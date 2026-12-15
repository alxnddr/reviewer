import type { PatchFile } from "../../../shared/diff/patch";
import { postableReferencesFor, type PostableOptions } from "../../../shared/postable-comment";
import { reviewedFilesFor } from "@/lib/github-links";
import { headShaOf } from "@/lib/session-projection";
import { selectActiveSlice, useReviewStore } from "@/stores/review";
import { useSettingsStore } from "@/stores/settings";

type PostableNow = {
  options: PostableOptions;
  reviewedFiles: readonly PatchFile[] | null;
};

export function postableNow(): PostableNow {
  const slice = selectActiveSlice(useReviewStore.getState());
  const origin = slice?.reviewOrigin ?? null;
  const reviewedHead = origin?.reviewedHead ?? null;
  const reviewedFiles =
    slice === null
      ? null
      : reviewedFilesFor({
          reviewDiff: slice.reviewDiff,
          reviewSubrange: slice.reviewSubrange,
          reviewedHead,
          currentHead: headShaOf(slice.log),
          files: slice.diff.phase === "loaded" ? slice.diff.files : null,
        });
  return {
    options: {
      includeEvidence: useSettingsStore.getState().resolved.postableIncludesEvidence,
      references: postableReferencesFor(origin?.pr ?? null, reviewedHead, reviewedFiles),
    },
    reviewedFiles,
  };
}
