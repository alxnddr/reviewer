import { useState, type ReactElement, type ReactNode } from "react";
import { FullView, leaveNativeFullscreen } from "@/components/DiagramFullView";
import { InlinePane } from "@/components/DiagramInlinePane";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { escapeIntent, type Size } from "@/lib/diagram-view";

type DiagramFrameProps = {
  natural: Size;
  children: ReactNode;
};

export function DiagramFrame({ natural, children }: DiagramFrameProps): ReactElement {
  const [open, setOpen] = useState(false);
  return (
    <Dialog
      open={open}
      onOpenChange={(next, details) => {
        // Esc leaves native full screen first; only the next Esc closes the view.
        if (
          !next &&
          details.reason === "escape-key" &&
          escapeIntent(document.fullscreenElement !== null) === "leaveFullscreen"
        ) {
          details.cancel();
          leaveNativeFullscreen();
          return;
        }
        setOpen(next);
      }}
    >
      <InlinePane natural={natural} onOpen={() => setOpen(true)}>
        {children}
      </InlinePane>
      <DialogContent variant="full" showCloseButton={false}>
        <DialogTitle className="sr-only">Diagram</DialogTitle>
        <FullView natural={natural} onBack={() => setOpen(false)}>
          {children}
        </FullView>
      </DialogContent>
    </Dialog>
  );
}
