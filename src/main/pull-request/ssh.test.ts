import { existsSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { SSH_BINARY } from "../../shared/node/ssh-host";
import { createSshRunner } from "./ssh";

// Main's `ssh -G`: what it answers, and that a run it stopped answers nothing. Runs the machine's
// own ssh, which only prints its configuration for the host; skipped where there is none.

vi.setConfig({ testTimeout: 30_000 });

describe.skipIf(!existsSync(SSH_BINARY))("createSshRunner", () => {
  it("answers ssh's configuration for a host", async () => {
    const ssh = createSshRunner(process.env);
    expect(await ssh.run("github.com")).toMatch(/^hostname /mu);
  });

  it("answers nothing for a host that would read as a flag, without running ssh", async () => {
    const ssh = createSshRunner({ PATH: "" });
    expect(await ssh.run("-oProxyCommand=touch")).toBeNull();
  });

  it("answers nothing for a run it timed out", async () => {
    const ssh = createSshRunner(process.env, { timeoutMs: 0, killGraceMs: 50 });
    expect(await ssh.run("github.com")).toBeNull();
  });

  it("answers nothing for a run stopped at quit", async () => {
    const ssh = createSshRunner(process.env);
    const answer = ssh.run("github.com");
    ssh.terminateAll();
    expect(await answer).toBeNull();
  });
});
