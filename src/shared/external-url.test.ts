import { describe, expect, it } from "vitest";
import { isAllowedExternalUrl } from "./external-url";

describe("isAllowedExternalUrl", () => {
  it.each(["https://example.com/", "https://github.com/acme/widget/pull/482"])(
    "allows %s",
    (url) => {
      expect(isAllowedExternalUrl(url)).toBe(true);
    },
  );

  it.each([
    "http://example.com",
    "mailto:someone@example.com",
    "file:///etc/passwd",
    "javascript:alert(1)",
    "//example.com/protocol-relative",
    "not a url",
    "",
  ])("rejects %s", (url) => {
    expect(isAllowedExternalUrl(url)).toBe(false);
  });
});
