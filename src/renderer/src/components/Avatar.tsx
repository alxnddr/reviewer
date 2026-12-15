import { useState, type ReactElement } from "react";
import { cn } from "@/lib/utils";

export function Avatar({
  src,
  className,
}: {
  src: string | null | undefined;
  className?: string;
}): ReactElement | null {
  const [failed, setFailed] = useState(false);
  if (src === null || src === undefined || failed) {
    return null;
  }
  return (
    <img
      src={src}
      alt=""
      aria-hidden="true"
      data-avatar
      loading="lazy"
      decoding="async"
      referrerPolicy="no-referrer"
      draggable={false}
      onError={() => setFailed(true)}
      className={cn("inline-block size-3.5 shrink-0 rounded-full bg-muted object-cover", className)}
    />
  );
}
