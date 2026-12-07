import { describe, expect, it } from "vitest";
import { resolveSettings } from "../../../shared/settings";
import { ghSettingChanged } from "./github-recheck";

// When a settings change is worth having main find `gh` again.

describe("ghSettingChanged", () => {
  const before = resolveSettings({}, { systemDark: false });

  it("is true when whether gh is used changed, either way", () => {
    const off = resolveSettings({ useGh: false }, { systemDark: false });
    expect(ghSettingChanged(before, off)).toBe(true);
    expect(ghSettingChanged(off, before)).toBe(true);
  });

  it("is false for a change to anything else, or no change", () => {
    expect(
      ghSettingChanged(before, resolveSettings({ diffFontSize: 15 }, { systemDark: false })),
    ).toBe(false);
    expect(ghSettingChanged(before, before)).toBe(false);
  });
});
