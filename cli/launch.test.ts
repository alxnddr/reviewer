import { describe, expect, it } from "vitest";
import { APP_BUNDLE_ID, launchReviewer, openArgsFor } from "./launch";

// The launch decision is pure (platform → argument vector) and is proven here without an
// installed app and without spawning: the argv that reaches the app, and the refusal on a
// platform Reviewer does not ship for, are the whole contract `rvw open` rests on. The
// effectful spawn arm (a real `/usr/bin/open`) is intentionally not driven from a test — its
// outcome depends on whether Reviewer is installed on the running machine, which is not a
// property of this code. That the spawn names `/usr/bin/open` absolutely, so a PATH shim cannot
// intercept the open, is held on the spawn itself by `no-github-credentials.test.ts`, whose
// allowlist has `/usr/bin/open` and not `open`.

describe("openArgsFor", () => {
  it("hands macOS the absolute path on the app's argv, addressed by bundle id", () => {
    // `-b <id>` finds the app wherever installed; `--args <abs path>` lands on the app's
    // process.argv, where `reviewOpenFromArgv` reads it — the argv path, not a document-type
    // open, so no Info.plist association is required. `-n` makes running and cold one path.
    expect(openArgsFor("darwin", "/abs/change.reviewer.zip")).toEqual([
      "-n",
      "-b",
      APP_BUNDLE_ID,
      "--args",
      "/abs/change.reviewer.zip",
    ]);
  });

  it("carries a local checkout as one `--repo=` token after the artifact", () => {
    // One token, never a `--repo <path>` pair: the app's command line is Chromium's to reorder,
    // and a pair only means something while its halves stay adjacent.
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
    // The message must point the user at the app's own open affordances, since there is no
    // installed Reviewer for `rvw` to drive on this platform.
    expect(result.message).toContain("File → Open");
    expect(result.message).toContain("/abs/x.reviewer.zip");
  });
});
