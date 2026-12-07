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
  it("asks each alias once, keeps failures, and leaves unanswered aliases out", async () => {
    const asked: (readonly string[])[] = [];
    const run: SshRun = (argv) => {
      asked.push(argv);
      return Promise.resolve(argv[2] === "github.com-work" ? CONFIG : null);
    };
    const resolve = createSshHostResolver(run);
    expect(await resolve(["GitHub.com-Work", "broken", "github.com-work"])).toEqual(
      new Map([["github.com-work", "github.com"]]),
    );
    expect(await resolve(["github.com-work", "broken", "-bad"])).toEqual(
      new Map([["github.com-work", "github.com"]]),
    );
    expect(asked).toEqual([
      ["-G", "--", "github.com-work"],
      ["-G", "--", "broken"],
    ]);
  });
});
