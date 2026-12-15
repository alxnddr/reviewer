import { createContext } from "react";
import type { FigureFiles } from "@/lib/document-figures";
import type { HeadSource } from "@/lib/head-files";
import type { ProseLinks } from "@/components/Markdown";
import type { ChapterLinks } from "@/lib/chapter-link";
import type { FindingLinks } from "@/lib/finding-link";

export type DocumentFigures = {
  files: FigureFiles;
  diffPaths: ReadonlySet<string> | null;
  head: HeadSource | null;
  links: ProseLinks | undefined;
  chapters: ChapterLinks | undefined;
  findings: FindingLinks | undefined;
};

export const DocumentFiguresContext = createContext<DocumentFigures>({
  files: { phase: "unavailable" },
  diffPaths: null,
  head: null,
  links: undefined,
  chapters: undefined,
  findings: undefined,
});

export const InLink = createContext(false);
