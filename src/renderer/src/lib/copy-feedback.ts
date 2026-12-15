import { useCallback, useEffect, useRef, useState } from "react";

export const COPY_FEEDBACK_MS = 1500;

export function useCopyFeedback(): { copied: boolean; confirm: () => void } {
  const [ticket, setTicket] = useState(0);
  const confirm = useCallback(() => setTicket((value) => value + 1), []);

  useEffect(() => {
    if (ticket === 0) {
      return;
    }
    const timer = window.setTimeout(() => setTicket(0), COPY_FEEDBACK_MS);
    return () => window.clearTimeout(timer);
  }, [ticket]);

  return { copied: ticket > 0, confirm };
}

export function useCopiedFlash(token: number | null): boolean {
  const { copied, confirm } = useCopyFeedback();
  const seen = useRef(token);

  useEffect(() => {
    if (token === seen.current) {
      return;
    }
    seen.current = token;
    if (token !== null) {
      confirm();
    }
  }, [token, confirm]);

  return copied;
}
