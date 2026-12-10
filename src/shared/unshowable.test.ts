import { describe, expect, it } from "vitest";
import { withoutUnshowable } from "./unshowable";

// The one rule for showing someone else's text: what is stripped, what is kept, and a lone
// surrogate made U+FFFD, as node itself writes one into an argument, a variable or a UTF-8 file.

describe("withoutUnshowable", () => {
  it("strips control characters but the line feed, and the bidi overrides", () => {
    expect(withoutUnshowable("a\u0007b\tc\nd\u001B[31me‮f\u009Bg")).toBe("abc\nd[31mefg");
  });

  it("makes a lone surrogate U+FFFD and keeps a whole pair", () => {
    expect(withoutUnshowable("a\uD800b\uDC00c😀")).toBe("a�b�c😀");
  });
});
