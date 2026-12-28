import { clearsWater } from '../rockWater'
import type { TerrainData } from '../generate'
import type { TerrainOutcropping } from '../TerrainOutcroppings'
import type { GraniteInstance } from '../ShoreBoulders'
import type { HeightSampler } from '../sampler'
import { forestOccupancy } from '../forest'
import { nearCavern } from '../caves/cavernLayout'
import { SceneryOccupancy, structuralOccupancy } from '../sceneryOccupancy'
import { asLaid, laidOnceSteps, madeGround, settled } from '../madeGround'
import { hash2, rng } from '../noise'
import { ROAD_FLAT_HALF } from '../roadConstants'
import { waterBodyAt } from '../../water/waterBody'
import { nearestImage } from '../../../../shared/wrap'
import { drain, type SliceStep } from '../../../core/sliced'
import { Euler, Quaternion, Vector3, type BufferGeometry } from 'three/webgpu'
import { shellGrid } from './rockShell'

/** The stones at the cliffs' feet, on the ground as it now is (madeGround.ts). */
export function plantTalus(data: TerrainData, now: HeightSampler, sources: TerrainOutcropping[]): GraniteInstance[] {
  return drain(plantTalusSteps(data, now, sources))
}

/** `plantTalus`, a fan at a time. */
export function* plantTalusSteps(data: TerrainData, now: HeightSampler, sources: TerrainOutcropping[], gone?: ReadonlySet<string>): Generator<SliceStep, GraniteInstance[]> {
  const cliffs = asLaid(sources) as TerrainOutcropping[]
  const laid = yield* laidOnceSteps(now, `talus ${cliffs.length}|${gone ? [...gone].join() : ""}`, () => layTalus(data.made ?? data, madeGround(now), cliffs, gone))
  return settled(now, 'talus', laid, ROAD_FLAT_HALF + 4)
}

/** Build from the largest resting blocks inwards. Smaller pieces pack the
 * gaps and trail back towards the cliff. Only accepted fans reserve ground. */
function* layTalus(data: TerrainData, sampler: HeightSampler, sources: TerrainOutcropping[], gone?: ReadonlySet<string>): Generator<SliceStep, GraniteInstance[]> {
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
      if (!source.variant && !gone?.has(`${source.x},${source.z}`) && clearsWater(data, stone.x, stone.z, Math.max(stone.radius, stone.sy * 1.4))) out.push(stone)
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
  const grid = shellGrid(shell)
  yield
  const e = new Euler(), q = new Quaternion(), p = new Vector3()
  const frames = walls.map(w => ({ w, inv: q.setFromEuler(e.set(w.pitch, w.yaw, w.roll, 'YXZ')).clone().invert(), r: grid.reach * Math.max(w.sx, w.sy, w.sz) }))
  const stands = (stone: GraniteInstance): boolean => {
    const c = talusCore(stone)
    for (const { w, inv, r } of frames) {
      const wx = nearestImage(w.x, c.x, size), wz = nearestImage(w.z, c.z, size)
      if ((c.x - wx) ** 2 + (c.y - w.y) ** 2 + (c.z - wz) ** 2 > r * r) continue
      p.set(c.x - wx, c.y - w.y, c.z - wz).applyQuaternion(inv)
      if (grid.holds(p.x / w.sx, p.y / w.sy, p.z / w.sz)) return false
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
