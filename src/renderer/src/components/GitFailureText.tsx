import type { ReactElement } from "react";
import type { GitFailure } from "../../../shared/git";
import { gitFailureMessage, NOT_A_REPO_SUFFIX } from "@/lib/git-failure-message";

type GitFailureTextProps = {
  failure: GitFailure;
};

export function GitFailureText({ failure }: GitFailureTextProps): ReactElement {
  if (failure.code === "notARepo") {
    return (
      <>
        <span className="text-foreground">{failure.path}</span>
        {NOT_A_REPO_SUFFIX}
      </>
    );
  }
  return <>{gitFailureMessage(failure)}</>;
}
