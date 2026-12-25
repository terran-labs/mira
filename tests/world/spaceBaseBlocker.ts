import { spaceBaseDiscs } from '../../src/world/architecture/baseFootprint'
import type { SpaceBasePlacement } from '../../src/world/architecture/spaceBaseLayout'

/** True where a thing of the given margin would touch a base. Asks every disc, so a base that understates its own size is caught too. */
export function spaceBaseBlocker(
  bases: readonly SpaceBasePlacement[] | undefined, wrap: (d: number) => number = d => d,
): (x: number, z: number, margin: number) => boolean {
  const discs = (bases ?? []).flatMap(base => [...spaceBaseDiscs(base)])
  return (x, z, margin) => discs.some(d => Math.hypot(wrap(x - d.x), wrap(z - d.z)) < d.r + margin)
}
