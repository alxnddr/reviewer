import type { DiffLineAnnotation } from "@pierre/diffs";
import type { AnchorSpan } from "../review";
import type { MovedBlock } from "./moved";

export type MovedSlot = {
  kind: "moved";
  end: "from" | "to";
  other: AnchorSpan;
  lines: number;
};

export function movedAnnotationsByFile(
  blocks: readonly MovedBlock[],
  drawn: ReadonlySet<string>,
): Map<string, DiffLineAnnotation<MovedSlot>[]> {
  const byFile = new Map<string, DiffLineAnnotation<MovedSlot>[]>();
  const push = (span: AnchorSpan, slot: MovedSlot): void => {
    const annotation: DiffLineAnnotation<MovedSlot> = {
      side: span.side,
      lineNumber: span.startLine,
      metadata: slot,
    };
    const list = byFile.get(span.file);
    if (list === undefined) {
      byFile.set(span.file, [annotation]);
    } else {
      list.push(annotation);
    }
  };
  for (const block of blocks) {
    if (!drawn.has(block.from.file) || !drawn.has(block.to.file)) {
      continue;
    }
    push(block.to, { kind: "moved", end: "to", other: block.from, lines: block.lines });
    push(block.from, { kind: "moved", end: "from", other: block.to, lines: block.lines });
  }
  return byFile;
}

export function movedSlotKey(annotation: DiffLineAnnotation<MovedSlot>): string {
  const slot = annotation.metadata;
  const { file, side, startLine, endLine } = slot.other;
  return `m|${annotation.side}|${annotation.lineNumber}|${slot.end}|${file}|${side}|${startLine}-${endLine}|${slot.lines}`;
}
