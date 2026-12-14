import { afterEach, describe, expect, it, vi } from "vitest";
import type { CliInstallResult, CliStatus } from "../../../shared/cli";
import { stubBridge } from "./__fixtures__/bridge";
import { cliNoticeShowing, useCliStore } from "./cli";

const MISSING: CliStatus = {
  supported: true,
  installed: false,
  path: "/usr/local/bin/rvw",
  shadowedBy: null,
};
const PRESENT: CliStatus = { ...MISSING, installed: true };

const INITIAL = useCliStore.getState();

afterEach(() => {
  vi.unstubAllGlobals();
  useCliStore.setState(INITIAL, true);
});

describe("the launcher's state", () => {
  it("takes the launcher's state from the install rather than assuming it worked", async () => {
    stubBridge({
      installCli: vi
        .fn()
        .mockResolvedValue({ status: MISSING, problem: "writeFailed" } satisfies CliInstallResult),
    });

    await useCliStore.getState().installCli();

    expect(useCliStore.getState().cli).toEqual(MISSING);
    expect(useCliStore.getState().problem).toBe("writeFailed");
    expect(useCliStore.getState().installing).toBe(false);
  });

  it("drops a stale complaint once the launcher turns up from somewhere else", async () => {
    stubBridge({ getCliStatus: vi.fn().mockResolvedValue(PRESENT) });
    useCliStore.setState({ cli: MISSING, problem: "writeFailed" });

    await useCliStore.getState().refreshCli();

    expect(useCliStore.getState().cli).toEqual(PRESENT);
    expect(useCliStore.getState().problem).toBeNull();
  });
});

describe("cliNoticeShowing", () => {
  it("is up while nothing is installed or another launcher answers first, and down otherwise", () => {
    expect(cliNoticeShowing({ cli: MISSING })).toBe(true);
    expect(cliNoticeShowing({ cli: { ...PRESENT, shadowedBy: "~/.local/bin/rvw" } })).toBe(true);
    expect(cliNoticeShowing({ cli: PRESENT })).toBe(false);
    expect(cliNoticeShowing({ cli: null })).toBe(false);
    expect(cliNoticeShowing({ cli: { ...MISSING, supported: false } })).toBe(false);
  });
});
