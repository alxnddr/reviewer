// oxlint-disable-next-line no-control-regex -- stripping control characters is the point
const UNSHOWABLE = /[\u0000-\u0009\u000B-\u001F\u007F-\u009F؜‎‏‪-‮⁦-⁩]/gu;

const LONE_SURROGATE = /[\uD800-\uDFFF]/gu;

export function withoutUnshowable(text: string): string {
  return text.replaceAll(UNSHOWABLE, "").replaceAll(LONE_SURROGATE, "\uFFFD");
}

export function withinOneLine(text: string): string {
  return withoutUnshowable(text).replaceAll("\n", " ");
}

export function asShowableBlock(text: string): string {
  return text
    .split("\t")
    .map((part) => withoutUnshowable(part))
    .join("\t");
}
