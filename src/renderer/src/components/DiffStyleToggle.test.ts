import { describe, expect, it } from "vitest";
import type { SessionId } from "../../../shared/session";
import { selectDiffPresence, type DiffPresenceView } from "@/components/DiffStyleToggle";
import { createSessionSlice, type SessionSlice } from "@/stores/review";
import { MULTI_STATUS_PATCH } from "../../../shared/diff/fixtures";
import { parsePatch } from "../../../shared/diff/patch";

const SESSION_ID = "11111111-1111-4111-8111-111111111111" as SessionId;

function view(session: SessionSlice | null, activeStartTabId: string | null): DiffPresenceView {
  return {
    sessions: session === null ? {} : { [SESSION_ID]: session },
    activeSessionId: session === null ? null : SESSION_ID,
    activeStartTabId,
  };
}

function slice(diff: SessionSlice["diff"]): SessionSlice {
  return createSessionSlice(
    { id: SESSION_ID, repo: { path: "/tmp/fixture", name: "fixture" } },
    { diff },
  );
}

const LOADED: SessionSlice["diff"] = {
  phase: "loaded",
  loadId: 1,
  files: parsePatch(MULTI_STATUS_PATCH, "DiffStyleToggle.test"),
};

describe("selectDiffPresence", () => {
  it("is absent on a first-run window, which has no tab at all", () => {
    expect(selectDiffPresence(view(null, null))).toBe("absent");
  });

  it("is absent on a start tab, even with a loaded diff in the session behind it", () => {
    expect(selectDiffPresence(view(slice(LOADED), "start-1"))).toBe("absent");
  });

  it("is present on a session tab with a loaded diff", () => {
    expect(selectDiffPresence(view(slice(LOADED), null))).toBe("present");
  });

  it("is loading on a session tab whose diff is still on its way", () => {
    expect(selectDiffPresence(view(slice({ phase: "loading" }), null))).toBe("loading");
  });

  it("is absent on a session tab that has not asked for a diff yet", () => {
    expect(selectDiffPresence(view(slice({ phase: "idle" }), null))).toBe("absent");
  });
});
