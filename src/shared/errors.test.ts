import { describe, expect, it } from "vitest";
import { errnoCode, errorMessage } from "./errors";

function fsError(code: string): Error {
  return Object.assign(new Error(`ENOENT: no such file or directory`), { code });
}

describe("errorMessage", () => {
  it("takes an Error's message and stringifies anything else", () => {
    expect(errorMessage(new Error("boom"))).toBe("boom");
    expect(errorMessage("boom")).toBe("boom");
    expect(errorMessage({ boom: true })).toBe("[object Object]");
    expect(errorMessage(undefined)).toBe("undefined");
  });
});

describe("errnoCode", () => {
  it("reads the errno off a node rejection", () => {
    expect(errnoCode(fsError("ENOENT"))).toBe("ENOENT");
    expect(errnoCode(fsError("EISDIR"))).toBe("EISDIR");
  });

  it("answers undefined for anything that is not an Error carrying a string code", () => {
    expect(errnoCode(new Error("plain"))).toBeUndefined();
    expect(errnoCode("ENOENT")).toBeUndefined();
    expect(errnoCode({ code: "ENOENT" })).toBeUndefined();
    expect(errnoCode(null)).toBeUndefined();
    expect(errnoCode(Object.assign(new Error("odd"), { code: 2 }))).toBeUndefined();
  });
});
