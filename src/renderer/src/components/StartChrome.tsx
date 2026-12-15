import type { ReactElement, ReactNode } from "react";

export const START_INSET = "px-2.5";

export function StartRule(): ReactElement {
  return <div aria-hidden="true" className="mx-2.5 border-t border-foreground/8" />;
}

export function StartHeading({ children, id }: { children: ReactNode; id?: string }): ReactElement {
  return (
    <h2 id={id} className="text-base leading-6 font-medium text-foreground">
      {children}
    </h2>
  );
}
