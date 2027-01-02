import { hash2, phash2 } from '../noise'
import type { Ground } from '../flora'
import { Frustum, Matrix4, Quaternion, Sphere, Vector3, type Camera } from 'three/webgpu'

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
    // Preserve nearby drifts on the phone. Only the small grid gets
    // the extra neighbours. Distant stands retain the preset density.
    const fill = small ? Math.max(amount, Math.min(.75, 4 * amount)) : amount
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

/** Keep the whole planted patch as the camera turns, but upload only
 * the part the phone can see. Keep a border of one scroll and one
 * turn round each crown to cover motion between list updates. */
export class DriftView {
  readonly step = 1.05
  private readonly eye = new Vector3(Infinity, Infinity, Infinity)
  private readonly angle = new Quaternion()
  private readonly projection = new Matrix4()
  private readonly clip = new Matrix4()
  private readonly frustum = new Frustum()
  private readonly bounds = new Sphere()
  constructor(private readonly camera: Camera) {}

  moved() {
    const c = this.camera
    return c.position.distanceToSquared(this.eye) >= this.step ** 2 ||
      Math.abs(c.quaternion.dot(this.angle)) < .9992 || !c.projectionMatrix.equals(this.projection)
  }

  begin() {
    const c = this.camera
    this.eye.copy(c.position)
    this.angle.copy(c.quaternion)
    this.projection.copy(c.projectionMatrix)
    this.clip.compose(this.eye, this.angle, c.scale).invert().premultiply(this.projection)
    this.frustum.setFromProjectionMatrix(this.clip, c.coordinateSystem)
  }

  accepts(x: number, y: number, z: number): boolean {
    const centre = this.bounds.center.set(x, y + .2, z)
    // A .08 rad turn at range d moves the edge by at most .08 d.
    this.bounds.radius = .95 + this.step + .08 * centre.distanceTo(this.eye)
    return this.frustum.intersectsSphere(this.bounds)
  }
}
