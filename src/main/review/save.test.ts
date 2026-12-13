import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ReviewArtifact } from "../../shared/review";
import type { ReviewExportRequest, ReviewSaveRequest } from "../../shared/review-ipc";
import { loadReview } from "../../shared/node/review-store/read";

// The write is the real boundary here: only the native sheet is mocked (it cannot
// open under vitest), and every assertion is against actual disk state — a file
// that must not appear on cancel, real bytes on save, a mapped failure when the
// write cannot land. BrowserWindow resolves to no focused window so the handler
// takes the ownerless dialog path.
vi.mock("electron", () => ({
  BrowserWindow: { getFocusedWindow: (): null => null },
  dialog: { showSaveDialog: vi.fn() },
}));

const { dialog } = await import("electron");
const { saveReviewZip, saveReviewMarkdown } = await import("./save");
const showSaveDialog = vi.mocked(dialog.showSaveDialog);

let tempDirs: string[] = [];

function makeDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "reviewer-save-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs) {
    rmSync(dir, { recursive: true, force: true });
  }
  tempDirs = [];
  showSaveDialog.mockReset();
});

beforeEach(() => {
  showSaveDialog.mockReset();
});

const ARTIFACT = ReviewArtifact.parse({
  repo: "/repos/app",
  base: "main",
  head: "a".repeat(40),
  comments: [{ file: "src/a.ts", side: "additions", startLine: 1, endLine: 1, body: "hi" }],
  layers: [],
});

function exportRequest(artifact: ReviewArtifact = ARTIFACT): ReviewExportRequest {
  return { artifact, defaultName: "app-review.reviewer.zip" };
}

function request(content: string): ReviewSaveRequest {
  return { content, defaultName: "app-review.md" };
}

describe("saveReviewZip", () => {
  it("writes nothing when the save sheet is canceled", async () => {
    // A viable target path rides the canceled result: the handler must still not
    // write to it, so the assertion is against real disk, not just the envelope.
    const target = join(makeDir(), "app-review.reviewer.zip");
    showSaveDialog.mockResolvedValue({ canceled: true, filePath: target });

    const response = await saveReviewZip(exportRequest());

    expect(response).toEqual({ ok: true, value: { kind: "canceled" } });
    expect(showSaveDialog).toHaveBeenCalledTimes(1);
    expect(existsSync(target)).toBe(false);
  });

  it("treats an empty chosen path as a cancel and writes nothing", async () => {
    showSaveDialog.mockResolvedValue({ canceled: false, filePath: "" });

    const response = await saveReviewZip(exportRequest());

    expect(response).toEqual({ ok: true, value: { kind: "canceled" } });
  });

  it("writes a sealed .reviewer.zip the app's own reader opens as the same review", async () => {
    const target = join(makeDir(), "app-review.reviewer.zip");
    showSaveDialog.mockResolvedValue({ canceled: false, filePath: target });

    const response = await saveReviewZip(exportRequest());

    expect(response).toEqual({ ok: true, value: { kind: "saved", path: target } });
    const loaded = await loadReview(target, "tolerant");
    expect(loaded).toMatchObject({ ok: true, kind: "zip", digest: "matches", artifact: ARTIFACT });
  });

  it("replaces a zip the sheet confirmed replacing", async () => {
    const target = join(makeDir(), "app-review.reviewer.zip");
    writeFileSync(target, "an older export");
    showSaveDialog.mockResolvedValue({ canceled: false, filePath: target });

    const response = await saveReviewZip(exportRequest());

    expect(response).toEqual({ ok: true, value: { kind: "saved", path: target } });
    expect((await loadReview(target, "tolerant")).ok).toBe(true);
  });

  it("names a bare .zip as a review zip, which is the only zip the app opens", async () => {
    const dir = makeDir();
    showSaveDialog.mockResolvedValue({ canceled: false, filePath: join(dir, "mine.zip") });

    const response = await saveReviewZip(exportRequest());

    expect(response).toEqual({
      ok: true,
      value: { kind: "saved", path: join(dir, "mine.reviewer.zip") },
    });
    expect(existsSync(join(dir, "mine.zip"))).toBe(false);
  });

  it("refuses a review a folder cannot hold, with its place, before asking where to put it", async () => {
    const withCarriageReturn = {
      ...ARTIFACT,
      comments: [{ ...ARTIFACT.comments[0], body: "line one\r\nline two" }],
    };

    const response = await saveReviewZip(exportRequest(ReviewArtifact.parse(withCarriageReturn)));

    expect(response).toEqual({
      ok: false,
      failure: {
        code: "notRepresentable",
        reason:
          "findings/010-line-one.md:4:9 holds a carriage return; write LF line endings (the text is a comment's identity, so it is refused rather than changed)",
      },
    });
    expect(showSaveDialog).not.toHaveBeenCalled();
  });

  it("maps a failed write to a typed failure, leaking no raw fs error", async () => {
    // A path whose parent directory does not exist: the write rejects, and the
    // handler must turn that into `writeFailed` rather than throw across IPC.
    const target = join(makeDir(), "missing-subdir", "out.reviewer.zip");
    showSaveDialog.mockResolvedValue({ canceled: false, filePath: target });

    const response = await saveReviewZip(exportRequest());

    expect(response).toEqual({ ok: false, failure: { code: "writeFailed" } });
    expect(existsSync(target)).toBe(false);
    // No stringified fs detail (path, errno, ENOENT) rides the envelope.
    const text = JSON.stringify(response);
    expect(text).not.toContain("ENOENT");
    expect(text).not.toContain(target);
  });
});

describe("saveReviewMarkdown", () => {
  it("writes the markdown content to the chosen path", async () => {
    const target = join(makeDir(), "app-review.md");
    showSaveDialog.mockResolvedValue({ canceled: false, filePath: target });

    const response = await saveReviewMarkdown(request("# Review\n"));

    expect(response).toEqual({ ok: true, value: { kind: "saved", path: target } });
    expect(readFileSync(target, "utf8")).toBe("# Review\n");
  });

  it("writes nothing when canceled", async () => {
    showSaveDialog.mockResolvedValue({ canceled: true, filePath: "" });
    const response = await saveReviewMarkdown(request("# Review\n"));
    expect(response).toEqual({ ok: true, value: { kind: "canceled" } });
  });
});
