const MAX_TINT_ADAPT = -Math.expm1(-50 / 240)

// Exponential response sampled at presentation time. Cap a single step after
// a long frame so the next visible frame cannot jump straight to its target.
export function tintAdaptation(elapsedMs: number): number {
  if (!(elapsedMs > 0)) return 0
  if (elapsedMs >= 50) return MAX_TINT_ADAPT
  return -Math.expm1(-elapsedMs / 240)
}
