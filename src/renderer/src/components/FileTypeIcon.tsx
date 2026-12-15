import { useEffect, useState, type ReactElement } from "react";
import { createFileTreeIconResolver, getBuiltInSpriteSheet } from "@pierre/trees";
import { cn } from "@/lib/utils";

const ICON_SET = "complete";
const SPRITE_DOM_ID = "pierre-file-icon-sprite";

const { resolveIcon } = createFileTreeIconResolver();

function ensureSprite(): boolean {
  if (typeof document === "undefined") {
    return false;
  }
  if (document.getElementById(SPRITE_DOM_ID) !== null) {
    return true;
  }
  const host = document.createElement("div");
  host.id = SPRITE_DOM_ID;
  host.setAttribute("aria-hidden", "true");
  host.style.display = "none";
  host.innerHTML = getBuiltInSpriteSheet(ICON_SET);
  document.body.append(host);
  return true;
}

type FileTypeIconProps = {
  path: string;
  className?: string;
};

export function FileTypeIcon({ path, className }: FileTypeIconProps): ReactElement | null {
  // Inject on first render, not in an effect: an icon arriving a frame late reflows the sentence.
  const [ready, setReady] = useState(ensureSprite);
  useEffect(() => {
    if (!ready) {
      setReady(ensureSprite());
    }
  }, [ready]);

  const icon = resolveIcon("file-tree-icon-file", path);
  if (!ready) {
    return null;
  }
  return (
    <svg
      aria-hidden="true"
      // index.css colours data-file-icon; Pierre's own stylesheet is :host-scoped and unreachable.
      data-file-icon={icon.token ?? "default"}
      viewBox={icon.viewBox ?? "0 0 16 16"}
      className={cn("size-4 shrink-0", className)}
    >
      <use href={`#${icon.name.replace(/^#/u, "")}`} />
    </svg>
  );
}
