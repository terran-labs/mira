/**
 * Redwood groves on a fresh Alpine world (#1044). What must stay true for a player: the groves are
 * there, with ferns on their floor; nothing that grows or lies in a grove is on a road or a pad; no
 * fern stands inside a trunk; and a vehicle saved where a tree has since been planted is set down
 * beside it, at rest. How many of each is tuning and is reported by tools/forest-kinds-map.ts, not
 * held here.
 */
import { afterAll, describe, expect, it, vi } from 'vitest'
import { PerspectiveCamera, Quaternion, Scene, Vector3 } from 'three/webgpu'
import { worldSeed } from '../../shared/params'
import { scenerySpringPhysics } from '../../shared/previewParams'
import { wrapDelta } from '../../shared/wrap'
import type { Game } from '../../src/core/Game'
import { emptyInput } from '../../src/core/Input'
import { FIXED_DT, createWorld, initPhysics } from '../../src/core/physics'
import { ResumeSession, type ResumeSnapshot } from '../../src/core/resume'
import { headingOf } from '../../src/core/worldEntry'
import { MiraBuggy } from '../../src/vehicles/MiraBuggy'
import type { Terrain } from '../../src/world/Terrain'
import { createTerrainCollider } from '../../src/world/terrain/collider'
import { Trees, blankSolid, forEachTreeSolidNear, treeSolidsOf, type TreeSolid } from '../../src/world/terrain/trees'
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
/** A person's walking pace, m/s: a vehicle set down beside a tree settles on its springs and no more. */
const WALKING_PACE = 1.4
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

  // The owner, 24 December 2026: new trees are planted in saved worlds too, so a saved spot can lie
  // inside a trunk, a log or a stump. Left to the physics engine the vehicle is thrown (28 m/s and
  // 79 m from the widest trunk, measured on this world), so the resume sets it down beside the tree.
  it('sets a vehicle saved where a trunk, a log or a stump now stands down beside it, at rest', async () => {
    await initPhysics()
    vi.stubGlobal('window', new EventTarget()); vi.stubGlobal('document', new EventTarget())
    const { data } = world()
    const t = data.trees, springs = Boolean(scenerySpringPhysics.value)
    const largest = (species: number) => {
      let best = -1
      for (let i = 0; i < t.length; i += TREE_STRIDE) if (t[i + 4] === species && (best < 0 || t[i + 3] > t[best + 3])) best = i
      expect(best, `a tree of species ${species}`).toBeGreaterThanOrEqual(0)
      return best / TREE_STRIDE
    }
    const sampler = new HeightSampler(data)
    const sim = createWorld(9.81)
    const first = largest(SPECIES.redwood) * TREE_STRIDE
    createTerrainCollider(sim, data, t[first], t[first + 2])
    const scene = new Scene()
    const trees = new Trees(scene, sampler, new PerspectiveCamera(), sim)
    const terrain = {
      size: data.size, wrapSize: data.size,
      heightAt: (x: number, z: number) => sampler.heightAt(x, z),
      normalAt: (x: number, z: number, out: Vector3) => sampler.normalAt(x, z, out),
      spawnPoint: () => ({ position: new Vector3(t[first], sampler.heightAt(t[first], t[first + 2]) + 1.2, t[first + 2]), heading: 0 }),
      // As ProceduralTerrain answers it: the planted trees, at their colliders' sizes.
      forEachTreeSolidNear: (x: number, z: number, reach: number, visit: (solid: Readonly<TreeSolid>) => void) => forEachTreeSolidNear(data, springs, x, z, reach, visit),
      dispose() {},
    } as unknown as Terrain
    const game = { world: sim, scene, tick: 0, input: { state: emptyInput() } } as unknown as Game
    const buggy = new MiraBuggy(game, terrain, new Vector3(t[first], sampler.heightAt(t[first], t[first + 2]) + 40, t[first + 2]), 0)
    const facing = 0.7
    const snapshot = (p: number[], q: Quaternion, v: number[], w: number[]): ResumeSnapshot => ({
      version: 1, savedAt: Date.now(), room: 'lobby', seed: worldSeed.value, wasHost: true, world: {}, kind: 'buggy',
      colors: { body: '#123456', accent: '#abcdef' }, p, q: [q.x, q.y, q.z, q.w], v, w,
      wingsOpen: false, special: false, cameraMode: 0, timeOfDay: 10,
    })
    const resume = (saved: ResumeSnapshot) => {
      const session = new ResumeSession({ game, terrain, player: buggy, room: 'lobby', saved, storage: { setItem: () => {} }, toast: () => {} })
      try { expect(session.restoreOnEntry(true), 'resumed').toBe(true) } finally { session.dispose() }
    }
    /** Metres from (x, z) to the outside of tree i's solids, seen from above: under 0 is inside one. */
    const outside = (i: number, x: number, z: number) => {
      const solids: [TreeSolid, TreeSolid] = [blankSolid(), blankSolid()], k = i * TREE_STRIDE
      const fx = x + wrapDelta(x, t[k], data.size), fz = z + wrapDelta(z, t[k + 2], data.size)
      let least = Infinity
      for (const s of solids.slice(0, treeSolidsOf(data, i, fx, fz, true, solids))) {
        const ex = s.shape === 'capsule' ? s.ax * s.half : 0, ez = s.shape === 'capsule' ? s.az * s.half : 0, span = ex * ex + ez * ez
        const along = span > 1e-9 ? Math.min(1, Math.max(-1, ((x - s.x) * ex + (z - s.z) * ez) / span)) : 0
        least = Math.min(least, Math.hypot(x - s.x - ex * along, z - s.z - ez * along) - s.radius)
      }
      return least
    }
    try {
      for (const [name, species] of [['giant', SPECIES.redwood], ['log', SPECIES.redwoodLog], ['stump', SPECIES.redwoodStump]] as const) {
        const i = largest(species), k = i * TREE_STRIDE
        // Parked on the ground where the tree's middle now is, facing 0.7 rad.
        const x = t[k], z = t[k + 2], y = sampler.heightAt(x, z) + buggy.restHeight()
        expect(outside(i, x, z), `${name}: the saved spot is inside it`).toBeLessThan(0)
        resume(snapshot([x, y, z], new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), facing), [0, 0, 0], [0, 0, 0]))
        const put = buggy.body.translation(), px = put.x, pz = put.z
        expect(outside(i, px, pz), `${name}: set down outside it`).toBeGreaterThan(0)
        expect(headingOf(buggy.body.rotation()), `${name}: facing the same way`).toBeCloseTo(facing, 4)
        // The shortest way out, not a pad: no farther than the tree is long and the vehicle with it.
        expect(Math.hypot(px - x, pz - z), `${name}: beside it`).toBeLessThan(16)
        let fastest = 0, farthest = 0
        for (let step = 0; step < Math.round(5 / FIXED_DT); step++) {
          const at = buggy.body.translation()
          trees.syncColliders(at.x, at.z)
          buggy.fixedUpdate(FIXED_DT); sim.step(); buggy.postPhysics(FIXED_DT)
          const p = buggy.body.translation(), v = buggy.body.linvel()
          expect(Number.isFinite(p.x + p.y + p.z + v.x + v.y + v.z)).toBe(true)
          fastest = Math.max(fastest, Math.hypot(v.x, v.y, v.z))
          farthest = Math.max(farthest, Math.hypot(p.x - px, p.z - pz))
        }
        const r = buggy.body.rotation(), up = 1 - 2 * (r.x * r.x + r.z * r.z)
        console.info(`[1044 saved spot] ${name} scale ${t[k + 3].toFixed(2)}: set down ${Math.hypot(px - x, pz - z).toFixed(2)} m from its middle, `
          + `${outside(i, px, pz).toFixed(2)} m outside it; over 5 s fastest ${fastest.toFixed(2)} m/s, farthest ${farthest.toFixed(2)} m from where it was put, up ${up.toFixed(3)}`)
        expect(outside(i, buggy.body.translation().x, buggy.body.translation().z), `${name}: still outside it`).toBeGreaterThan(0)
        expect(farthest, `${name}: stays within a metre of where it was put`).toBeLessThan(1)
        expect(fastest, `${name}: never faster than walking pace`).toBeLessThan(WALKING_PACE)
        expect(up, `${name}: upright`).toBeGreaterThan(0.9)

        // Where it now rests is clear of trees: saved there as it stands, and moving, it comes back exactly.
        const clear = buggy.body.translation(), lying = new Quaternion(r.x, r.y, r.z, r.w)
        const p = [clear.x, clear.y, clear.z], v = [3, 1, -2], w = [0, 0.5, 0]
        resume(snapshot(p, lying, v, w))
        const back = buggy.body.translation(), turn = buggy.body.rotation(), speed = buggy.body.linvel(), spin = buggy.body.angvel()
        expect([back.x, back.y, back.z], `${name}: a clear spot comes back exactly`).toEqual(p)
        expect([turn.x, turn.y, turn.z, turn.w].map(n => +n.toFixed(5))).toEqual([lying.x, lying.y, lying.z, lying.w].map(n => +n.toFixed(5)))
        expect([speed.x, speed.y, speed.z]).toEqual(v)
        expect([spin.x, spin.y, spin.z]).toEqual(w)
      }
    } finally {
      vi.unstubAllGlobals()
      buggy.dispose()
      trees.dispose()
      sim.free()
    }
  })
})
