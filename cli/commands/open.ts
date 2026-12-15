import { statSync } from "node:fs";
import { resolve } from "node:path";
import { buildCommand } from "@stricli/core";
import { reviewKindOf } from "../../src/shared/review-kind";
import { errorMessage } from "../../src/shared/errors";
import { git } from "../git";
import { launchReviewer } from "../launch";
import { EXIT_READY, type LocalContext } from "../context";
import { jsonLayout, PRETTY_FLAG, writeCannotRun, writeJson, type JsonFlags } from "../errors";

type OpenFlags = JsonFlags & {
  readonly repo?: string;
};

type OpenReport = {
  readonly ok: true;
  readonly path: string;
  readonly repo: string | null;
};

export const openCommand = buildCommand<OpenFlags, [string], LocalContext>({
  docs: {
    brief: "Open a finished review (.reviewer, .reviewer.zip) in the installed Reviewer",
    fullDescription: [
      "Hands the review to the installed Reviewer, which imports it and reveals it — the",
      "authoring loop's final step, so an emitted review opens without a manual File → Open. The",
      "path must be a .reviewer folder or a .reviewer.zip file; the app is the authority on the",
      "contents, so `open` validates the path but not the review (run `rvw check` for that). The",
      "app is launched by bundle id, so it is found wherever installed and the same running app is",
      "reused if one is open. Exit 0 once the app has been asked to open it; exit 2 when the path",
      "is not a readable review, the app is not installed, or this platform has no Reviewer",
      "build. macOS today.",
      "",
      "--repo names where the artifact's repository is checked out on this machine, when that is",
      "not the path the artifact records (a review written on another machine). It must be a git",
      "work tree (exit 2 otherwise); Reviewer remembers it once the review opens live.",
    ].join("\n"),
    customUsage: [
      "change.reviewer",
      "change.reviewer.zip --json",
      "change.reviewer --repo ~/src/app",
    ],
  },
  parameters: {
    flags: {
      json: {
        kind: "boolean",
        brief: "On success, emit the launched artifact path as JSON on stdout",
        optional: true,
      },
      pretty: PRETTY_FLAG,
      repo: {
        kind: "parsed",
        placeholder: "path",
        parse: String,
        brief: "Where the artifact's repository is checked out here, if not at the path it records",
        optional: true,
      },
    },
    positional: {
      kind: "tuple",
      parameters: [
        {
          brief: "The review to open: a .reviewer folder or a .reviewer.zip",
          parse: String,
          placeholder: "artifact",
        },
      ],
    },
  },
  func(this: LocalContext, flags: OpenFlags, artifact: string): void {
    const layout = jsonLayout(flags);
    const kind = reviewKindOf(artifact);
    if (kind === null) {
      writeCannotRun(this, layout, {
        code: "badArtifactPath",
        message: `${artifact} is not a review — the path must end .reviewer or .reviewer.zip`,
      });
      return;
    }

    const path = resolve(this.cwd, artifact);
    let stats;
    try {
      stats = statSync(path);
    } catch (error) {
      writeCannotRun(this, layout, {
        code: "badArtifactPath",
        message: `cannot open ${path}: ${errorMessage(error)}`,
      });
      return;
    }
    if (kind === "folder" ? !stats.isDirectory() : !stats.isFile()) {
      writeCannotRun(this, layout, {
        code: "badArtifactPath",
        message: `cannot open ${path}: ${kind === "folder" ? "not a folder" : "not a file"}`,
      });
      return;
    }

    let repo: string | null = null;
    if (flags.repo !== undefined) {
      const toplevel = git(this.env, resolve(this.cwd, flags.repo), {
        subcommand: "rev-parse",
        args: ["--show-toplevel"],
      });
      if (!toplevel.ok) {
        writeCannotRun(this, layout, {
          code: "gitFailed",
          message: `--repo ${flags.repo} is not a git work tree: ${toplevel.message}`,
        });
        return;
      }
      repo = toplevel.stdout.trim();
    }

    const launched = launchReviewer(this.platform, path, repo);
    if (!launched.ok) {
      writeCannotRun(this, layout, { code: "notInstalled", message: launched.message });
      return;
    }

    if (layout === null) {
      const against = repo === null ? "" : ` against ${repo}`;
      this.process.stdout.write(`opening ${path} in Reviewer${against}\n`);
    } else {
      const report: OpenReport = { ok: true, path, repo };
      writeJson(this, report, layout);
    }
    this.process.exitCode = EXIT_READY;
  },
});
