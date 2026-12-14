import { useState, type ReactElement } from "react";

/** A pull request author's picture, round, over their initial: the initial is what shows while the
 * picture loads, offline, or when GitHub gave none. Only GitHub's avatar host is ever named
 * (`AvatarUrl`), and the window's `img-src` allows no other. */
export function Avatar({ login, src }: { login: string | null; src: string | null }): ReactElement {
  const [failed, setFailed] = useState(false);
  return (
    <span
      aria-hidden="true"
      data-avatar
      className="relative grid size-7 shrink-0 place-items-center overflow-hidden rounded-full bg-muted text-xs font-medium text-muted-foreground select-none"
    >
      {(login ?? "").slice(0, 1).toUpperCase()}
      {src !== null && !failed && (
        <img
          src={src}
          alt=""
          width={28}
          height={28}
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          draggable={false}
          onError={() => setFailed(true)}
          className="absolute inset-0 size-full object-cover"
        />
      )}
    </span>
  );
}
