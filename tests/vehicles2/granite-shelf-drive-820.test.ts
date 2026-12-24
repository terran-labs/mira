/**
 * Granite shelves (#820): a vehicle drives up a shelf's approach, parks on the shelf and drives off
 * again under its own power. The two shelves with the shortest approaches on the owner's world
 * (Valneos, Alpine seed 894493) and the next worlds in SEEDS until there are two, a Buggy and an
 * Omega each.
 *
 * What must stay true: the approach climbs to the floor, the vehicle rests upright and still on it,
 * and it gets back down to the approach's foot. A ledge that could be driven onto and not left is a
 * trap ("nothing but physics moves a player", AGENTS.md).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { initPhysics } from '../../src/core/physics'
import { Input } from '../../src/core/Input'
import { createVehicle, type VehicleKind } from '../../src/vehicles'
import { applyPlanet } from '../../src/world/planets'
import { generateTerrain, type TerrainData } from '../../src/world/terrain/generate'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { createTerrainColliders } from '../../src/world/terrain/collider'
import { GOAT_LEDGES, type GraniteShelf } from '../../src/world/terrain/alpineGeo/shelves'
import { harness } from './harness'

beforeAll(initPhysics)
afterAll(() => applyPlanet('volcanic', 1, { nameSeed: 0 }))

/** The owner's world first; the others only when it has fewer than two shelves. */
const SEEDS = [894493, 2024, 555, 4242, 123, 42]
const VEHICLES: readonly [VehicleKind, number, string][] = [['buggy', 0, 'Buggy'], ['omega', 0, 'Omega']]
/** A careful climbing pace (m/s). */
const PACE = 5

type Site = { seed: number; data: TerrainData; ground: HeightSampler; shelf: GraniteShelf; kind: string }
const worlds = new Map<number, { data: TerrainData; ground: HeightSampler }>()
function worldOf(seed: number) {
  let w = worlds.get(seed)
  if (!w) {
    applyPlanet('alpine', seed, { nameSeed: 0, fresh: true })
    const data = generateTerrain(seed, currentTerrainSettings())
    sealSeam(data)
    w = { data, ground: new HeightSampler(data) }
    worlds.set(seed, w)
  }
  return w
}
/**
 * The two shelves with the shortest approaches, or the two widest goat ledges (no approach; the
 * widest bench is the longest way to its edge), from the first worlds in SEEDS that have them.
 */
function sites(kind: 'graniteShelves' | 'goatLedges'): Site[] {
  const out: Site[] = []
  const length = (s: GraniteShelf) => (s.path.length / 4 - s.approachStart) * 2
  for (const seed of SEEDS) {
    if (out.length >= 2) break
    const { data, ground } = worldOf(seed)
    const benches = [...(data[kind] ?? [])].sort(kind === 'goatLedges' ? (a, b) => b.width - a.width || a.x - b.x : (a, b) => length(a) - length(b))
    for (const shelf of benches.slice(0, 2 - out.length)) out.push({ seed, data, ground, shelf, kind: kind === 'goatLedges' ? 'ledge' : 'shelf' })
  }
  return out
}

/** Drive along the shelf's centreline from index `from` toward `to`; true when within 6 m of `to`. */
function follow(h: ReturnType<typeof harness>, v: ReturnType<typeof createVehicle>, input: Input, s: GraniteShelf, from: number, to: number, seconds: number): boolean {
  const dir = to > from ? 1 : -1
  const count = s.path.length / 4
  const fwd = () => { const q = v.body.rotation(); return { x: -(2 * (q.x * q.z + q.w * q.y)), z: -(1 - 2 * (q.x * q.x + q.y * q.y)) } }
  let k = from
  for (let i = 0; i < seconds * 50; i++) {
    const p = v.body.translation()
    // Advance the target along the line while it is close.
    while (k !== to && Math.hypot(s.path[4 * k] - p.x, s.path[4 * k + 1] - p.z) < 8) k += dir
    if (Math.hypot(s.path[4 * to] - p.x, s.path[4 * to + 1] - p.z) < 6) return true
    const tx = s.path[4 * Math.max(0, Math.min(count - 1, k))], tz = s.path[4 * Math.max(0, Math.min(count - 1, k)) + 1]
    const f = fwd()
    const want = Math.atan2(tx - p.x, tz - p.z), have = Math.atan2(f.x, f.z)
    const err = Math.atan2(Math.sin(want - have), Math.cos(want - have))
    const vel = v.body.linvel()
    input.state.y = Math.hypot(vel.x, vel.z) < PACE ? 1 : 0
    input.state.x = Math.max(-1, Math.min(1, -err * 2.5))
    h.step(v)
  }
  return false
}

/** A vehicle settled on the middle of a ledge's floor, facing out over its edge. */
function v0(h: ReturnType<typeof harness>, kind: VehicleKind, config: number, here: Site, s: GraniteShelf) {
  const k = Math.floor(s.approachStart / 2), px = s.path[4 * k], pz = s.path[4 * k + 1]
  const [ox, oz] = outward(here, s, k)
  const start = new THREE.Vector3(px, here.ground.heightAt(px, pz) + 1.4, pz)
  const v = createVehicle(h.game, h.terrain, kind, start, 0, config, false)
  v.isLocal = true
  const q = v.body.rotation(), f0 = { x: -(2 * (q.x * q.z + q.w * q.y)), z: -(1 - 2 * (q.x * q.x + q.y * q.y)) }
  v.teleport(start, Math.atan2(ox, oz) - Math.atan2(f0.x, f0.z))
  h.step(v, 50)
  return v
}

/** Unit vector across the floor at path point k toward its open (downhill) edge. */
function outward(here: Site, s: GraniteShelf, k: number): [number, number] {
  const px = s.path[4 * k], pz = s.path[4 * k + 1]
  const tx = s.path[4 * k + 4] - s.path[4 * k - 4], tz = s.path[4 * k + 5] - s.path[4 * k - 3], tl = Math.hypot(tx, tz) || 1
  const ox = -tz / tl, oz = tx / tl
  return here.ground.heightAt(px + ox * 14, pz + oz * 14) < here.ground.heightAt(px - ox * 14, pz - oz * 14) ? [ox, oz] : [-ox, -oz]
}

/** Drive off a ledge over its outer edge: off the floor and well below it within 20 seconds. */
function driveOff(h: ReturnType<typeof harness>, v: ReturnType<typeof createVehicle>, input: Input, here: Site, s: GraniteShelf, label: string): string[] {
  const k = Math.floor(s.approachStart / 2), px = s.path[4 * k], pz = s.path[4 * k + 1], halfW = s.path[4 * k + 3]
  const [ox, oz] = outward(here, s, k)
  const tx = px + ox * 80, tz = pz + oz * 80
  const fwd = () => { const q = v.body.rotation(); return { x: -(2 * (q.x * q.z + q.w * q.y)), z: -(1 - 2 * (q.x * q.x + q.y * q.y)) } }
  for (let i = 0; i < 20 * 50; i++) {
    const p = v.body.translation()
    if (![p.x, p.y, p.z].every(Number.isFinite)) return [`${label}: non-finite position`]
    if (Math.hypot(p.x - px, p.z - pz) > halfW + 6 && p.y < s.y - 3) return []
    const f = fwd(), err = Math.atan2(Math.sin(Math.atan2(tx - p.x, tz - p.z) - Math.atan2(f.x, f.z)), Math.cos(Math.atan2(tx - p.x, tz - p.z) - Math.atan2(f.x, f.z)))
    const vel = v.body.linvel()
    input.state.y = Math.hypot(vel.x, vel.z) < PACE ? 1 : 0
    input.state.x = Math.max(-1, Math.min(1, -err * 2.5))
    h.step(v)
  }
  return [`${label}: still on the ledge after 20 s`]
}

describe('granite shelves can be driven up, parked on and left (#820)', () => {
  // Goat ledges are benches 12 to 14 m wide on steep rock (GOAT_LEDGES): a vehicle that lands on one must leave it.
  const shelves = sites('graniteShelves'), ledges = sites('goatLedges'), world = [...shelves, ...ledges]
  it('the Alpine worlds have shelves and goat ledges with approaches', () => {
    expect(shelves.length).toBe(2)
    expect(ledges.length).toBe(2)
    // The ledges driven below are the bench shape as tuned, not a narrower leftover.
    for (const l of ledges) expect(l.shelf.width).toBeGreaterThanOrEqual(GOAT_LEDGES.minWidth! - 0.5)
  })
  for (const [kind, config, name] of VEHICLES) {
    it(`${name}`, () => {
      const faults: string[] = []
      for (const [index, site] of world.entries()) {
        const s = site.shelf, here = site
        const h = harness(9.81, false)
        createTerrainColliders(h.world, here.data, s.x, s.z)
        const terrain = h.terrain as unknown as Record<string, unknown>
        terrain.size = here.data.size
        terrain.heightAt = (x: number, z: number) => here.ground.heightAt(x, z)
        terrain.normalAt = (x: number, z: number, out: THREE.Vector3) => here.ground.normalAt(x, z, out)
        terrain.liquidHeightAt = () => -Infinity
        terrain.liquidKindAt = () => null
        const input = new Input(new EventTarget() as unknown as Window)
        ;(h.game as unknown as { input: Input }).input = input
        if (s.approachWidth === 0) {
          // A goat ledge has no approach: a vehicle that lands on one (a jet, a grapple, a fall) must
          // leave over its open outer edge under its own power.
          faults.push(...driveOff(h, v0(h, kind, config, here, s), input, here, s, `${name} on seed ${site.seed} ledge ${index}`))
          h.world.free()
          continue
        }
        const last = s.path.length / 4 - 1
        const footX = s.path[4 * last], footZ = s.path[4 * last + 1]
        const start = new THREE.Vector3(footX, here.ground.heightAt(footX, footZ) + 1.4, footZ)
        const v = createVehicle(h.game, h.terrain, kind, start, 0, config, false)
        v.isLocal = true
        const up = Math.atan2(s.path[4 * last - 4] - footX, s.path[4 * last - 3] - footZ)
        const q = v.body.rotation(), f0 = { x: -(2 * (q.x * q.z + q.w * q.y)), z: -(1 - 2 * (q.x * q.x + q.y * q.y)) }
        v.teleport(start, up - Math.atan2(f0.x, f0.z))
        h.step(v, 50)
        const label = `${name} on seed ${site.seed} ${site.kind} ${index}`
        const middle = Math.floor(s.approachStart / 2)
        if (!follow(h, v, input, s, last, middle, (last - middle) * 2 / PACE * 2 + 20)) { faults.push(`${label}: did not reach the floor`); h.world.free(); continue }
        // Park: brake to a stop, then let go. On a level floor it must stay upright and still.
        input.state.y = 0; input.state.x = 0; input.state.brakes = true
        h.step(v, 150)
        input.state.brakes = false
        h.step(v, 100)
        const rot = v.body.rotation()
        const upY = 1 - 2 * (rot.x * rot.x + rot.z * rot.z)
        const speed = Math.hypot(v.body.linvel().x, v.body.linvel().y, v.body.linvel().z)
        if (upY < Math.cos(25 * Math.PI / 180)) faults.push(`${label}: parked tilted (up ${upY.toFixed(2)})`)
        if (speed > 0.5) faults.push(`${label}: parked but moving at ${speed.toFixed(2)} m/s`)
        // Leave: back down to the approach's foot under its own power.
        input.state.brakes = false
        if (!follow(h, v, input, s, middle, last, (last - middle) * 2 / PACE * 2 + 30)) faults.push(`${label}: could not drive back down`)
        h.world.free()
      }
      expect(faults, faults.join('\n')).toEqual([])
    }, 300_000)
  }
})
