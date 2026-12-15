import type { AnchorSpan } from "../shared/review";
import type { MalformedForm } from "../shared/markdown";
import type { DocumentLinkKind } from "../shared/document";
import type { TagIssue, TagName } from "../shared/document-components";
import type { DiagramCheckers, DiagramFinding, DiagramLanguage } from "../shared/diagrams";
import type { HeadLookup } from "../shared/head-file";

export type ProseSite =
  | { at: "overview" }
  | { at: "layer"; layer: string }
  | { at: "comment"; anchor: AnchorSpan };

export type DocumentSite = Extract<ProseSite, { at: "overview" | "layer" }>;

export type PlaceableSpan = { startLine: number; endLine: number };

export type HeadMiss =
  | { why: "absent" }
  | { why: "binary" }
  | { why: "beyond"; lines: number }
  | { why: "tooLarge"; bytes: number; limit: number }
  | { why: "oldSide" }
  | { why: "noCheckout" };

export type WholeFileMiss = { why: "absent"; renamedTo: string | null } | { why: "noLines" };

type InField = { site: DocumentSite; line: number; column: number };

export type ValidationProblem =
  | { kind: "schema"; path: string; message: string }
  | { kind: "missingPatch" }
  | { kind: "commentAnchorOutdated"; anchor: AnchorSpan; nearestHunks: PlaceableSpan[] }
  | { kind: "commentFileAbsent"; anchor: AnchorSpan }
  | {
      kind: "layerRangeOutdated";
      layer: string;
      range: number;
      anchor: AnchorSpan;
      nearestHunks: PlaceableSpan[] | null;
    }
  | { kind: "wholeFileRange"; layer: string; range: number; file: string; miss: WholeFileMiss }
  | { kind: "nestingTooDeep"; layer: string; depth: number }
  | { kind: "layerWalksNothing"; layer: string }
  | { kind: "becauseWithoutVerdict" }
  | { kind: "unresolvedLink"; site: ProseSite; label: string; url: string; path: string }
  | {
      kind: "referenceOutdated";
      site: ProseSite;
      anchor: AnchorSpan;
      nearestHunks: PlaceableSpan[];
    }
  | {
      kind: "referenceNotAtHead";
      site: ProseSite;
      label: string;
      url: string;
      path: string;
      rev: string;
      miss: Exclude<HeadMiss, { why: "noCheckout" }>;
    }
  | { kind: "malformedReference"; site: ProseSite; label: string; url: string; why: MalformedForm }
  | (InField & { kind: "documentSyntax"; message: string })
  | (InField & { kind: "documentTag"; tag: string | null; issue: TagIssue })
  | (InField & {
      kind: "tagLocationOutdated";
      tag: TagName;
      attribute: string;
      anchor: AnchorSpan;
      nearestHunks: PlaceableSpan[] | null;
    })
  | (InField & {
      kind: "tagLocationNotAtHead";
      tag: TagName;
      attribute: string;
      anchor: AnchorSpan;
      rev: string | null;
      miss: HeadMiss;
    })
  | (InField & { kind: "diagramInvalid"; language: DiagramLanguage; message: string })
  | (InField & {
      kind: "chapterUnresolved";
      tag: TagName;
      attribute: string;
      label: string;
      layers: string[];
      nearest: string | null;
    })
  | (InField & {
      kind: "findingUnresolved";
      tag: TagName;
      attribute: string;
      anchor: AnchorSpan;
      matches: AnchorSpan[];
      overlapping: AnchorSpan[];
      onFile: AnchorSpan[];
    })
  | (InField & { kind: "linkInLink"; inner: DocumentLinkKind; outer: DocumentLinkKind });

export type ValidationDeps = { diagrams?: DiagramCheckers; head?: HeadLookup };

export type CodeFigureTag = "Diff" | "Code" | "Compare";

export type ValidationWarning =
  | { kind: "overviewLong"; words: number; budget: number }
  | (InField & { kind: "sliceLong"; tag: CodeFigureTag; lines: number; budget: number })
  | (InField & { kind: "diagramFinding"; language: DiagramLanguage; finding: DiagramFinding });

export type ValidationReport = { ok: true } | { ok: false; problems: ValidationProblem[] };
