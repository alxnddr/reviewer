import type { ReactElement } from "react";
import type { PlainRun } from "../../../../shared/markdown";

type FlatRunsProps = {
  runs: readonly PlainRun[];
  codeClassName: string;
};

export function FlatRuns({ runs, codeClassName }: FlatRunsProps): ReactElement {
  return (
    <>
      {runs.map((run, index) =>
        run.code ? (
          <code key={index} className={codeClassName}>
            {run.text}
          </code>
        ) : (
          <span key={index}>{run.text}</span>
        ),
      )}
    </>
  );
}
