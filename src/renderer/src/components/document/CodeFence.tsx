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

// A fenced block in the document tier that names a language the app can highlight, drawn by
// `@pierre/diffs`' `File` in the diff pane's worker pool and appearance — so a ```` ```ts ````
// fence in the overview is coloured by the grammar and the theme the same TypeScript is coloured
// by in the diff, not by a second highlighter with its own idea of either.
//
// Only the document tier draws one (`Markdown`'s `tier`): a comment's fence stays the plain
// block it always was, because a comment is plain CommonMark by rule (`shared/markdown.ts`).
// A fence whose language is unknown, or that names none, stays plain here too
// (`fenceLanguage`), and so does a mermaid fence, which is a diagram before it is code.
//
// No line numbers and no header: a fence is the author's excerpt, not a file at a place, so
// numbering it 1…n would claim a location it does not have (a `<Diff>` is the figure that does).
// The height is reserved from the line count, for the reason every figure's is
// (`lib/document-figures.ts`).

type CodeFenceProps = { language: SupportedLanguages; text: string };

export function CodeFence({ language, text }: CodeFenceProps): ReactElement {
  const appearance = useSurfaceAppearance();
  const contents = fenceContents(text);
  const file = useMemo(
    (): FileContents => ({
      // A name the library needs and nobody reads: the header is off and the language is
      // given, so nothing is inferred from it.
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
