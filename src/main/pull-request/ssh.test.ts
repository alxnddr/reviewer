import { existsSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { SSH_BINARY } from "../../shared/node/ssh-host";
import { createSshRunner } from "./ssh";

vi.setConfig({ testTimeout: 30_000 });

const SSH_EXITS_WITHIN_MS = 1_000;

function holdEventLoopWhileSshExits(): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, SSH_EXITS_WITHIN_MS);
}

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
    const answer = ssh.run("github.com");
    holdEventLoopWhileSshExits();
    expect(await answer).toBeNull();
  });

  it("answers nothing for a run stopped at quit", async () => {
    const ssh = createSshRunner(process.env);
    const answer = ssh.run("github.com");
    ssh.terminateAll();
    expect(await answer).toBeNull();
  });

  it("answers nothing for a run stopped at quit after ssh had already exited", async () => {
    const ssh = createSshRunner(process.env);
    const answer = ssh.run("github.com");
    holdEventLoopWhileSshExits();
    ssh.terminateAll();
    expect(await answer).toBeNull();
  });
});
