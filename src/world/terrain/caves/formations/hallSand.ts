import type { BufferGeometry } from 'three/webgpu'
import { floorAt, toLocal, type CavernPlacement } from '../cavernShape'
import type { CavernRockMesh } from '../cavernVolume'

type Foot = { x: number; z: number; radius: number }
type Room = { s: number; t: number; radiusLong: number; radiusWide: number }

function falloff(t: number) {
  return t <= 0 ? 1 : t >= 1 ? 0 : 1 - t * t * (3 - 2 * t)
}

// The broadest rib is a poor proxy for the scalloped edge of the apron.
// Only the sand receives shade. The stone above the lip keeps its own light.
function apronShade(rim: number[], x: number, z: number) {
  let d2 = 0.6 ** 2
  for (let i = 0, j = rim.length - 3; i < rim.length; j = i, i += 3) {
    const dx = rim[i] - rim[j], dz = rim[i + 2] - rim[j + 2]
    const u = x - rim[j], v = z - rim[j + 2]
    const t = Math.min(1, Math.max(0, (u * dx + v * dz) / (dx * dx + dz * dz || 1)))
    d2 = Math.min(d2, (u - dx * t) ** 2 + (v - dz * t) ** 2)
  }
  return falloff(Math.sqrt(d2) / 0.6)
}

export function hallSand(c: CavernPlacement, rock: CavernRockMesh, room: Room, rim: number[], feet: Foot[]) {
  const { positions: p, normals: n } = rock
  const a = room.radiusLong, b = room.radiusWide
  const bounds = [Infinity, Infinity, -Infinity, -Infinity]
  for (let i = 0; i < rim.length; i += 3) {
    bounds[0] = Math.min(bounds[0], rim[i] - 0.6)
    bounds[1] = Math.min(bounds[1], rim[i + 2] - 0.6)
    bounds[2] = Math.max(bounds[2], rim[i] + 0.6)
    bounds[3] = Math.max(bounds[3], rim[i + 2] + 0.6)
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
    const h = p[3 * i + 1] - floorAt(c, s, t)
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
    if (x >= bounds[0] && z >= bounds[1] && x <= bounds[2] && z <= bounds[3]) {
      shade = Math.max(shade, apronShade(rim, x, z))
    }
    for (const f of feet) {
      const dx = x - f.x, dz = z - f.z
      if (Math.abs(dx) > f.radius + 0.8 || Math.abs(dz) > f.radius + 0.8) continue
      shade = Math.max(shade, falloff((Math.sqrt(dx * dx + dz * dz) - f.radius) / 0.8))
    }
    const edge = falloff((Math.max(Math.abs(s - room.s) / a, Math.abs(t - room.t) / b) - 0.86) / 0.14)
    const dark = shade * edge * 0.55
    if (dark > 0) patch.push(i, 1 - dark)
  }
  return new Float32Array(patch)
}

/** The split at the cave entrance appends vertices and preserves the original
 * indices. Apply only when the corresponding stone is visible, after rock AO. */
export function shadeSand(g: BufferGeometry, patch: Float32Array) {
  const data = g.getAttribute('cavernData'), fill = g.getAttribute('caveFill')
  if (!data || !fill) return
  const saved = new Float32Array(patch.length)
  for (let k = 0; k < patch.length; k += 2) {
    const i = patch[k], gain = patch[k + 1]
    saved[k] = data.getY(i)
    saved[k + 1] = fill.getX(i)
    // Keep the spring's wetness in x. Bounce divides out direct light.
    data.setY(i, saved[k] * gain)
    fill.setX(i, saved[k + 1] * gain)
  }
  data.needsUpdate = fill.needsUpdate = true
  return () => {
    for (let k = 0; k < patch.length; k += 2) {
      data.setY(patch[k], saved[k])
      fill.setX(patch[k], saved[k + 1])
    }
    data.needsUpdate = fill.needsUpdate = true
  }
}
