import { describe, expect, it } from "vitest";
import { createSshHostResolver, hostnameIn, sshConfigArgv, type SshRun } from "./ssh-host";

// The pure half of asking ssh where an alias goes: which hosts it may be asked about, how its
// `-G` output is read, and that each alias is asked once. The live question against this
// machine's ssh is not in the suite — its answer is the reader's configuration, not the code's.

/** `ssh -G` output, cut down from a real answer: `hostname` appears once, lowercased by ssh. */
const CONFIG = ["user git", "hostname github.com", "port 22", "identityfile ~/.ssh/work", ""].join(
  "\n",
);

describe("sshConfigArgv", () => {
  it("asks about an alias as one argument after --", () => {
    expect(sshConfigArgv("github.com-work")).toEqual(["-G", "--", "github.com-work"]);
  });

  it("refuses a host ssh could read as an option or a pattern", () => {
    for (const host of ["-oProxyCommand=x", "", "a b", "*.example", "host;rm", ".dot", "a/b"]) {
      expect(sshConfigArgv(host), host).toBeNull();
    }
  });
});

describe("hostnameIn", () => {
  it("reads the last hostname line, lowercased", () => {
    expect(hostnameIn(CONFIG)).toBe("github.com");
    expect(hostnameIn("hostname first\nHostName GitHub.com\n")).toBe("github.com");
  });

  it("answers null when ssh printed no hostname", () => {
    expect(hostnameIn("user git\nport 22\n")).toBeNull();
    expect(hostnameIn("")).toBeNull();
  });
});

describe("createSshHostResolver", () => {
  it("asks each alias once, as written, keeps answers, and leaves unanswered aliases out", async () => {
    const asked: string[] = [];
    const run: SshRun = (host) => {
      asked.push(host);
      return Promise.resolve(host === "github.com-work" ? CONFIG : "user git\n");
    };
    const resolve = createSshHostResolver(run);
    expect(await resolve(["GitHub.com-Work", "nohost", "github.com-work"])).toEqual(
      new Map([["github.com-work", "github.com"]]),
    );
    expect(await resolve(["github.com-work", "nohost", "-bad"])).toEqual(
      new Map([["github.com-work", "github.com"]]),
    );
    // `GitHub.com-Work` is asked about as written, and ssh's case-sensitive `Host` match has no
    // block for it here; `github.com-work` is a different question.
    expect(asked).toEqual(["GitHub.com-Work", "nohost", "github.com-work"]);
  });

  it("asks again after a run that failed — a timeout is not an answer", async () => {
    let failing = true;
    const asked: string[] = [];
    const run: SshRun = (host) => {
      asked.push(host);
      return Promise.resolve(failing ? null : CONFIG);
    };
    const resolve = createSshHostResolver(run);
    expect(await resolve(["github.com-work"])).toEqual(new Map());
    failing = false;
    expect(await resolve(["github.com-work"])).toEqual(
      new Map([["github.com-work", "github.com"]]),
    );
    expect(await resolve(["github.com-work"])).toEqual(
      new Map([["github.com-work", "github.com"]]),
    );
    expect(asked).toEqual(["github.com-work", "github.com-work"]);
  });
});
