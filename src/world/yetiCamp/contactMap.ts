import { drain } from '../../core/sliced'
import type { BufferGeometry } from 'three/webgpu'
import type { Ground } from './fire/hearth'

export const SIDE = 256, SPAN = 26
const metre = SIDE / SPAN
// A small corner outside the camp circle supplies the soft spot for moving feet.
export const SPOT = 16
// The low end holds only cast shadows. The shader can remove that entire range at noon.
export const CAST = .36

/** Sample the same near geometry at every quality and viewing distance. All
 * three builders already emit their points in metres relative to the fire. */
export function paintCamp(...args: Parameters<typeof paintCampSteps>) {
  drain(paintCampSteps(...args))
}

export function* paintCampSteps(bytes: Uint8Array, geometry: readonly BufferGeometry[], ground: Ground) {
  const low = new Float32Array(bytes.length), body = new Float32Array(bytes.length)
  const snow = new Float32Array(bytes.length).fill(NaN)
  for (const g of geometry) {
    const p = g.getAttribute('position')
    for (let i = 0; i < p.count; i++) {
      const x = Math.floor(p.getX(i) * metre + SIDE / 2), z = Math.floor(p.getZ(i) * metre + SIDE / 2)
      if (x < 0 || z < 0 || x >= SIDE || z >= SIDE) continue
      const k = z * SIDE + x
      if (Number.isNaN(snow[k])) snow[k] = ground((x + .5 - SIDE / 2) / metre, (z + .5 - SIDE / 2) / metre)
      const h = p.getY(i) - snow[k]
      if (h < -.32 || h > 1.2) continue
      low[k] = Math.max(low[k], 1 - Math.max(0, h - .04) / .28)
      body[k] = Math.max(body[k], 1 - Math.max(0, h - .55) / .65)
    }
  }

  // Maximum coverage keeps a pile of parcels from turning into a black hole.
  bytes.fill(0)
  function dab(x: number, z: number, radius: number, opacity: number) {
    const r2 = radius * radius
    for (let j = Math.max(0, Math.ceil(z - radius)); j <= Math.min(SIDE - 1, z + radius); j++) {
      for (let i = Math.max(0, Math.ceil(x - radius)); i <= Math.min(SIDE - 1, x + radius); i++) {
        const f = 1 - ((i - x) ** 2 + (j - z) ** 2) / r2
        const k = j * SIDE + i
        if (f > 0) bytes[k] = Math.max(bytes[k], 255 * opacity * f * f)
      }
    }
  }
  function cast(from: number, to: number) {
    for (let k = from; k < to; k++) {
      if (!body[k]) continue
      const x = k % SIDE, z = Math.floor(k / SIDE)
      const dx = x + .5 - SIDE / 2, dz = z + .5 - SIDE / 2
      const distance = Math.hypot(dx, dz), ring = distance < 1.65 * metre
      if (low[k]) dab(x, z, (ring ? .31 : .45) * metre, low[k])
      // The farther from the caster, the wider and fainter its penumbra.
      const length = (ring ? .58 : 2.35) * metre
      const strength = CAST * body[k] * (1 - distance / (18 * metre))
      for (let i = 0; i < length; i += 2) {
        dab(x + dx * i / distance, z + dz * i / distance, (ring ? 2.5 : 4) + .32 * i, strength * (1 - i / length))
      }
    }
  }
  const strip = SIDE * 16
  for (let k = 0; k < body.length; k += strip) {
    yield
    cast(k, Math.min(k + strip, body.length))
  }
  dab((SPOT - 1) / 2, (SPOT - 1) / 2, SPOT / 2, 1)
}
