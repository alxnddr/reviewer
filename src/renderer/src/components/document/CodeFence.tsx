import { useMemo, type ReactElement } from "react";
import { File, type FileProps } from "@pierre/diffs/react";
import type { FileContents, SupportedLanguages } from "@pierre/diffs";
import { useSurfaceAppearance } from "@/lib/diff/use-diff-options";
import {
  FIGURE_PADDING_PX,
  fenceCacheKey,
  fenceContents,
  fenceRows,
  reservedHeight,
} from "@/lib/document-figures";

type CodeFenceProps = { language: SupportedLanguages; text: string };

export function CodeFence({ language, text }: CodeFenceProps): ReactElement {
  const appearance = useSurfaceAppearance();
  const contents = fenceContents(text);
  const file = useMemo(
    (): FileContents => ({
      name: "fence",
      contents,
      lang: language,
      cacheKey: fenceCacheKey(language, contents),
    }),
    [contents, language],
  );
  const options = useMemo(
    (): NonNullable<FileProps<undefined>["options"]> => ({
      themeType: appearance.themeType,
      theme: appearance.theme,
      overflow: appearance.overflow,
      unsafeCSS: appearance.unsafeCSS,
      disableFileHeader: true,
      disableLineNumbers: true,
    }),
    [appearance],
  );
  return (
    <div
      className="overflow-hidden rounded-md border border-border bg-diff-surface"
      style={{
        minHeight: reservedHeight(fenceRows(text), appearance.lineHeight, FIGURE_PADDING_PX),
      }}
    >
      <File file={file} options={options} />
    </div>
  );
}
