import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse as parseYaml } from "yaml";
import { errnoCode, errorMessage } from "../src/shared/errors";

export type SkillSummary = {
  readonly name: string;
  readonly description: string;
  readonly path: string;
};

export type SkillsResult = { ok: true; skills: SkillSummary[] } | { ok: false; message: string };

const SKILL_FILE = "SKILL.md";
const FRONTMATTER_FENCE = "---";

// Resolved from this module: cli/index.ts and dist/rvw.js both sit one level below the install root.
export function bundledSkillsRoot(): string {
  return join(dirname(fileURLToPath(import.meta.url)), "..", "skills");
}

export function listSkills(root: string): SkillsResult {
  let entries: string[];
  try {
    entries = readdirSync(root, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);
  } catch (error) {
    return { ok: false, message: `cannot read skills directory ${root}: ${errorMessage(error)}` };
  }

  const skills: SkillSummary[] = [];
  for (const entry of entries.toSorted()) {
    const path = join(root, entry, SKILL_FILE);
    let bytes: string;
    try {
      bytes = readFileSync(path, "utf8");
    } catch (error) {
      if (errnoCode(error) === "ENOENT") {
        continue;
      }
      return { ok: false, message: `cannot read ${path}: ${errorMessage(error)}` };
    }
    const frontmatter = parseFrontmatter(bytes);
    if (!frontmatter.ok) {
      return { ok: false, message: `${path} frontmatter ${frontmatter.reason}` };
    }
    const name = frontmatter.fields.get("name");
    const description = frontmatter.fields.get("description");
    if (name === undefined || description === undefined) {
      return { ok: false, message: `${path} frontmatter is missing \`name\` or \`description\`` };
    }
    skills.push({ name, description, path });
  }
  return { ok: true, skills };
}

export function findSkill(skills: readonly SkillSummary[], name: string): SkillSummary | null {
  return skills.find((skill) => skill.name === name) ?? null;
}

type FrontmatterResult =
  | { ok: true; fields: ReadonlyMap<string, string> }
  | { ok: false; reason: string };

function parseFrontmatter(bytes: string): FrontmatterResult {
  const lines = bytes.split("\n");
  if (lines[0]?.trim() !== FRONTMATTER_FENCE) {
    return { ok: true, fields: new Map() };
  }
  const close = lines.findIndex((line, index) => index > 0 && line.trim() === FRONTMATTER_FENCE);
  const block = ["", ...lines.slice(1, close === -1 ? undefined : close)].join("\n");
  let document: unknown;
  try {
    document = parseYaml(block);
  } catch (error) {
    return { ok: false, reason: `is not valid YAML: ${errorMessage(error).trimEnd()}` };
  }
  if (document === null || document === undefined) {
    return { ok: true, fields: new Map() };
  }
  if (typeof document !== "object" || Array.isArray(document)) {
    return { ok: false, reason: "is not a block of `key: value` pairs" };
  }
  const fields = new Map<string, string>();
  for (const [key, value] of Object.entries(document)) {
    if (typeof value === "string") {
      fields.set(key, value);
    }
  }
  return { ok: true, fields };
}
