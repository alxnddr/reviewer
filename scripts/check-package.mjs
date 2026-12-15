import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import asar from "@electron/asar";
import { FuseV1Options, getCurrentFuseWire } from "@electron/fuses";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DIST = join(REPO_ROOT, "dist");

const ASAR_ALLOWED = new Set(["node_modules", "out", "package.json", "LICENSE"]);

function packagedApp() {
  const dirs = existsSync(DIST) ? readdirSync(DIST).filter((name) => name.startsWith("mac")) : [];
  const apps = dirs.flatMap((dir) =>
    readdirSync(join(DIST, dir))
      .filter((name) => name.endsWith(".app"))
      .map((name) => join(DIST, dir, name)),
  );
  if (apps.length !== 1) {
    console.error(
      apps.length === 0
        ? "No packaged app under dist/. Build one first: bunx electron-builder --mac --dir"
        : `Expected one packaged app under dist/, found ${apps.length}:\n  ${apps.join("\n  ")}`,
    );
    process.exit(1);
  }
  return apps[0];
}

const app = process.argv[2] === undefined ? packagedApp() : resolve(process.argv[2]);
if (!existsSync(join(app, "Contents", "Resources", "app.asar"))) {
  console.error(`${app} is not a packaged Reviewer.app (no Contents/Resources/app.asar)`);
  process.exit(1);
}
const resources = join(app, "Contents", "Resources");
const problems = [];
const checked = [];

const archive = join(resources, "app.asar");
const entries = asar.listPackage(archive, { isPack: false });
const top = new Set(entries.map((entry) => entry.split("/")[1]));
const unexpected = [...top].filter((name) => !ASAR_ALLOWED.has(name)).toSorted();
if (unexpected.length > 0) {
  problems.push(
    `app.asar ships ${unexpected.length} entr${unexpected.length === 1 ? "y" : "ies"} the ` +
      `files: allowlist does not name: ${unexpected.join(", ")}`,
  );
} else {
  checked.push(
    `app.asar top level is ${[...top].toSorted().join(", ")} (${entries.length} entries)`,
  );
}

const present = new Set(entries);
if (present.has("/package.json")) {
  const main = JSON.parse(asar.extractFile(archive, "package.json").toString("utf8")).main;
  const entry = typeof main === "string" ? `/${main.replace(/^\.\//u, "")}` : null;
  if (entry === null) {
    problems.push("app.asar's package.json names no `main` — Electron has no entrypoint to load");
  } else if (present.has(entry)) {
    checked.push(`app.asar carries the entrypoint its package.json names (${entry})`);
  } else {
    problems.push(`app.asar names ${entry} as its entrypoint but does not contain it`);
  }
} else {
  problems.push("app.asar has no package.json — Electron has no entrypoint manifest to read");
}

if (entries.some((entry) => entry.startsWith("/node_modules/fflate/"))) {
  checked.push("app.asar carries node_modules/fflate, which main's zip reader imports");
} else {
  problems.push("app.asar has no node_modules/fflate — main cannot read a .reviewer.zip");
}

function shipped(relative) {
  const path = join(resources, relative);
  if (!existsSync(path)) {
    problems.push(`Contents/Resources/${relative} is missing from the packaged app`);
    return null;
  }
  const stat = statSync(path);
  if (stat.isDirectory()) {
    if (readdirSync(path).length === 0) {
      problems.push(`Contents/Resources/${relative} shipped empty`);
      return null;
    }
    checked.push(`Contents/Resources/${relative} shipped`);
    return null;
  }
  if (stat.size === 0) {
    problems.push(`Contents/Resources/${relative} shipped empty`);
    return null;
  }
  checked.push(`Contents/Resources/${relative} shipped (${stat.size} bytes)`);
  return readFileSync(path, "utf8");
}

shipped("cli/rvw.js");
shipped("skills");
const manifest = shipped("cli/package.json");
if (manifest !== null) {
  let type = null;
  try {
    type = JSON.parse(manifest).type;
  } catch {}
  if (type !== "module") {
    problems.push(
      `Contents/Resources/cli/package.json does not declare {"type":"module"} (got ${JSON.stringify(type)})`,
    );
  }
}

const plist = spawnSync(
  "/usr/bin/plutil",
  ["-convert", "json", "-o", "-", join(app, "Contents", "Info.plist")],
  { encoding: "utf8" },
);
if (plist.error !== undefined || plist.status !== 0) {
  problems.push(
    `could not read Contents/Info.plist: ${plist.error?.message ?? plist.stderr.trim()}`,
  );
} else {
  const info = JSON.parse(plist.stdout);
  const documents = Array.isArray(info.CFBundleDocumentTypes) ? info.CFBundleDocumentTypes : [];
  const extensions = (type) =>
    Array.isArray(type.CFBundleTypeExtensions) ? type.CFBundleTypeExtensions : [];
  const review = documents.find((type) => extensions(type).includes("reviewer"));
  if (review === undefined) {
    problems.push("Info.plist declares no document type for the .reviewer extension");
  } else if (review.LSTypeIsPackage === true) {
    checked.push("Info.plist declares .reviewer a package document the app opens");
  } else {
    problems.push("Info.plist's .reviewer document type is not a package (LSTypeIsPackage)");
  }
  const exported = Array.isArray(info.UTExportedTypeDeclarations)
    ? info.UTExportedTypeDeclarations
    : [];
  const reviewType = exported.find((type) =>
    (type.UTTypeTagSpecification?.["public.filename-extension"] ?? []).includes("reviewer"),
  );
  if (reviewType === undefined) {
    problems.push("Info.plist exports no type for the .reviewer extension");
  } else if ((reviewType.UTTypeConformsTo ?? []).includes("com.apple.package")) {
    checked.push(
      `Info.plist exports ${reviewType.UTTypeIdentifier}, conforming to com.apple.package`,
    );
  } else {
    problems.push(
      `Info.plist's ${reviewType.UTTypeIdentifier} does not conform to com.apple.package`,
    );
  }
  const claimsZip = documents.some((type) =>
    extensions(type).some((extension) => extension.toLowerCase().endsWith("zip")),
  );
  if (claimsZip) {
    problems.push("Info.plist claims a zip extension, which would make Reviewer open every zip");
  } else {
    checked.push("Info.plist claims no zip extension");
  }
}

const FUSE_OFF = 48;
const FUSE_ON = 49;
// Read with getCurrentFuseWire: the electron-fuses CLI misprints Electron 43's ninth fuse.
const REQUIRED_FUSES = [
  ["RunAsNode", false],
  ["EnableNodeOptionsEnvironmentVariable", false],
  ["EnableNodeCliInspectArguments", false],
  ["OnlyLoadAppFromAsar", true],
  ["EnableEmbeddedAsarIntegrityValidation", true],
];

function fuseState(byte) {
  if (byte === FUSE_ON) return "on";
  if (byte === FUSE_OFF) return "off";
  return byte === undefined ? "absent from the wire" : `in state ${byte}, neither on nor off`;
}

let wire = null;
try {
  wire = await getCurrentFuseWire(app);
} catch (error) {
  problems.push(
    `could not read the Electron fuse wire: ${error instanceof Error ? error.message : error}`,
  );
}
if (wire !== null && wire.version !== "1") {
  problems.push(`the Electron fuse wire is version ${wire.version}; this check reads version 1`);
} else if (wire !== null) {
  const wrong = [];
  for (const [name, want] of REQUIRED_FUSES) {
    const index = FuseV1Options[name];
    if (index === undefined) {
      wrong.push(`${name} is not a fuse @electron/fuses knows`);
      continue;
    }
    const got = fuseState(wire[index]);
    if (got !== (want ? "on" : "off")) {
      wrong.push(`${name} is ${got}, want ${want ? "on" : "off"}`);
    }
  }
  if (wrong.length > 0) {
    problems.push(
      `Electron fuses are not what electron-builder.yml's electronFuses: asks for — ` +
        wrong.join("; "),
    );
  } else {
    checked.push(
      `Electron fuses: ${REQUIRED_FUSES.map(([name, want]) => `${name} ${want ? "on" : "off"}`).join(", ")}`,
    );
  }
}

// Flipping a fuse breaks the ad-hoc signature; resetAdHocDarwinSignature re-signs it.
const codesign = spawnSync("/usr/bin/codesign", ["--verify", "--deep", "--strict", app], {
  encoding: "utf8",
});
if (codesign.error !== undefined) {
  problems.push(`could not run codesign: ${codesign.error.message}`);
} else if (codesign.status === 0) {
  checked.push("codesign --verify --deep --strict accepts the bundle's signature");
} else {
  problems.push(
    `codesign --verify rejects the bundle (exit ${codesign.status}) — macOS will not launch it: ` +
      codesign.stderr.trim().replaceAll("\n", " / "),
  );
}

const SIGNED_SOURCE = join(REPO_ROOT, "src", "shared", "developer-signed.ts");
const declared = /^export const DEVELOPER_SIGNED(?:: boolean)? = (true|false);$/mu.exec(
  readFileSync(SIGNED_SOURCE, "utf8"),
);
if (declared === null) {
  problems.push(
    "could not read `export const DEVELOPER_SIGNED = true|false;` in src/shared/developer-signed.ts",
  );
} else {
  const signature = spawnSync("/usr/bin/codesign", ["-dvv", app], { encoding: "utf8" });
  if (signature.error === undefined) {
    const developerSigned = /^Authority=Developer ID Application: /mu.test(signature.stderr);
    const says = declared[1] === "true";
    if (says === developerSigned) {
      checked.push(
        `DEVELOPER_SIGNED is ${says}, and the bundle is ${developerSigned ? "" : "not "}signed with a Developer ID`,
      );
    } else {
      problems.push(
        `DEVELOPER_SIGNED is ${says}, but the bundle is ${developerSigned ? "" : "not "}signed with a ` +
          `Developer ID: flip it in src/shared/developer-signed.ts to match the release's signing`,
      );
    }
  } else {
    problems.push(`could not run codesign -dvv: ${signature.error.message}`);
  }
}

const shown = app.startsWith(REPO_ROOT + sep) ? app.slice(REPO_ROOT.length + 1) : app;
console.log(`\nPackaged app — ${shown}`);
for (const line of checked) {
  console.log(`  ✓ ${line}`);
}
for (const line of problems) {
  console.log(`  ✗ ${line}`);
}
if (problems.length > 0) {
  console.error("\nThe packaged app is not what it should be — see above.\n");
  process.exit(1);
}
console.log("");
