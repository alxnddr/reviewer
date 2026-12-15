export const LOG_FIELD_SEPARATOR = "\u001F";

export type ParsedCommit = {
  sha: string;
  shortSha: string;
  author: string;
  authoredAt: string;
  subject: string;
};

export function parseCommitLog(stdout: string): ParsedCommit[] {
  return stdout
    .split("\0")
    .filter((record) => record.length > 0)
    .map((record) => {
      const [sha, shortSha, author, authoredAt, ...subjectParts] =
        record.split(LOG_FIELD_SEPARATOR);
      if (
        sha === undefined ||
        shortSha === undefined ||
        author === undefined ||
        authoredAt === undefined ||
        subjectParts.length === 0
      ) {
        throw new Error("Malformed git log record: expected 5 fields");
      }
      return { sha, shortSha, author, authoredAt, subject: subjectParts.join(LOG_FIELD_SEPARATOR) };
    });
}

export function parseBranchList(stdout: string): string[] {
  return stdout.split("\n").filter((name) => name.length > 0);
}
