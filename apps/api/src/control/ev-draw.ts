// Pure helpers for the EV rule's auto-learned charger draw (see ev-surplus.ts).

/** EMA smoothing for the learned draw (0..1). 0.2 = ~10-sample memory, robust to a noisy read. */
export const LEARN_ALPHA = 0.2;

/** Highest draw we accept as a real car-charger reading. Single-phase 32 A is about 7.4 kW;
 *  11 kW covers 3-phase 16 A. Anything above is a mis-scaled meter reading, not a charge. */
export const MAX_PLAUSIBLE_EV_DRAW_W = 11_000;

/** Validate the persisted learned draw; an implausible stored value is replaced by the estimate. */
export function sanitizeLearnedDraw(stored: unknown, estimateW: number): { drawW: number; reset: boolean } {
  if (typeof stored !== 'number') return { drawW: estimateW, reset: false };
  if (!Number.isFinite(stored) || stored <= 0 || stored > MAX_PLAUSIBLE_EV_DRAW_W) {
    return { drawW: estimateW, reset: true };
  }
  return { drawW: stored, reset: false };
}

/** EMA update of the learned draw; unchanged unless the breaker is on and the reading is plausible. */
export function nextLearnedDraw(prevW: number, measuredW: number | null, isOn: boolean, floorW: number): number {
  if (!isOn || measuredW == null || !(measuredW > floorW) || measuredW > MAX_PLAUSIBLE_EV_DRAW_W) return prevW;
  return Math.round(LEARN_ALPHA * measuredW + (1 - LEARN_ALPHA) * prevW);
}
