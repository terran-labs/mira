import type { BufferGeometry } from 'three/webgpu'
import { floorAt, toLocal, type CavernPlacement } from '../cavernShape'
import type { CavernRockMesh } from '../cavernVolume'

type Foot = { x: number; z: number; radius: number }
type Room = { s: number; t: number; radiusLong: number; radiusWide: number }

function falloff(t: number) {
  return t <= 0 ? 1 : t >= 1 ? 0 : 1 - t * t * (3 - 2 * t)
}

/** Paint the existing floor in the worker. A damp streak can cross a turning
 * circle without putting a raised lip in the path of the wheels. */
export function hallSand(c: CavernPlacement, rock: CavernRockMesh, room: Room, feet: Foot[]) {
  const { positions: p, normals: n } = rock
  const a = room.radiusLong, b = room.radiusWide
  const pool = c.mineralPool
  const source = pool && toLocal(c, pool.x, pool.z, { s: 0, t: 0 })
  const downhill = floorAt(c, room.s + a) <= floorAt(c, room.s - a) ? 1 : -1
  const ds = source ? room.s + downhill * a * 0.32 - source.s : 0
  const dt = source ? room.t - source.t : 0
  const length = Math.hypot(ds, dt)
  const u = length ? ds / length : 0, v = length ? dt / length : 0
  const phase = (c.seed & 255) * 0.02454
  function wet(s: number, t: number) {
    if (!source || !length) return 0
    const x = s - source.s, y = t - source.t
    const along = x * u + y * v
    if (along < 0) return 0
    const across = y * u - x * v
    const bend = Math.sin(along * 0.24 + phase) * 1.65 + Math.sin(along * 0.51) * 0.55
    const w = 0.9 + 0.34 * Math.sin(along * 0.41 + phase)
    const d = across - bend
    const stream = falloff((Math.abs(d) - w * 0.55) / 1.85)
    // Short braided channels leave the run and join it again.
    const wave = Math.sin(along * 0.235)
    const arm = falloff(Math.abs(d - 3.2 * wave) / 1.25) * 0.74
    return Math.max(stream, arm) * falloff((along - length - b * 0.47) / 4)
  }

  // Bucket low, steep wall samples in the same plan as the floor. Nothing
  // above the skirting of the wall should shade the ground under a high arch.
  const stride = Math.ceil(a * 2) + 9
  const bins = new Int32Array(stride * (Math.ceil(b * 2) + 9))
  const next = new Int32Array(rock.skin.length)
  const floor: number[] = []
  const local = { s: 0, t: 0 }
  for (let i = 0; i < rock.skin.length; i++) {
    if (rock.skin[i] > 0.001 || p[3 * i + 1] > c.y + c.chamberHeight) continue
    const { s, t } = toLocal(c, p[3 * i] + c.centreX, p[3 * i + 2] + c.centreZ, local)
    const x = s - room.s, y = t - room.t
    if (Math.abs(x) > a + 2 || Math.abs(y) > b + 2) continue
    const h = p[3 * i + 1] - floorAt(c, s)
    if (h < -2 || h > 2.2) continue
    const bin = Math.floor(x + a + 4) + stride * Math.floor(y + b + 4)
    if (n[3 * i + 1] < 0.48) {
      next[i] = bins[bin]
      bins[bin] = i + 1
    } else if (Math.abs(x) <= a && Math.abs(y) <= b) {
      floor.push(i, bin, s, t)
    }
  }
  const patch: number[] = []
  for (let k = 0; k < floor.length; k += 4) {
    const i = floor[k], bin = floor[k + 1], s = floor[k + 2], t = floor[k + 3]
    const x = p[3 * i], z = p[3 * i + 2]
    let nearest = 2.25
    for (let row = bin - 2 * stride; row <= bin + 2 * stride; row += stride) {
      for (let col = row - 2; col <= row + 2; col++) {
        for (let j = bins[col] - 1; j >= 0; j = next[j] - 1) {
          nearest = Math.min(nearest, (x - p[3 * j]) ** 2 + (z - p[3 * j + 2]) ** 2)
        }
      }
    }
    let shade = falloff(Math.sqrt(nearest) / 1.5)
    for (const f of feet) {
      const dx = x - f.x, dz = z - f.z
      if (Math.abs(dx) > f.radius + 0.8 || Math.abs(dz) > f.radius + 0.8) continue
      shade = Math.max(shade, falloff((Math.sqrt(dx * dx + dz * dz) - f.radius) / 0.8))
    }
    const edge = falloff((Math.max(Math.abs(s - room.s) / a, Math.abs(t - room.t) / b) - 0.86) / 0.14)
    const damp = wet(s, t) * edge
    const dark = Math.max(shade * edge * 0.55, damp * 0.4)
    if (dark > 0) patch.push(i, 1 - dark, damp)
  }
  return new Float32Array(patch)
}

/** The split at the cave entrance appends vertices and preserves the original
 * indices. Apply only when the corresponding stone is visible, after rock AO. */
export function shadeSand(g: BufferGeometry, patch: Float32Array) {
  const data = g.getAttribute('cavernData'), fill = g.getAttribute('caveFill')
  if (!data || !fill) return
  const saved = new Float32Array(patch.length)
  for (let k = 0; k < patch.length; k += 3) {
    const i = patch[k], gain = patch[k + 1]
    saved[k] = data.getX(i)
    saved[k + 1] = data.getY(i)
    saved[k + 2] = fill.getX(i)
    // Bounce divides out direct light. Shade its own weight too.
    data.setXY(i, -patch[k + 2], saved[k + 1] * gain)
    fill.setX(i, saved[k + 2] * gain)
  }
  data.needsUpdate = fill.needsUpdate = true
  return () => {
    for (let k = 0; k < patch.length; k += 3) {
      data.setXY(patch[k], saved[k], saved[k + 1])
      fill.setX(patch[k], saved[k + 2])
    }
    data.needsUpdate = fill.needsUpdate = true
  }
}
