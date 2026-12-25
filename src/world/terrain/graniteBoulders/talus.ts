import type { TerrainData } from '../generate'
import type { TerrainOutcropping } from '../TerrainOutcroppings'
import type { GraniteInstance } from '../ShoreBoulders'
import type { HeightSampler } from '../sampler'
import { forestOccupancy } from '../forest'
import { nearCavern } from '../caves/cavernLayout'
import { SceneryOccupancy, structuralOccupancy } from '../sceneryOccupancy'
import { hash2, rng } from '../noise'
import { waterBodyAt } from '../../water/waterBody'
import { nearestImage } from '../../../../shared/wrap'
import { drain, type SliceStep } from '../../../core/sliced'
import { Euler, Quaternion, Vector3, type BufferGeometry } from 'three/webgpu'

/** Build from the largest resting blocks inwards. Smaller pieces pack the
 * gaps and trail back towards the cliff. Only accepted fans reserve ground. */
export function plantTalus(data: TerrainData, sampler: HeightSampler, sources: TerrainOutcropping[]): GraniteInstance[] {
  return drain(plantTalusSteps(data, sampler, sources))
}

/** `plantTalus`, a fan at a time. */
export function* plantTalusSteps(data: TerrainData, sampler: HeightSampler, sources: TerrainOutcropping[]): Generator<SliceStep, GraniteInstance[]> {
  const out: GraniteInstance[] = []
  const structures = structuralOccupancy(data), trees = forestOccupancy(data)
  const occupied = new SceneryOccupancy(data.size)
  const n = { x: 0, y: 1, z: 0 }
  let fans = 0
  for (const source of sources) {
    if (fans >= 24) break
    const { x, z, sz, sx } = source
    const high = sampler.heightAndNormalAt(x, z, n)
    if (high < 21 || n.y > 0.9) continue
    const random = rng(hash2(Math.floor(x), Math.floor(z), data.seed))
    const length = Math.hypot(n.x, n.z)
    const dx = n.x / length, dz = n.z / length
    const toe = Math.min(sx, sz) * 1.12
    const bottom = sampler.heightAt(x + dx * (toe + 12), z + dz * (toe + 12))
    if (bottom > high - 4 || bottom < 5) continue

    const fan: GraniteInstance[] = []
    function seat(px: number, pz: number, r: number): boolean {
      const radius = r * 1.17
      if (Math.max(Math.abs(px), Math.abs(pz)) > data.size / 2 - radius - data.cell) return false
      const ground = sampler.heightAndNormalAt(px, pz, n)
      if (ground < 3 || ground > high - 1 || n.y < 0.58 || n.y > 0.995) return false
      // Test cores instead of full bounding circles. Broken corners can
      // interlock, but a small chip cannot occupy the heart of a larger one.
      for (const other of fan) {
        const separation = 0.62 * (r + other.sx)
        if ((px - other.x) ** 2 + (pz - other.z) ** 2 < separation * separation) return false
      }
      if (structures.overlaps(px, pz, radius, 4) || trees.overlaps(px, pz, radius, 0.3)
        || occupied.overlaps(px, pz, radius * 0.7) || nearCavern(data, px, pz, radius + 6)
        || waterBodyAt(data, px, pz, ground - 2, 0, 1)) return false
      const block = r > 1.25, solid = r > 0.66
      const sy = r * ((block ? 0.92 : 0.66) + random() * 0.48)
      fan.push({
        x: px, y: ground - sy * 0.08, z: pz, radius, sx: r, sy, sz: r * (0.73 + random() * 0.31),
        pitch: Math.acos(n.y) * (0.46 + random() * 0.46),
        yaw: Math.atan2(n.x, n.z) + (random() - 0.5) * 2.2,
        roll: (random() - 0.5) * 0.63, form: random() < (block ? 0.31 : 0.55) ? 6 : 7,
        kind: r < 0.41 ? 1 : 0, rank: solid ? 0 : random() * 0.76, solid,
      })
      return true
    }

    const count = 3 + Math.floor(random() * 4)
    const run = toe + 6 + random() * 4
    const side = (random() - 0.5) * 4
    for (let i = 0; i < 28 && fan.length < count; i++) {
      const r = 1.48 + random() * 1.18
      const along = run + (random() - 0.5) * 6.5
      const across = side + (random() - 0.5) * 8.2
      seat(x + dx * along - dz * across, z + dz * along + dx * across, r)
    }
    if (fan.length < 3) continue
    const blocks = fan.length
    // Set the wedges against the large blocks first. Each wedge supplies
    // another resting place for scree, yielding an irregular, connected rim.
    for (let i = 0; i < blocks * 10; i++) {
      const parent = fan[i % blocks]
      const r = 0.45 + random() * 0.67
      const a = random() * Math.PI * 2
      const gap = (parent.sx + r) * (0.66 + random() * 0.33)
      seat(parent.x + Math.sin(a) * gap, parent.z + Math.cos(a) * gap, r)
    }
    const wedges = fan.length
    for (let i = 0; i < wedges * 9; i++) {
      const parent = fan[i % wedges]
      const r = 0.11 + random() * 0.29
      const a = Math.atan2(dx, dz) + (random() - 0.5) * 5.5
      const gap = parent.sx * 0.85 + r + random() ** 2 * 2.5
      seat(parent.x - Math.sin(a) * gap, parent.z - Math.cos(a) * gap, r)
    }
    for (const stone of fan) {
      occupied.register({ x: stone.x, z: stone.z, radius: stone.radius * 0.7, clearance: 0, category: 'talus' })
      // A meadow knob has scree of its own (#1033). It still takes its turn and holds its ground here:
      // passed on, its turn would put boulders on open ground below another cliff in a saved world (#1169).
      if (!source.variant) out.push(stone)
    }
    fans++
    yield
  }
  return out
}

/** Where a cliff shell stands, as TerrainOutcroppings draws and collides it. */
export type TalusWall = Pick<TerrainOutcropping, 'x' | 'y' | 'z' | 'sx' | 'sy' | 'sz' | 'yaw' | 'pitch' | 'roll'>

/** The point a stone is judged by: its core, a third of the way up from its seat. */
export const talusCore = (s: GraniteInstance) => ({ x: s.x, y: s.y + s.sy * 0.35, z: s.z })

const GRID = 32

/**
 * Drop talus whose core lies inside a cliff (#821). A fan clears its own wall but was never
 * checked against its neighbours, so some fans were planted inside the next cliff, where nobody
 * sees them and their colliders sit buried. Planting runs unchanged and this filters after it:
 * every stone that stays keeps its pose bit for bit, and no stone appears in open ground, so an
 * existing world loses only stones buried in rock. `shell` is the finest cliff shell
 * (buildButtress(0)), the same on every device, so every player keeps the same stones.
 */
export function outsideCliffs(stones: readonly GraniteInstance[], walls: readonly TalusWall[], shell: BufferGeometry, size: number): GraniteInstance[] {
  return drain(outsideCliffsSteps(stones, walls, shell, size))
}

/** `outsideCliffs`, a few stones at a time. */
export function* outsideCliffsSteps(stones: readonly GraniteInstance[], walls: readonly TalusWall[], shell: BufferGeometry, size: number): Generator<SliceStep, GraniteInstance[]> {
  const pos = shell.getAttribute('position'), index = shell.index
  const T = index ? index.count / 3 : pos.count / 3
  const v = (t: number, k: number) => index ? index.getX(t * 3 + k) : t * 3 + k
  // Bucket triangles by their footprint in the shell's own XZ, so a ray along local +Y meets
  // only its cell's triangles. Parity of crossings: odd is inside. The shell's buried base is
  // open, which a ray upward never needs.
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity, reach = 0
  for (let i = 0; i < pos.count; i++) {
    x0 = Math.min(x0, pos.getX(i)); x1 = Math.max(x1, pos.getX(i))
    z0 = Math.min(z0, pos.getZ(i)); z1 = Math.max(z1, pos.getZ(i))
    reach = Math.max(reach, Math.hypot(pos.getX(i), pos.getY(i), pos.getZ(i)))
  }
  const cw = (x1 - x0) / GRID || 1, ch = (z1 - z0) / GRID || 1
  const cellOf = (x: number, z: number) => {
    const i = Math.floor((x - x0) / cw), j = Math.floor((z - z0) / ch)
    return i < 0 || j < 0 || i >= GRID || j >= GRID ? -1 : j * GRID + i
  }
  const cells: number[][] = Array.from({ length: GRID * GRID }, () => [])
  for (let t = 0; t < T; t++) {
    let a = Infinity, b = -Infinity, c = Infinity, d = -Infinity
    for (let k = 0; k < 3; k++) { const x = pos.getX(v(t, k)), z = pos.getZ(v(t, k)); a = Math.min(a, x); b = Math.max(b, x); c = Math.min(c, z); d = Math.max(d, z) }
    for (let j = Math.max(0, Math.floor((c - z0) / ch)); j <= Math.min(GRID - 1, Math.floor((d - z0) / ch)); j++)
      for (let i = Math.max(0, Math.floor((a - x0) / cw)); i <= Math.min(GRID - 1, Math.floor((b - x0) / cw)); i++) cells[j * GRID + i].push(t)
  }
  yield
  function crossings(x: number, y: number, z: number): number {
    const cell = cellOf(x, z)
    if (cell < 0) return 0
    let n = 0
    for (const t of cells[cell]) {
      const ia = v(t, 0), ib = v(t, 1), ic = v(t, 2)
      const ax = pos.getX(ia), az = pos.getZ(ia), bx = pos.getX(ib), bz = pos.getZ(ib), cx = pos.getX(ic), cz = pos.getZ(ic)
      const det = (bx - ax) * (cz - az) - (cx - ax) * (bz - az)
      if (Math.abs(det) < 1e-12) continue
      const u = ((x - ax) * (cz - az) - (cx - ax) * (z - az)) / det
      const w = ((bx - ax) * (z - az) - (x - ax) * (bz - az)) / det
      if (u < 0 || w < 0 || u + w > 1) continue
      if (pos.getY(ia) + u * (pos.getY(ib) - pos.getY(ia)) + w * (pos.getY(ic) - pos.getY(ia)) > y) n++
    }
    return n
  }
  const e = new Euler(), q = new Quaternion(), p = new Vector3()
  const frames = walls.map(w => ({ w, inv: q.setFromEuler(e.set(w.pitch, w.yaw, w.roll, 'YXZ')).clone().invert(), r: reach * Math.max(w.sx, w.sy, w.sz) }))
  // Three nearly coincident rays, two of which must agree, so a ray grazing an edge cannot flip it.
  const nudge = [[0, 0], [0.0031, 0.0017], [-0.0019, 0.0029]]
  const stands = (stone: GraniteInstance): boolean => {
    const c = talusCore(stone)
    for (const { w, inv, r } of frames) {
      const wx = nearestImage(w.x, c.x, size), wz = nearestImage(w.z, c.z, size)
      if ((c.x - wx) ** 2 + (c.y - w.y) ** 2 + (c.z - wz) ** 2 > r * r) continue
      p.set(c.x - wx, c.y - w.y, c.z - wz).applyQuaternion(inv)
      p.set(p.x / w.sx, p.y / w.sy, p.z / w.sz)
      let odd = 0
      for (const [dx, dz] of nudge) if (crossings(p.x + dx, p.y, p.z + dz) % 2) odd++
      if (odd >= 2) return false
    }
    return true
  }
  const kept: GraniteInstance[] = []
  for (let i = 0; i < stones.length; i++) {
    if (i > 0 && i % 128 === 0) yield
    if (stands(stones[i])) kept.push(stones[i])
  }
  return kept
}
