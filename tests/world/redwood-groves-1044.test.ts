/**
 * Redwood groves on a fresh Alpine world (#1044). What must stay true for a player: the groves are
 * there, with ferns on their floor; nothing that grows or lies in a grove is on a road or a pad; and
 * no fern stands inside a trunk. How many of each is tuning and is reported by
 * tools/forest-kinds-map.ts, not held here.
 */
import { afterAll, describe, expect, it } from 'vitest'
import { PerspectiveCamera, Scene, Vector3 } from 'three/webgpu'
import { wrapDelta } from '../../shared/wrap'
import type { Game } from '../../src/core/Game'
import { emptyInput } from '../../src/core/Input'
import { FIXED_DT, createWorld, initPhysics } from '../../src/core/physics'
import { MiraBuggy } from '../../src/vehicles/MiraBuggy'
import type { Terrain } from '../../src/world/Terrain'
import { createTerrainCollider } from '../../src/world/terrain/collider'
import { SceneryCatalog } from '../../src/world/terrain/sceneryCatalog'
import { Trees } from '../../src/world/terrain/trees'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { SPECIES, TREE_STRIDE } from '../../src/world/terrain/forest'
import { LOG_HEADINGS, REDWOOD_FLARE_RADIUS, REDWOOD_LOG, REDWOOD_STUMP, REDWOOD_YOUNG_FOOT_RADIUS, logHeading } from '../../src/world/terrain/forestKinds'
import { generateTerrain, type TerrainData } from '../../src/world/terrain/generate'
import { FERN_STRIDE, GROVE_FERN, groveFernSites } from '../../src/world/terrain/groveFernSites'
import { PAD_VEGETATION_CLEAR } from '../../src/world/terrain/roadConstants'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'

afterAll(() => applyPlanet('volcanic', 1, { nameSeed: 0 }))

const SEED = 894493
let made: { data: TerrainData; ferns: Float32Array } | undefined
function world() {
  if (!made) {
    applyPlanet('alpine', SEED, { nameSeed: 0, fresh: true })
    snapSeaLevel()
    const data = generateTerrain(SEED, currentTerrainSettings())
    made = { data, ferns: groveFernSites(data, new HeightSampler(data)) }
  }
  return made
}

/** Metres from (x, z) to the nearest road's painted edge, measured to the true centre lines. */
function roadEdge(data: TerrainData, x: number, z: number): number {
  let best = Infinity
  for (const road of data.roads) {
    const pts = road.points, count = road.closed ? pts.length : pts.length - 1
    for (let i = 0; i < count; i++) {
      const a = pts[i], b = pts[(i + 1) % pts.length]
      const ax = wrapDelta(x, a.x, data.size), az = wrapDelta(z, a.z, data.size)
      const dx = wrapDelta(a.x, b.x, data.size), dz = wrapDelta(a.z, b.z, data.size)
      const len2 = dx * dx + dz * dz
      const t = len2 > 0 ? Math.min(1, Math.max(0, -(ax * dx + az * dz) / len2)) : 0
      best = Math.min(best, Math.hypot(ax + dx * t, az + dz * t) - road.width * 0.5)
    }
  }
  return best
}

describe('Redwood groves (#1044)', () => {
  it('stand on a fresh Alpine world with ferns on their floor and a fallen log', () => {
    const { data, ferns } = world()
    const count = (species: number) => { let n = 0; for (let i = 4; i < data.trees.length; i += TREE_STRIDE) if (data.trees[i] === species) n++; return n }
    expect(count(SPECIES.redwood)).toBeGreaterThan(0)
    expect(count(SPECIES.redwoodLog)).toBeGreaterThan(0)
    expect(ferns.length / FERN_STRIDE).toBeGreaterThan(0)
    for (const value of ferns) expect(Number.isFinite(value)).toBe(true)
  })

  it('keeps every fern off the roads and pads and out of the trunks', () => {
    const { data, ferns } = world()
    const t = data.trees
    for (let f = 0; f < ferns.length; f += FERN_STRIDE) {
      const x = ferns[f], z = ferns[f + 2]
      expect(roadEdge(data, x, z), `fern at ${x.toFixed(1)}, ${z.toFixed(1)} and the road`).toBeGreaterThan(GROVE_FERN.tyreGap)
      for (const pad of data.layout.spawns) {
        expect(Math.hypot(wrapDelta(pad.x, x, data.size), wrapDelta(pad.z, z, data.size))).toBeGreaterThan(PAD_VEGETATION_CLEAR)
      }
      for (let i = 0; i < t.length; i += TREE_STRIDE) {
        const foot = t[i + 4] === SPECIES.redwood ? REDWOOD_FLARE_RADIUS : t[i + 4] === SPECIES.redwoodYoung ? REDWOOD_YOUNG_FOOT_RADIUS
          : t[i + 4] === SPECIES.redwoodStump ? REDWOOD_STUMP.most : 0
        if (!foot) continue
        const d = Math.hypot(wrapDelta(t[i], x, data.size), wrapDelta(t[i + 2], z, data.size))
        if (d < foot * t[i + 3]) expect.fail(`fern at ${x.toFixed(1)}, ${z.toFixed(1)} stands inside a trunk`)
      }
    }
  })

  it('lays no fallen log across a road', () => {
    const { data } = world()
    const t = data.trees
    for (let i = 0; i < t.length; i += TREE_STRIDE) {
      if (t[i + 4] !== SPECIES.redwoodLog) continue
      const heading = LOG_HEADINGS[logHeading(t[i], t[i + 2], data.seed)], s = t[i + 3]
      for (let k = 0; k <= 8; k++) {
        const along = (REDWOOD_LOG.rootAt + (REDWOOD_LOG.half - REDWOOD_LOG.rootAt) * k / 8) * s
        expect(roadEdge(data, t[i] + heading[0] * along, t[i + 2] + heading[1] * along)).toBeGreaterThan(REDWOOD_LOG.rootRadius * s)
      }
    }
  })

  // The owner, 24 December 2026: new trees are planted in saved worlds too, so a saved pose can lie
  // inside a trunk. Nothing but physics may move the player (AGENTS.md): the trunk must push the buggy
  // out without throwing it, onto ground it can drive off from.
  it('pushes a buggy that wakes inside the widest trunk out, unhurt and able to drive off', async () => {
    await initPhysics()
    const { data } = world()
    const t = data.trees
    let widest = -1
    for (let i = 0; i < t.length; i += TREE_STRIDE) if (t[i + 4] === SPECIES.redwood && (widest < 0 || t[i + 3] > t[widest + 3])) widest = i
    const tx = t[widest], tz = t[widest + 2], foot = SceneryCatalog.redwood.foot.radius * t[widest + 3] * 1.15
    const sampler = new HeightSampler(data)
    const sim = createWorld(9.81)
    createTerrainCollider(sim, data, tx, tz)
    const scene = new Scene()
    const trees = new Trees(scene, sampler, new PerspectiveCamera(), sim)
    const terrain = {
      size: data.size, wrapSize: data.size,
      heightAt: (x: number, z: number) => sampler.heightAt(x, z),
      normalAt: (x: number, z: number, out: Vector3) => sampler.normalAt(x, z, out),
      spawnPoint: () => ({ position: new Vector3(tx, sampler.heightAt(tx, tz) + 1.2, tz), heading: 0 }),
      dispose() {},
    } as unknown as Terrain
    const game = { world: sim, scene, tick: 0, input: { state: emptyInput() } } as unknown as Game
    const buggy = new MiraBuggy(game, terrain, new Vector3(tx, sampler.heightAt(tx, tz) + 1.2, tz), 0)
    try {
      trees.syncColliders(tx, tz)
      sim.step()
      const off = () => { const p = buggy.body.translation(); return Math.hypot(wrapDelta(tx, p.x, data.size), wrapDelta(tz, p.z, data.size)) }
      let fastest = 0, highest = -Infinity, outAt = -1
      const steps = Math.round(5 / FIXED_DT)
      for (let i = 0; i < steps; i++) {
        buggy.fixedUpdate(FIXED_DT); sim.step(); buggy.postPhysics(FIXED_DT)
        const p = buggy.body.translation(), v = buggy.body.linvel()
        expect(Number.isFinite(p.x + p.y + p.z + v.x + v.y + v.z)).toBe(true)
        fastest = Math.max(fastest, Math.hypot(v.x, v.y, v.z))
        highest = Math.max(highest, p.y - sampler.heightAt(p.x, p.z))
        if (outAt < 0 && off() > foot) outAt = (i + 1) * FIXED_DT
      }
      const rested = off(), restSpeed = Math.hypot(buggy.body.linvel().x, buggy.body.linvel().y, buggy.body.linvel().z)
      // Then the driver's throttle, three seconds.
      buggy.input.y = 1
      for (let i = 0; i < Math.round(3 / FIXED_DT); i++) { buggy.fixedUpdate(FIXED_DT); sim.step(); buggy.postPhysics(FIXED_DT) }
      const driven = off()
      console.info(`[1044 trunk] widest giant scale ${t[widest + 3].toFixed(2)}, foot radius ${foot.toFixed(2)} m: out of the foot after ${outAt.toFixed(2)} s, `
        + `fastest ${fastest.toFixed(1)} m/s, highest ${highest.toFixed(2)} m over the ground, at rest ${rested.toFixed(2)} m from the trunk's centre at ${restSpeed.toFixed(2)} m/s, `
        + `${driven.toFixed(2)} m from it after 3 s of throttle`)
      expect(rested, 'left the trunk').toBeGreaterThan(foot)
      expect(Math.abs(driven - rested), 'drove off').toBeGreaterThan(1)
    } finally {
      buggy.dispose()
      trees.dispose()
      sim.free()
    }
  })
})
