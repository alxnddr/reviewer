import { orFallback } from "./ipc-guard";

type ArchivedRow<Row> = Omit<Row, "archivedAt"> & { archivedAt?: string };

export function withArchivedAt<Row extends { archivedAt?: string | undefined }>(
  row: Row,
  archivedAt: string | undefined,
): ArchivedRow<Row> {
  const { archivedAt: _was, ...rest } = row;
  return archivedAt === undefined ? rest : { ...rest, archivedAt };
}

type ArchiveChange = {
  mark: (archivedAt: string | undefined) => void;
  archivedAt: string | undefined;
  was: string | undefined;
  ask: () => Promise<{ ok: boolean }>;
};

export async function archiveOptimistically(change: ArchiveChange): Promise<void> {
  change.mark(change.archivedAt);
  const kept = await orFallback("Main could not keep the archive mark:", change.ask, {
    ok: false,
  });
  if (!kept.ok) {
    change.mark(change.was);
  }
}
