// Text from outside the app, made safe to show as text: the characters that are not text are
// taken out. One rule, shared by every place that shows someone else's words — a remote's error
// line in a dialog (`main/git/ops.ts`'s `remoteFailureDetail`), and the third-party text in a pull
// request's history file (`pull-request-history.ts`) — so the two cannot disagree about what is
// stripped. Node-free: the history is composed in shared.

/** What is stripped: C0 and C1 control characters except the line feed (a terminal escape must
 * not reach a reader as text), and the bidirectional overrides and isolates, which can make a
 * line read as something other than what it says. A tab is a control character too, and goes. */
// oxlint-disable-next-line no-control-regex -- stripping control characters is the point
const UNSHOWABLE = /[\u0000-\u0009\u000B-\u001F\u007F-\u009F؜‎‏‪-‮⁦-⁩]/gu;

/** Half of a surrogate pair with no other half: no character at all. With the `u` flag a whole
 * pair is one code point outside this range, so only a lone half matches. */
const LONE_SURROGATE = /[\uD800-\uDFFF]/gu;

/** `text` with every unshowable character removed, and each lone surrogate made U+FFFD. The
 * second is what node writes for one anyway, in an argument, a variable or a UTF-8 file
 * (measured), so doing it here first is what lets a surface that draws the text (the command's
 * preview) show what a program will be handed, rather than a glyph the encoder later replaces. A
 * function rather than the pattern itself, because a `g` pattern carries `lastIndex` between calls
 * and a caller's `test` would trip on it. */
export function withoutUnshowable(text: string): string {
  return text.replaceAll(UNSHOWABLE, "").replaceAll(LONE_SURROGATE, "\uFFFD");
}
