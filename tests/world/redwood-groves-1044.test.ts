/**
 * Redwood groves on a fresh Alpine world (#1044). What must stay true for a player: the groves are
 * there, with ferns on their floor, in sight from beside any giant; nothing that grows or lies in a grove is on a road or a pad; no
 * fern stands inside a trunk; and a vehicle saved where a tree has since been planted is set down
 * beside it, at rest; and a fern beside or under a vehicle gives way whole, never torn. How many of each is tuning and is reported by tools/forest-kinds-map.ts, not
 * held here.
 */
import { afterAll, describe, expect, it, vi } from 'vitest'
import { PerspectiveCamera, Quaternion, Scene, Vector3 } from 'three/webgpu'
import { worldSeed } from '../../shared/params'
import { scenerySpringPhysics } from '../../shared/previewParams'
import { wrapDelta } from '../../shared/wrap'
import type { Game } from '../../src/core/Game'
import { emptyInput } from '../../src/core/Input'
import { presetCell, type QualityLevel } from '../../src/core/quality'
import { FIXED_DT, createWorld, initPhysics } from '../../src/core/physics'
import { ResumeSession, type ResumeSnapshot } from '../../src/core/resume'
import { headingOf } from '../../src/core/worldEntry'
import { MiraBuggy } from '../../src/vehicles/MiraBuggy'
import type { Terrain, TerrainStaticObstacle } from '../../src/world/Terrain'
import { createTerrainCollider } from '../../src/world/terrain/collider'
import { hullOf } from '../../src/world/terrain/seaShaft'
import { Trees, blankSolid, forEachTreeSolidNear, treeSolidsOf, type TreeSolid } from '../../src/world/terrain/trees'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { SPECIES, TREE_STRIDE, redwoodCover } from '../../src/world/terrain/forest'
import { LOG_HEADINGS, REDWOOD_FLARE_RADIUS, REDWOOD_LOG, REDWOOD_LOG_SITE, REDWOOD_STUMP, REDWOOD_YOUNG_FOOT_RADIUS, logHeading } from '../../src/world/terrain/forestKinds'
import { generateTerrain, type TerrainData } from '../../src/world/terrain/generate'
import { fernReaches } from '../../src/world/terrain/groveFerns'
import { leanVertex, plantLean, standing } from '../../src/world/terrain/fernLean'
import { largeFern } from '../../src/world/terrain/redwoods/largeFern'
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

  // The first film of a grove (24 December 2026) had about one fern in a frame: ferns stood only
  // against the trunks, and a phone drew them to 29 m. The owner asked for "majestic redwood forests
  // with large graceful ferns", so a player among the giants with no ferns round them has not been
  // given the grove. Held from every giant's foot, at the level that draws ferns the least far.
  it('stands dozens of ferns in sight of a player beside any giant, at every graphics level', () => {
    const { data, ferns } = world()
    let reach = Infinity
    for (const profile of ['desktop', 'mobile'] as const) {
      for (let level = 0; level <= 5; level++) reach = Math.min(reach, fernReaches(Number(presetCell('trees.coniferMidReach', level as QualityLevel, profile))).far)
    }
    expect(reach).toBeGreaterThan(0)
    const t = data.trees
    for (let i = 0; i < t.length; i += TREE_STRIDE) {
      if (t[i + 4] !== SPECIES.redwood) continue
      let near = 0
      for (let f = 0; f < ferns.length; f += FERN_STRIDE) {
        if (Math.hypot(wrapDelta(t[i], ferns[f], data.size), wrapDelta(t[i + 2], ferns[f + 2], data.size)) < reach) near++
      }
      expect(near, `ferns within ${reach} m of the giant at ${t[i].toFixed(0)}, ${t[i + 2].toFixed(0)}`).toBeGreaterThanOrEqual(24)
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

  // The first frames of the joined build (24 December 2026) found this world's promised log on its
  // grove's fringe: meadow grass underfoot, one redwood in the picture and built pylons close behind it,
  // where a player was told there is a fallen giant in the forest. Every log lies whole in the
  // grove's interior shade, its middle and both its ends, well away from every pad and base. (The
  // planting weighs the trees before the tree list rounds them, so the measure is held a hair under.)
  it('lays every fallen log whole in the grove\'s full shade, away from pads and bases', () => {
    const { data } = world()
    const t = data.trees
    for (let i = 0; i < t.length; i += TREE_STRIDE) {
      if (t[i + 4] !== SPECIES.redwoodLog) continue
      const heading = LOG_HEADINGS[logHeading(t[i], t[i + 2], data.seed)], half = REDWOOD_LOG.half * t[i + 3]
      const where = `log at ${t[i].toFixed(0)}, ${t[i + 2].toFixed(0)}`
      for (const along of [-half, 0, half]) {
        const x = t[i] + heading[0] * along, z = t[i + 2] + heading[1] * along
        expect(redwoodCover(t, x, z, data.size), `${where}: the redwoods' shade ${along.toFixed(0)} m along it`).toBeGreaterThan(REDWOOD_LOG_SITE.cover - 0.02)
        for (const pad of data.layout.spawns) {
          expect(Math.hypot(wrapDelta(pad.x, x, data.size), wrapDelta(pad.z, z, data.size)), `${where} and the pad at ${pad.x.toFixed(0)}, ${pad.z.toFixed(0)}`).toBeGreaterThan(REDWOOD_LOG_SITE.padBerth)
        }
        for (const base of data.spaceBases ?? []) {
          expect(Math.hypot(wrapDelta(base.x, x, data.size), wrapDelta(base.z, z, data.size)), `${where} and the base at ${base.x.toFixed(0)}, ${base.z.toFixed(0)}`)
            .toBeGreaterThan(Math.max(base.footprintRadius, base.gradeRadius ?? 0) + REDWOOD_LOG_SITE.baseBerth)
        }
      }
    }
  })

  // The owner, 24 December 2026: new trees are planted in saved worlds too, so a saved spot can lie
  // inside a trunk, a log or a stump. Left to the physics engine the vehicle is thrown (28 m/s and
  // 79 m from the widest trunk, measured on this world), so the resume sets it down beside the tree.
  it('sets a vehicle saved where a trunk, a log or a stump now stands down beside it, at rest', async () => {
    await initPhysics()
    // The resume listens on the page, and the physics engine reads the page's clock on every step: a
    // stand-in window without `performance` makes the first step fail inside the engine.
    vi.stubGlobal('window', Object.assign(new EventTarget(), { performance })); vi.stubGlobal('document', new EventTarget())
    const { data } = world()
    const t = data.trees, springs = Boolean(scenerySpringPhysics.value)
    const sampler = new HeightSampler(data)
    const largest = (species: number) => {
      let best = -1
      for (let i = 0; i < t.length; i += TREE_STRIDE) if (t[i + 4] === species && (best < 0 || t[i + 3] > t[best + 3])) best = i
      expect(best, `a tree of species ${species}`).toBeGreaterThanOrEqual(0)
      return best / TREE_STRIDE
    }
    const facing = 0.7, fx = -Math.sin(facing), fz = -Math.cos(facing)
    const snapshot = (p: number[], q: { x: number; y: number; z: number; w: number }, v: number[], w: number[]): ResumeSnapshot => ({
      version: 1, savedAt: Date.now(), room: 'lobby', seed: worldSeed.value, wasHost: true, world: {}, kind: 'buggy',
      colors: { body: '#123456', accent: '#abcdef' }, p, q: [q.x, q.y, q.z, q.w], v, w,
      wingsOpen: false, special: false, cameraMode: 0, timeOfDay: 10,
    })
    /** Clear ground from (x, z) to a solid's outline seen from above: under 0 is inside it. */
    const toSolid = (s: Readonly<TreeSolid>, x: number, z: number) => {
      const ex = s.shape === 'capsule' ? s.ax * s.half : 0, ez = s.shape === 'capsule' ? s.az * s.half : 0, span = ex * ex + ez * ez
      const along = span > 1e-9 ? Math.min(1, Math.max(-1, ((x - s.x) * ex + (z - s.z) * ez) / span)) : 0
      return Math.hypot(x - s.x - ex * along, z - s.z - ez * along) - s.radius
    }
    /** Every tree's solids within 40 m, read straight from the planted trees. */
    const solidsAbout = (x: number, z: number) => {
      const out: TreeSolid[] = []
      forEachTreeSolidNear(data, springs, x, z, 40, solid => { out.push({ ...solid }) })
      return out
    }
    /** The least clear ground under the upright hull standing at (x, z), sampled across its footprint. */
    const footprint = (x: number, z: number, hull: { halfLength: number; halfWidth: number }, solids: readonly TreeSolid[], rocks: readonly TerrainStaticObstacle[]) => {
      let least = Infinity
      for (let u = -1; u <= 1; u += 0.125) for (let v = -1; v <= 1; v += 0.25) {
        const px = x + fx * hull.halfLength * u - fz * hull.halfWidth * v, pz = z + fz * hull.halfLength * u + fx * hull.halfWidth * v
        for (const s of solids) least = Math.min(least, toSolid(s, px, pz))
        for (const rock of rocks) least = Math.min(least, Math.hypot(px - rock.x, pz - rock.z) - rock.radius)
      }
      return least
    }
    try {
      for (const [name, species] of [['giant', SPECIES.redwood], ['log', SPECIES.redwoodLog], ['stump', SPECIES.redwoodStump]] as const) {
        const i = largest(species), k = i * TREE_STRIDE
        const x = t[k], z = t[k + 2]
        const own: [TreeSolid, TreeSolid] = [blankSolid(), blankSolid()]
        const ownSolids = own.slice(0, treeSolidsOf(data, i, x, z, true, own))
        // The widest of the tree's solids that the spot is inside: the trunk's radius, for the length of the move.
        let radius = 0
        for (const s of ownSolids) if (toSolid(s, x, z) < 0) radius = Math.max(radius, s.radius)
        expect(radius, `${name}: the saved spot is inside it`).toBeGreaterThan(0)
        // Its own world, with the ground under this tree.
        const sim = createWorld(9.81)
        createTerrainCollider(sim, data, x, z)
        const scene = new Scene()
        const trees = new Trees(scene, sampler, new PerspectiveCamera(), sim)
        const rocks: TerrainStaticObstacle[] = []
        const terrain = {
          size: data.size, wrapSize: data.size,
          heightAt: (px: number, pz: number) => sampler.heightAt(px, pz),
          normalAt: (px: number, pz: number, out: Vector3) => sampler.normalAt(px, pz, out),
          spawnPoint: () => ({ position: new Vector3(x, sampler.heightAt(x, z) + 1.2, z), heading: 0 }),
          // As ProceduralTerrain answers them: the planted trees at their colliders' sizes, and the rocks.
          forEachTreeSolidNear: (px: number, pz: number, reach: number, visit: (solid: Readonly<TreeSolid>) => void) => forEachTreeSolidNear(data, springs, px, pz, reach, visit),
          staticObstacles: () => rocks,
          dispose() {},
        } as unknown as Terrain
        const game = { world: sim, scene, tick: 0, input: { state: emptyInput() } } as unknown as Game
        const buggy = new MiraBuggy(game, terrain, new Vector3(x, sampler.heightAt(x, z) + 40, z), 0)
        const resume = (saved: ResumeSnapshot) => {
          const session = new ResumeSession({ game, terrain, player: buggy, room: 'lobby', saved, storage: { setItem: () => {} }, toast: () => {} })
          try { expect(session.restoreOnEntry(true), `${name}: resumed`).toBe(true) } finally { session.dispose() }
        }
        let failed = false
        try {
          const hull = hullOf(buggy.body), about = solidsAbout(x, z)
          // Parked on the ground where the tree's middle now is, facing 0.7 rad.
          const parked = snapshot([x, sampler.heightAt(x, z) + buggy.restHeight(), z], new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), facing), [0, 0, 0], [0, 0, 0])
          resume(parked)
          const put = buggy.body.translation(), px = put.x, pz = put.z, move = Math.hypot(px - x, pz - z)
          const clear = footprint(px, pz, hull, about, rocks)
          console.info(`[1044 saved spot] ${name} scale ${t[k + 3].toFixed(2)}, radius ${radius.toFixed(2)} m, hull ${hull.halfLength.toFixed(2)} by ${hull.halfWidth.toFixed(2)} m: `
            + `moved ${move.toFixed(2)} m, set down with ${clear.toFixed(2)} m clear of the nearest trunk or log`)
          expect(clear, `${name}: set down clear of it and of the next trunk and log`).toBeGreaterThan(0)
          expect(headingOf(buggy.body.rotation()), `${name}: facing the same way`).toBeCloseTo(facing, 4)
          // The landform lead's bound: out past a trunk's side, no farther than its radius, the hull's half
          // width and 15 cm. A log lies as it fell, so across the hull's length it can take the hull's corner.
          const most = radius + (species === SPECIES.redwoodLog ? Math.hypot(hull.halfLength, hull.halfWidth) : hull.halfWidth) + 0.15
          expect(move, `${name}: the shortest way out`).toBeLessThanOrEqual(most)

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
          const rest = buggy.body.translation(), r = buggy.body.rotation(), up = 1 - 2 * (r.x * r.x + r.z * r.z)
          console.info(`[1044 saved spot] ${name}: over 5 s fastest ${fastest.toFixed(2)} m/s, farthest ${farthest.toFixed(2)} m from where it was put, up ${up.toFixed(3)}`)
          for (const s of ownSolids) expect(toSolid(s, rest.x, rest.z), `${name}: still outside it`).toBeGreaterThan(0)
          expect(farthest, `${name}: stays within a metre of where it was put`).toBeLessThan(1)
          expect(fastest, `${name}: never faster than walking pace`).toBeLessThan(WALKING_PACE)
          expect(up, `${name}: upright`).toBeGreaterThan(0.9)

          // Where it now rests is clear of trees: saved there as it stands, and moving, it comes back exactly.
          const p = [rest.x, rest.y, rest.z], v = [3, 1, -2], w = [0, 0.5, 0]
          resume(snapshot(p, r, v, w))
          const back = buggy.body.translation(), turn = buggy.body.rotation(), speed = buggy.body.linvel(), spin = buggy.body.angvel()
          expect([back.x, back.y, back.z], `${name}: a clear spot comes back exactly`).toEqual(p)
          expect(Math.abs(turn.x * r.x + turn.y * r.y + turn.z * r.z + turn.w * r.w), `${name}: in the same pose`).toBeCloseTo(1, 6)
          expect([speed.x, speed.y, speed.z]).toEqual(v)
          expect([spin.x, spin.y, spin.z]).toEqual(w)

          // A rock where it was first set down: saved in the tree again, it is set down clear of both.
          rocks.push({ x: px, z: pz, radius: 1.5, topY: sampler.heightAt(px, pz) + 2 })
          resume(parked)
          const second = buggy.body.translation()
          const clearOfBoth = footprint(second.x, second.z, hull, about, rocks)
          console.info(`[1044 saved spot] ${name}: with a rock there, moved ${Math.hypot(second.x - x, second.z - z).toFixed(2)} m and set down ${clearOfBoth.toFixed(2)} m clear`)
          expect(clearOfBoth, `${name}: set down clear of the rock and the trees`).toBeGreaterThan(0)
        } catch (error) {
          failed = true
          throw error
        } finally {
          // A failure above is the one to read: a cleanup that fails after it is only noted.
          for (const tidy of [() => buggy.dispose(), () => trees.dispose(), () => sim.free()]) {
            try { tidy() } catch (error) { if (!failed) throw error; console.error(`[1044 saved spot] ${name}: cleanup after the failure also failed:`, error) }
          }
        }
      }
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('leans a fern away from a vehicle and lays it down under one without tearing it', () => {
    // The bug (the Alpine lead, 24 December 2026, from frames of a buggy parked in a grove): each
    // vertex a hull covered was pressed straight down, so a metre-tall fern at the buggy's edge was
    // cut in two and the fronds between hung as torn vertical ribbons. Held here on the real mesh:
    // as a hull passes beside and over a fern, no edge of it ends longer than it began, no vertex
    // ends further from the root or under the ground, and under the hull it is all below the floor.
    const reach = GROVE_FERN.reach, gap = 0.6, sink = 0.04
    const lean = standing(), at = { x: 0, y: 0, z: 0 }
    for (const level of ['near', 'mid'] as const) {
      const position = largeFern(7, level).getAttribute('position')
      const count = position.count
      const from = new Float32Array(count * 3), to = new Float32Array(count * 3)
      for (let i = 0; i < count; i++) from.set([position.getX(i), position.getY(i) + sink, position.getZ(i)], i * 3)
      const span = (p: Float32Array, a: number, b: number) => Math.hypot(p[a * 3] - p[b * 3], p[a * 3 + 1] - p[b * 3 + 1], p[a * 3 + 2] - p[b * 3 + 2])
      // Worst cases over the whole pass, asserted once: an expect a vertex would take minutes.
      let moved = 0, further = 0, sunk = 0, over = 0, longer = 0, broken = 0, touched = 0
      for (const lane of [-3.4, -2.2, -1.5, -0.7, 0, 1.1]) for (const heading of [0, 0.9]) for (let along = -4.5; along <= 4.5; along += 0.3) {
        const fx = Math.cos(heading), fz = Math.sin(heading), floor = 0.4
        const hull = { x: fx * along - fz * lane, y: floor + 0.5, z: fz * along + fx * lane, halfHeight: 0.5, fx, fz, halfLength: 1.9, halfWidth: 0.95 }
        plantLean(hull, 0, 0, 0, reach, gap, lean)
        const under = Math.abs(lane) < 0.5 && Math.abs(along) < 1.4
        // A hull out of reach leaves the fern exactly as placed.
        if (Math.abs(lane) > 3.3 && (lean.angle !== 0 || lean.keep !== 1)) touched++
        for (let i = 0; i < count; i++) {
          const x = from[i * 3], y = from[i * 3 + 1], z = from[i * 3 + 2]
          leanVertex(lean, x, y, z, at)
          to.set([at.x, at.y, at.z], i * 3)
          if (!Number.isFinite(at.x + at.y + at.z)) broken++
          further = Math.max(further, Math.hypot(at.x, at.y, at.z) - Math.hypot(x, y, z))
          sunk = Math.max(sunk, Math.min(y, 0) - at.y)
          if (under) over = Math.max(over, at.y - (floor - 0.05))
          if (Math.abs(at.x - x) + Math.abs(at.y - y) + Math.abs(at.z - z) > 0.02) moved++
        }
        // The mesh is plain triangles: every three vertices are one, and their sides its edges.
        for (let i = 0; i + 2 < count; i += 3) for (let e = 0; e < 3; e++) {
          const p = i + e, q = i + (e + 1) % 3
          longer = Math.max(longer, span(to, p, q) - span(from, p, q) * 1.001)
        }
      }
      expect(broken, `${level}: vertices that are not numbers`).toBe(0)
      expect(touched, `${level}: moved by a hull out of reach`).toBe(0)
      expect(further, `${level}: a vertex ends further from its root`).toBeLessThanOrEqual(1e-6)
      expect(sunk, `${level}: a vertex ends under the ground`).toBeLessThanOrEqual(1e-6)
      expect(over, `${level}: a vertex stands through the floor of the hull over it`).toBeLessThanOrEqual(1e-6)
      expect(longer, `${level}: an edge ends longer than it began`).toBeLessThanOrEqual(1e-6)
      // And it does give way: this is not held by a fern that never moves.
      expect(moved).toBeGreaterThan(count)
    }
  })
})
