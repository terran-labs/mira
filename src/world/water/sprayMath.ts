/** Fractional emission carry makes counts independent of frame rate. */
export function emission(speed: number, submerged: number, dt: number, carry: number) {
  let total = carry
  if (speed > 0 && submerged > 0 && dt > 0) {
    const rate = speed * 4
    const clampedRate = rate < 160 ? rate : 160
    const clampedSub = submerged < 1 ? submerged : 1
    const clampedDt = dt < 0.1 ? dt : 0.1
    total += clampedRate * clampedSub * clampedDt
  }
  const count = Math.floor(total)
  return { count, carry: total - count }
}
