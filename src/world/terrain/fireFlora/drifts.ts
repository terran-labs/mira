import { hash2, phash2 } from '../noise'
import type { Ground } from '../flora'

/** The broad and fine layers are neighbours in the same seeded cover list. */
export const LAYER_SEED_STEP = 1013
const unit = (h: number, shift: number) => ((h >>> shift) & 1023) / 1023

/** One 4 m parent cell owns the 5 by 5 slots under it. The centre is
 * the long range plant. Its neighbours turn and stretch together, so a
 * quality change drops whole groups instead of punching holes in them.
 * The result is in unwrapped world metres, like the other cover layers. */
export function fireRoot(
  cx: number, cz: number, seed: number, cells: number, h: number, amount: number,
  small: boolean, density: number, kind: (x: number, z: number, h: number) => number, out: Ground,
): boolean {
  const i = small ? Math.floor(cx / 5) : cx, j = small ? Math.floor(cz / 5) : cz
  const key = small ? seed - LAYER_SEED_STEP : seed
  const period = small ? cells / 5 : cells
  const parent = small ? phash2(i, j, key, period) : h
  if (unit(parent, 22) >= density) return false
  // Spread the first surviving patch across each two by two block.
  // Otherwise one unlucky roll can leave a phone driver in a clearing
  // while the next view submits twice as many crowns as it can afford.
  if (amount < 1) {
    const order = phash2(Math.floor(i / 2), Math.floor(j / 2), key + 7, period / 2)
    const rank = ((i & 1) | ((j & 1) << 1)) ^ (order & 3)
    // Keep neighbours in the first patch through Medium phone
    // thinning. This spends nothing on extra distant stands.
    const fill = small ? Math.max(amount, Math.min(.25, 1.32 * amount)) : amount
    if (rank + unit(phash2(i, j, key + 3, period), 3) > 4 * fill) return false
  }
  const x = .98 + 2.04 * unit(parent, 0), z = .98 + 2.04 * unit(parent, 10)
  const species = kind(i * 4 + x, j * 4 + z, parent)
  const parentScale = .81 + .25 * unit(hash2(parent, 0, key), 0)
  if (!small) {
    out.x = i * 4 + x
    out.z = j * 4 + z
    out.fireShape = species
    out.fireScale = parentScale
    return true
  }
  // In the small layer only rosettes can accompany a rosette. A bud
  // on either side of the parent gives two or three plants in all.
  const u = cx - i * 5 - 2, v = cz - j * 5 - 2
  if (!u && !v) return false
  const moss = species === 4, rosette = species === 3
  if (rosette && (v || Math.abs(u) !== 1 || (u > 0 && (parent & 1)))) return false
  const roll = hash2(parent, 17, key)
  const tx = unit(roll, 0) - .5, tz = unit(roll, 10) - .5
  const norm = 1 / Math.sqrt(tx * tx + tz * tz)
  const a = u + .5 * (v & 1), b = v * .8660254037844386
  const radius = Math.sqrt(a * a + b * b)
  if (radius > 1.26 + .78 * unit(roll, 20) + .55 * unit(h, 6)) return false
  // Stretch the rows, then rotate the whole drift. A small jitter
  // leaves the inner crowns touching, with shorter plants at the edge.
  // A neighbour is at least one step away before the jitter. Even
  // after both move, the gap is at least (1 - sqrt(2) * .15) steps.
  const step = (moss ? .415 : .61) * (1 + .21 * unit(hash2(parent, 13, key), 4))
  const along = step * (a * (1 + .34 * unit(roll, 12)) + .15 * (unit(h, 0) - .5))
  const across = step * (b + .15 * (unit(h, 10) - .5))
  const scale = Math.max(.34, Math.min(1.26, 1.22 - .62 * (radius - 1) + .42 * (unit(h, 18) - .5)))
  // Fern and moss tips may overlap. A central cycad, stand or rosette
  // needs space round its heart, even if the inner ring grew large.
  if (species !== 0 && !moss) {
    const gap = .6 * (.43 * parentScale + .47 * scale)
    if (along * along + across * across < gap * gap) return false
  }
  const px = x + (along * tx - across * tz) * norm
  const pz = z + (along * tz + across * tx) * norm
  // Keep sixty percent of each crown inside its own patch. Different
  // patches need no neighbour queries, even across the world seam.
  const clearance = .6 * (moss ? .32 : .47) * scale
  if (Math.min(px, pz, 4 - px, 4 - pz) < clearance) return false
  out.x = i * 4 + px
  out.z = j * 4 + pz
  out.fireShape = moss ? 1 : rosette ? 2 : 0
  out.fireScale = scale
  return true
}

