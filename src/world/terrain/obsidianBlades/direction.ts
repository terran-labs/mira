/** Unit direction of a ground feature, in the XZ plane. */
export interface Direction { dirX: number; dirZ: number }

export function span(x: number, z: number) {
  return Math.sqrt(x * x + z * z)
}

/** Only for the short seeded offsets and curtain profile used by glass.
 * Fold the wave into a quarter period and evaluate the odd series there.
 * The first omitted term is below 5e-14. The same arithmetic runs before
 * clipping and Float32 conversion on every client. */
export function glassWave(offset: number) {
  const periods = Math.round(offset / Math.PI)
  const x = offset - periods * Math.PI
  const square = x * x
  let value = 1
  for (let n = 18; n > 0; n -= 2) value = 1 - value * square / (n * (n + 1))
  return (periods & 1 ? -x : x) * value
}

/** The spread of the widest apron is 1.05, so the forward component
 * always stays positive. Reverse the basis for the opposite apron. */
export function spread({ dirX, dirZ }: Direction, offset: number, sign = 1): Direction {
  const lateral = glassWave(offset)
  const forward = Math.sqrt(1 - lateral * lateral)
  return {
    dirX: sign * (dirX * forward + dirZ * lateral),
    dirZ: sign * (dirZ * forward - dirX * lateral),
  }
}
