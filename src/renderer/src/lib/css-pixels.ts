/** A computed style's length in pixels ("40px" → 40), or 0 for one that is not a length
 * ("none", "auto"). Read off `getComputedStyle`, which resolves every length to px. */
export function px(value: string): number {
  // oxlint-disable-next-line unicorn/prefer-number-coercion -- the input is a computed style ("40px"); `Number()` would give NaN where `parseFloat` gives 40
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : 0;
}
