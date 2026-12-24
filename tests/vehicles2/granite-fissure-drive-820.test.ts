/**
 * Granite fissures (#820): every registered vehicle leaves a walk-in cleft and a joint gully from
 * the floor under its own power, and nothing but physics moves it ("nothing but physics moves a
 * player", AGENTS.md). The coordinator's conditions on 23 December 2026: from the floor; on its roof
 * where Flip upright applies; and a jet that lands in one flies out.
 *
 * A cleft is left the way it was entered, back along its floor to the shelf; a gully is left down
 * its floor to where the hillside flattens. Sites: the first cleft and gully on the owner's world
 * (Valneos, Alpine seed 894493), or the next world in SEEDS that has one.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { initPhysics } from '../../src/core/physics'
import { Input } from '../../src/core/Input'
import { createVehicle, VEHICLE_KINDS, type VehicleKind } from '../../src/vehicles'
import type { Vehicle } from '../../src/vehicles/Vehicle'
import { applyPlanet } from '../../src/world/planets'
import { generateTerrain, type TerrainData } from '../../src/world/terrain/generate'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { createTerrainColliders } from '../../src/world/terrain/collider'
import type { GraniteFissure } from '../../src/world/terrain/alpineGeo/fissures'
import { harness } from './harness'

beforeAll(initPhysics)
afterAll(() => applyPlanet('volcanic', 1, { nameSeed: 0 }))

const SEEDS = [894493, 4242, 2024, 555]
const KINDS: VehicleKind[] = VEHICLE_KINDS.map(v => v.kind)
/** A careful pace (m/s). */
const PACE = 5

type Site = { seed: number; data: TerrainData; ground: HeightSampler; fissure: GraniteFissure }
function findSites(): { cleft?: Site; gully?: Site } {
  const out: { cleft?: Site; gully?: Site } = {}
  for (const seed of SEEDS) {
    if (out.cleft && out.gully) break
    applyPlanet('alpine', seed, { nameSeed: 0, fresh: true })
    const data = generateTerrain(seed, currentTerrainSettings())
    sealSeam(data)
    const ground = new HeightSampler(data)
    const f = data.graniteFissures
    if (!out.cleft && f?.clefts.length) out.cleft = { seed, data, ground, fissure: f.clefts[0] }
    if (!out.gully && f?.gullies.length) out.gully = { seed, data, ground, fissure: f.gullies[0] }
  }
  return out
}

/** Every write of the vehicle's position that physics did not make. */
function watchWrites(v: Vehicle): string[] {
  const writes: string[] = []
  const set = v.body.setTranslation.bind(v.body)
  v.body.setTranslation = (p, wake) => { writes.push(new Error().stack?.split('\n')[2]?.trim() ?? 'setTranslation'); set(p, wake) }
  const teleport = v.teleport.bind(v)
  v.teleport = (p, h) => { writes.push(`teleport ${new Error().stack?.split('\n')[2]?.trim()}`); teleport(p, h) }
  return writes
}

const forward = (v: Vehicle) => { const q = v.body.rotation(); return { x: -(2 * (q.x * q.z + q.w * q.y)), z: -(1 - 2 * (q.x * q.x + q.y * q.y)) } }
const upY = (v: Vehicle) => { const r = v.body.rotation(); return 1 - 2 * (r.x * r.x + r.z * r.z) }

/** The vehicle on the site's ground, at point `at` of its line, facing along it toward `toward`. */
function place(site: Site, kind: VehicleKind, at: number, toward: number, roof: boolean) {
  const h = harness(9.81, false)
  const p = site.fissure.path
  createTerrainColliders(h.world, site.data, p[4 * at], p[4 * at + 1])
  const terrain = h.terrain as unknown as Record<string, unknown>
  terrain.size = site.data.size
  terrain.heightAt = (x: number, z: number) => site.ground.heightAt(x, z)
  terrain.normalAt = (x: number, z: number, out: THREE.Vector3) => site.ground.normalAt(x, z, out)
  terrain.liquidHeightAt = () => -Infinity
  terrain.liquidKindAt = () => null
  const input = new Input(new EventTarget() as unknown as Window)
  ;(h.game as unknown as { input: Input }).input = input
  const x = p[4 * at], z = p[4 * at + 1]
  const start = new THREE.Vector3(x, site.ground.heightAt(x, z) + (roof ? 2.2 : 1.4), z)
  const v = createVehicle(h.game, h.terrain, kind, start, 0, 0, false)
  v.isLocal = true
  const f0 = forward(v)
  const want = Math.atan2(p[4 * toward] - x, p[4 * toward + 1] - z)
  v.teleport(start, want - Math.atan2(f0.x, f0.z))
  if (roof) {
    const q = v.body.rotation()
    v.body.setRotation(new THREE.Quaternion(q.x, q.y, q.z, q.w).premultiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(Math.sin(want), 0, Math.cos(want)), Math.PI)), true)
  }
  h.step(v, 75)
  return { h, v, input }
}

/** Steer along the line from index `from` toward `to`; true when within 6 m of `to`. */
function follow(h: ReturnType<typeof harness>, v: Vehicle, input: Input, path: Float32Array, from: number, to: number, seconds: number): boolean {
  const dir = to > from ? 1 : -1, count = path.length / 4
  let k = from
  for (let i = 0; i < seconds * 50; i++) {
    const p = v.body.translation()
    while (k !== to && Math.hypot(path[4 * k] - p.x, path[4 * k + 1] - p.z) < 8) k += dir
    if (Math.hypot(path[4 * to] - p.x, path[4 * to + 1] - p.z) < 6) return true
    const t = Math.max(0, Math.min(count - 1, k))
    const f = forward(v)
    const want = Math.atan2(path[4 * t] - p.x, path[4 * t + 1] - p.z), have = Math.atan2(f.x, f.z)
    const err = Math.atan2(Math.sin(want - have), Math.cos(want - have))
    const vel = v.body.linvel()
    input.state.y = Math.hypot(vel.x, vel.z) < PACE ? 1 : 0
    input.state.x = Math.max(-1, Math.min(1, -err * 2.5))
    h.step(v)
  }
  return false
}

/** The jet lifts straight out (E) until clear of the walls, then pitches forward and flies off. */
function flyOut(h: ReturnType<typeof harness>, v: Vehicle, input: Input, site: Site, seconds: number): boolean {
  const p = site.fissure.path, s = v.body.translation()
  let rim = -Infinity
  for (let k = 0; k < p.length / 4; k++) for (const o of [-24, 0, 24]) for (const q of [-24, 0, 24]) rim = Math.max(rim, site.ground.heightAt(p[4 * k] + o, p[4 * k + 1] + q))
  let clear = false
  for (let i = 0; i < seconds * 50; i++) {
    const q = v.body.translation()
    clear ||= q.y > rim + 4
    Object.assign(input.state, { y: clear ? 0.4 : 0, z: 1 })
    h.step(v)
    if (Math.hypot(q.x - s.x, q.z - s.z) > 80) return true
  }
  return false
}

describe('every vehicle leaves a granite cleft and gully under its own power (#820)', () => {
  const sites = findSites()
  it('the Alpine worlds have a cleft and a gully', () => {
    expect(sites.cleft, 'a cleft').toBeDefined()
    expect(sites.gully, 'a gully').toBeDefined()
  })
  for (const which of ['cleft', 'gully'] as const) for (const roof of [false, true]) {
    it.each(KINDS)(`%s from a ${which} floor${roof ? ', on its roof' : ''}`, (kind) => {
      const site = sites[which]!
      const last = site.fissure.path.length / 4 - 1
      // A cleft: from its turning bowl back out to the shelf. A gully: from its middle down to its foot.
      const at = which === 'cleft' ? last : Math.floor(last / 2), to = which === 'cleft' ? 0 : last
      const { h, v, input } = place(site, kind, at, to, roof)
      if (roof) {
        // Flip upright where it is offered, as the player's own choice; otherwise physics alone.
        for (let i = 0; i < 300 && upY(v) < 0.5; i++) { if (v.canFlip) input.requestFlip(); h.step(v) }
        expect(upY(v), `${kind} back on its wheels`).toBeGreaterThan(0.5)
        // Let it settle on its wheels before driving off, as a player would.
        h.step(v, 100)
      }
      // From here on, nothing but physics may move it.
      const writes = watchWrites(v)
      const seconds = (Math.abs(to - at) * 2) / PACE * 2.5 + 30
      const s0 = v.body.translation(), from = { x: s0.x, y: s0.y, z: s0.z }
      const out = kind === 'jet' ? flyOut(h, v, input, site, seconds) : follow(h, v, input, site.fissure.path, at, to, seconds)
      const p = v.body.translation()
      const where = `from (${from.x.toFixed(0)}, ${from.y.toFixed(0)}, ${from.z.toFixed(0)}) to (${p.x.toFixed(0)}, ${p.y.toFixed(0)}, ${p.z.toFixed(0)}), up ${upY(v).toFixed(2)}`
      h.world.free()
      expect(writes, 'nothing but physics moved it').toEqual([])
      expect([p.x, p.y, p.z].every(Number.isFinite)).toBe(true)
      expect(out, `${kind} left the ${which} on seed ${site.seed}: ${where}`).toBe(true)
    }, 180_000)
  }
})
