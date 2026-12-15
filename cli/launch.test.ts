import { describe, expect, it } from "vitest";
import { APP_BUNDLE_ID, launchReviewer, openArgsFor } from "./launch";

describe("openArgsFor", () => {
  it("hands macOS the absolute path on the app's argv, addressed by bundle id", () => {
    expect(openArgsFor("darwin", "/abs/change.reviewer.zip")).toEqual([
      "-n",
      "-b",
      APP_BUNDLE_ID,
      "--args",
      "/abs/change.reviewer.zip",
    ]);
  });

  it("carries a local checkout as one `--repo=` token after the artifact", () => {
    expect(openArgsFor("darwin", "/abs/x.reviewer.zip", "/src/app")).toEqual([
      "-n",
      "-b",
      APP_BUNDLE_ID,
      "--args",
      "/abs/x.reviewer.zip",
      "--repo=/src/app",
    ]);
  });

  it("has no app to launch on a platform Reviewer does not ship for", () => {
    expect(openArgsFor("darwin", "/abs/x.reviewer", null, true)).toEqual([
      "-g",
      "-n",
      "-b",
      APP_BUNDLE_ID,
      "--args",
      "/abs/x.reviewer",
      "--behind",
    ]);
    expect(openArgsFor("linux", "/abs/x.reviewer.zip")).toBeNull();
    expect(openArgsFor("win32", "/abs/x.reviewer.zip")).toBeNull();
  });
});

describe("launchReviewer", () => {
  it("refuses an unsupported platform with a message that names the manual open, never spawning", () => {
    const result = launchReviewer("linux", "/abs/x.reviewer.zip");
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected a refusal");
    expect(result.message).toContain("File → Open");
    expect(result.message).toContain("/abs/x.reviewer.zip");
  });
});
