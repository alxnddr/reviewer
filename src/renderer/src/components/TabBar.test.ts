import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { shallow } from "zustand/shallow";
import { createSessionSlice, useReviewStore, type SessionSlice } from "@/stores/review";

const SOURCE = readFileSync(join(__dirname, "TabBar.tsx"), "utf8");

describe("TabBar's sessions subscription", () => {
  it("subscribes to the session id set via useShallow, not to the whole sessions record", () => {
    expect(SOURCE).toMatch(
      /useReviewStore\(useShallow\(\(state\) => Object\.keys\(state\.sessions\)\)\)/u,
    );
    expect(SOURCE).not.toMatch(/useReviewStore\(\(state\) => state\.sessions\)/u);
  });
});

const SESSION_ID = "11111111-1111-4111-8111-111111111111";
const SECOND_SESSION_ID = "22222222-2222-4222-8222-222222222222";

function seedSlice(id: string): SessionSlice {
  return createSessionSlice(
    { id, repo: { path: "/repo", name: "repo" } },
    { diff: { phase: "loading" }, needsDerive: false, requestTicket: 1 },
  );
}

describe("the shallow-equality outcome TabBar's subscription relies on", () => {
  beforeEach(() => {
    vi.stubGlobal("window", {});
    useReviewStore.setState({
      boot: "ready",
      sessions: { [SESSION_ID]: seedSlice(SESSION_ID) },
      activeSessionId: SESSION_ID,
      tabs: [{ kind: "session", id: SESSION_ID }],
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("stays shallow-equal to itself across a slice mutation that adds or removes no session", () => {
    const before = useReviewStore.getState().sessions;
    const keysBefore = Object.keys(before);
    useReviewStore.getState().setScrollTop(80);
    expect(useReviewStore.getState().sessions).not.toBe(before);
    expect(useReviewStore.getState().sessions[SESSION_ID]?.scrollTop).toBe(80);
    expect(shallow(keysBefore, Object.keys(useReviewStore.getState().sessions))).toBe(true);
  });

  it("goes shallow-unequal when a session opens", () => {
    const keysBefore = Object.keys(useReviewStore.getState().sessions);
    useReviewStore.setState({
      sessions: {
        ...useReviewStore.getState().sessions,
        [SECOND_SESSION_ID]: seedSlice(SECOND_SESSION_ID),
      },
      tabs: [...useReviewStore.getState().tabs, { kind: "session", id: SECOND_SESSION_ID }],
    });
    expect(shallow(keysBefore, Object.keys(useReviewStore.getState().sessions))).toBe(false);
  });

  it("goes shallow-unequal when a session closes", () => {
    useReviewStore.setState({
      sessions: {
        ...useReviewStore.getState().sessions,
        [SECOND_SESSION_ID]: seedSlice(SECOND_SESSION_ID),
      },
      tabs: [...useReviewStore.getState().tabs, { kind: "session", id: SECOND_SESSION_ID }],
    });
    const keysBefore = Object.keys(useReviewStore.getState().sessions);
    useReviewStore.getState().closeSession(SECOND_SESSION_ID);
    expect(shallow(keysBefore, Object.keys(useReviewStore.getState().sessions))).toBe(false);
  });
});
