import { describe, expect, it, vi } from "vitest";
import { limitsOf, type AutoReviewConsent } from "../../shared/auto-review";
import { SETTINGS_DEFAULTS } from "../../shared/settings";
import type { ConfirmationDialog } from "../agent-command/handlers";
import { createAutoReviewConsent } from "./consent";

// Turning Review automatically on is main's to confirm: the dialog, what it keeps, and when it
// lets go.

const LINE = "claude -p {prompt}";
const ON = { ...SETTINGS_DEFAULTS.autoReview, on: true };
const LIMITS = limitsOf(ON);

function rig(answer: boolean, options: { exposed?: boolean; line?: string | null } = {}) {
  let kept: AutoReviewConsent | null = null;
  const confirm = vi.fn((_dialog: ConfirmationDialog) => Promise.resolve(answer));
  const consent = createAutoReviewConsent({
    store: {
      read: () => kept,
      write: (next) => {
        kept = next;
      },
    },
    line: () => (options.line === undefined ? LINE : options.line),
    exposed: () => options.exposed === true,
    confirm,
  });
  return { consent, confirm, kept: () => kept };
}

describe("Review automatically's consent", () => {
  it("asks in main's dialog with the command and the limits, and keeps them only on confirm", async () => {
    const cancelled = rig(false);
    expect(await cancelled.consent.confirm(LIMITS)).toEqual({ ok: false, code: "cancelled" });
    expect(cancelled.kept()).toBeNull();

    const confirmed = rig(true);
    expect(await confirmed.consent.confirm(LIMITS)).toEqual({
      ok: true,
      consent: { line: LINE, limits: LIMITS },
    });
    const [dialog] = confirmed.confirm.mock.calls[0] ?? [];
    expect(dialog?.message).toBe(
      "Run this command on its own for new review requests from anyone, up to 800 changed lines, at most 3 a day?",
    );
    expect(dialog?.detail.startsWith(`${LINE}\n\n`)).toBe(true);
  });

  it("asks again to loosen, not to tighten, and forgets the consent when turned off", async () => {
    const { consent, confirm, kept } = rig(true);
    await consent.confirm(LIMITS);
    await consent.confirm({ ...LIMITS, perDay: 1 });
    expect(confirm).toHaveBeenCalledTimes(1);
    // A tighter setting narrows what was confirmed, so going back up asks again.
    consent.followSettings({ ...ON, perDay: 1 });
    expect(kept()?.limits.perDay).toBe(1);
    await consent.confirm(LIMITS);
    expect(confirm).toHaveBeenCalledTimes(2);
    consent.followSettings({ ...ON, on: false });
    expect(kept()).toBeNull();
  });

  it("refuses before any dialog on an exposed run or with no command to run", async () => {
    const exposed = rig(true, { exposed: true });
    expect(await exposed.consent.confirm(LIMITS)).toEqual({ ok: false, code: "exposed" });
    const none = rig(true, { line: null });
    expect(await none.consent.confirm(LIMITS)).toEqual({ ok: false, code: "noCommand" });
    expect(exposed.confirm).not.toHaveBeenCalled();
    expect(none.confirm).not.toHaveBeenCalled();
  });
});
