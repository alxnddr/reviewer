import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parse as parseYaml } from "yaml";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function pack(outDir) {
  const { version } = JSON.parse(readFileSync(join(REPO_ROOT, "package.json"), "utf8"));
  const copies = parseYaml(
    readFileSync(join(REPO_ROOT, "electron-builder.yml"), "utf8"),
  )?.extraResources;
  const readable =
    Array.isArray(copies) &&
    copies.length > 0 &&
    copies.every((copy) => typeof copy?.from === "string" && typeof copy?.to === "string");
  if (!readable) {
    return {
      ok: false,
      message:
        "electron-builder.yml's extraResources is no longer a list of { from, to } copies, " +
        "which is where pack-cli.mjs reads the tarball's layout from",
    };
  }
  const missing = copies
    .map((copy) => copy.from)
    .filter((from) => !existsSync(join(REPO_ROOT, from)));
  if (missing.length > 0) {
    return {
      ok: false,
      message: `nothing to pack at ${missing.join(", ")}: run \`bun run build:cli\` first, or \`bun run pack:cli\`, which does`,
    };
  }

  const stage = mkdtempSync(join(tmpdir(), "rvw-pack-"));
  try {
    for (const { from, to } of copies) {
      const target = join(stage, to);
      mkdirSync(dirname(target), { recursive: true });
      cpSync(join(REPO_ROOT, from), target, { recursive: true });
    }
    mkdirSync(outDir, { recursive: true });
    const tarball = join(outDir, `rvw-${version}-any.tar.gz`);
    const entries = readdirSync(stage).toSorted();
    const tar = spawnSync("tar", ["--no-xattrs", "-czf", tarball, "-C", stage, ...entries], {
      encoding: "utf8",
      env: { ...process.env, COPYFILE_DISABLE: "1" },
    });
    if (tar.error !== undefined) {
      return { ok: false, message: `could not run tar: ${tar.error.message}` };
    }
    if (tar.status !== 0) {
      return { ok: false, message: `tar failed: ${tar.stderr.trim()}` };
    }
    return { ok: true, tarball };
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

const result = pack(resolve(process.argv[2] ?? join(REPO_ROOT, "dist")));
if (result.ok) {
  console.log(result.tarball);
} else {
  console.error(`pack-cli: ${result.message}`);
  process.exitCode = 1;
}
