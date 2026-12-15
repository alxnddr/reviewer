type LineRange = { readonly startLine: number; readonly endLine: number };

type FileLines = LineRange & { readonly file: string };

export function lineSpan(span: LineRange): string {
  return span.startLine === span.endLine
    ? `${span.startLine}`
    : `${span.startLine}-${span.endLine}`;
}

export function commentLocation(place: FileLines): string {
  return `${place.file}:${lineSpan(place)}`;
}
