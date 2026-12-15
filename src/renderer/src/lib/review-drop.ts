export type DragLike = {
  preventDefault: () => void;
  dataTransfer: {
    types: readonly string[];
    files: ArrayLike<File>;
  };
};

export type DragTypes = Pick<DragLike["dataTransfer"], "types">;

export function isFileDrag(dataTransfer: DragTypes): boolean {
  return dataTransfer.types.includes("Files");
}

export function claimFileDrag(event: DragLike): boolean {
  if (!isFileDrag(event.dataTransfer)) {
    return false;
  }
  event.preventDefault();
  return true;
}

export function takeDroppedFile(event: DragLike): File | null {
  event.preventDefault();
  return event.dataTransfer.files[0] ?? null;
}
