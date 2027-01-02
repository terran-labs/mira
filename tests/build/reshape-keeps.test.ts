/**
 * A brush stroke keeps what stands on the ground it left alone (#542, src/world/terrain/groundTiles.ts).
 *
 * The bug this catches: a stroke that skips too much. A rock left hanging over a carved valley, a base
 * whose collider stayed where its ground was, a river still drawn along its old bed, or ground you fall
 * through because its collider was not made again. Whatever a system keeps, the world after a stroke must
 * be the world a player joining now would get, made from nothing.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { RAPIER, initPhysics } from '../../src/core/physics'
import { params } from '../../shared/params'
import { worldSpaceBases } from '../../shared/previewParams'
import { drain } from '../../src/core/sliced'
import { seaLevel, snapSeaLevel } from '../../src/world/seaLevel'
import { SpaceBaseSystem } from '../../src/world/architecture/SpaceBaseSystem'
import { PLANETS, applyPlanet } from '../../src/world/planets'
import { BenthicReef } from '../../src/world/terrain/BenthicReef'
import { LakeFloorScenery } from '../../src/world/terrain/LakeFloorScenery'
import { MarsRocks } from '../../src/world/terrain/MarsRocks'
import { Monument } from '../../src/world/terrain/MonumentSystem'
import { SpaceCrabs } from '../../src/world/terrain/SpaceCrabs'
import { SunkenStructures } from '../../src/world/terrain/SunkenStructureSystem'
import { DEFAULT_OUTCROP_RECIPES } from '../../src/world/terrain/outcropRecipes'
import { TerrainOutcroppings, type TerrainOutcropping } from '../../src/world/terrain/TerrainOutcroppings'
import { worldReefLayout } from '../../src/world/terrain/benthic'
import { Caverns } from '../../src/world/terrain/caves/Caverns'
import { createCaveRock } from '../../src/world/terrain/caves/rockMaterial'
import { adoptRealHoleState, realHoleState, serializeRealHoleState } from '../../src/world/terrain/caves/realHoles'
import { createTerrainColliders, reshapeAheadSteps, reshapeTerrainColliders } from '../../src/world/terrain/collider'
import type { TerrainData } from '../../src/world/terrain/generate'
import { GroundTiles, changedGround, movedThings, sameValue } from '../../src/world/terrain/groundTiles'
import type { PlayerPaths } from '../../src/world/terrain/playerPaths'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { SCULPT, type SculptStamp } from '../../src/world/terrain/sculpt'
import { createTerrainMaterial } from '../../src/world/terrain/material'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { buildSunkenLayout } from '../../src/world/terrain/sunkenStructures'
import { Trees } from '../../src/world/terrain/trees'
import { Volcanics } from '../../src/world/terrain/volcanics'
import { shapeOpenGround } from './homeGround'
import { sharedTerrain } from '../world/sharedTerrain'

const SEED = 373048
/** The planet with nothing shaped on it, held for as long as somebody plays there (ProceduralTerrain.keepMade). */
let made: TerrainData
/** The world after some strokes. `alone`: as somebody joining makes it, with an unshaped world of their own. */
const world = (sculpt: readonly SculptStamp[] = [], alone = false, paths?: PlayerPaths): TerrainData => {
  const base = sharedTerrain(SEED, currentTerrainSettings())
  const shaped = sculpt.length > 0 || !!paths
  if (!shaped) return shapeOpenGround(base)
  return shapeOpenGround(base, { sculpt, ...(paths ? { paths } : {}) }, alone ? undefined : made)
}

const digest = (a: ArrayLike<number>): number => {
  let h = 2166136261
  for (let i = 0; i < a.length; i++) h = Math.imul(h ^ Math.round(a[i] * 1000), 16777619)
  return h >>> 0
}
/** Everything drawn and everything solid, as text, in no order. */
function standing(scene: THREE.Scene, physics: RAPIER.World): string[] {
  const out: string[] = []
  scene.updateMatrixWorld(true)
  scene.traverse(o => {
    const m = o as THREE.InstancedMesh
    if (!m.isMesh || !m.geometry.getAttribute('position')) return
    const count = m.isInstancedMesh ? m.count : -1
    out.push(`mesh ${m.name} ${digest(m.geometry.getAttribute('position').array)} ${digest(m.matrixWorld.elements)} ${count} ${count > 0 ? digest(m.instanceMatrix.array.subarray(0, count * 16)) : ''}`)
  })
  return [...out, ...bodies(physics).keys()].sort()
}
/** The ground each cliff is shaded by, as text; a place in the table two of them share is no cliff's. */
function shaded(cliffs: TerrainOutcroppings): string[] {
  const items = (cliffs as unknown as { items: TerrainOutcropping[] }).items
  expect(new Set(items.map(it => it.ground!.x)).size, 'a place in the table each').toBe(items.length)
  return items.map(({ x, z, ground: g }) => [x, z, g!.y, g!.z, g!.w].map(v => v.toFixed(3)).join()).sort()
}
/** Every solid thing as text, with its handle. */
function bodies(physics: RAPIER.World): Map<string, number> {
  const out = new Map<string, number>()
  physics.forEachCollider(c => {
    const p = c.translation(), r = c.rotation(), as = `solid ${c.shapeType()} ${digest([p.x, p.y, p.z, r.x, r.y, r.z, r.w])} ${digest(c.vertices?.() ?? [])}`
    let nth = 0
    while (out.has(`${as} ${nth}`)) nth++
    out.set(`${as} ${nth}`, c.handle)
  })
  return out
}

interface Remade { rebuild(changed?: GroundTiles | null): unknown; dispose(): void }
type Make = (scene: THREE.Scene, physics: RAPIER.World, ground: HeightSampler) => Remade
const camera = new THREE.PerspectiveCamera()
/** How many bases a stroke has had shaped before their turn. */
let basesAhead = 0
const SYSTEMS: Record<string, Make> = {
  bases: (s, w, g) => new SpaceBaseSystem(s, w, g, camera),
  // As a stroke somebody watches has them: the old ones stand while the new are shaped, and those are only put in their place.
  'bases in view': (s, w, g) => {
    const bases = new SpaceBaseSystem(s, w, g, camera)
    return {
      rebuild: changed => {
        if (changed) {
          const stood = standing(s, w)
          drain(bases.planSteps(changed))
          expect(standing(s, w), 'the bases before the next ones stand').toEqual(stood)
          const inside = bases as unknown as { ahead: { of: Map<object, { shapes: Map<number, object> }> }; makingsOf(): object }
          const ready = [...inside.ahead.of.values()].map(m => m.shapes), afresh = vi.spyOn(inside, 'makingsOf')
          basesAhead += ready.length
          for (const shapes of ready) expect(shapes.size).toBeGreaterThan(2)
          bases.rebuild(changed)
          expect(afresh, 'a base worked out in the step that puts it up').not.toHaveBeenCalled()
          expect(ready.map(shapes => shapes.size), 'shapes nobody took').toEqual(ready.map(() => 0))
        } else bases.rebuild()
      },
      dispose: () => bases.dispose(),
    }
  },
  trees: (s, w, g) => new Trees(s, g, camera, w),
  // As a stroke somebody watches has them: the whole forest stands while the places of the next one's ferns are looked for.
  'trees in view': (s, w, g) => {
    const trees = new Trees(s, g, camera, w)
    return {
      rebuild: changed => {
        if (changed) {
          const stood = standing(s, w)
          drain(trees.planSteps())
          expect(standing(s, w), 'the forest before the next one stands').toEqual(stood)
        }
        trees.rebuild()
      },
      dispose: () => trees.dispose(),
    }
  },
  cliffs: (s, w, g) => { const rocks = new TerrainOutcroppings(s, w, g, camera, DEFAULT_OUTCROP_RECIPES); return { rebuild: changed => drain(rocks.rebuildSteps(changed)), dispose: () => rocks.dispose() } },
  rocks: (s, w, g) => new MarsRocks(s, w, g, camera),
  // As a stroke somebody watches has them: every rock is as solid as it was until the last step.
  'rocks in view': (s, w, g) => {
    const rocks = new MarsRocks(s, w, g, camera)
    return {
      rebuild: changed => {
        if (!changed) return rocks.rebuild()
        const solid = w.colliders.len(), steps = rocks.rebuildSteps(changed, true)
        while (!steps.next().done) expect(w.colliders.len(), 'rocks taken away before the next ones stand').toBe(solid)
      },
      dispose: () => rocks.dispose(),
    }
  },
  'lake floor': (s, w, g) => { const floor = new LakeFloorScenery(s, w, g, camera); return { rebuild: changed => { if (changed) drain(floor.planSteps()); floor.rebuild(undefined, changed) }, dispose: () => floor.dispose() } },
  water: (s, w, g) => new Volcanics(s, g, () => 1, () => 1, camera, undefined, w),
  caverns: (s, w, g) => {
    const look = createTerrainMaterial(), caverns = new Caverns(s, w, g, camera, look, createCaveRock(look))
    // A cavern whose ground moved is made again a few milliseconds a frame.
    const settle = () => { do caverns.update(0); while (caverns.remaking) }
    return { rebuild: changed => { settle(); caverns.rebuild(changed); settle() }, dispose: () => caverns.dispose() }
  },
}

beforeAll(async () => { await initPhysics() })

// Ids as planets.ts has them: an unknown one falls back to the first planet without a word.
describe.each(['alpine', 'ares', 'volcanic'])('a stroke on %s', planet => {
  let old: TerrainData
  const strokes: [string, SculptStamp[]][] = []
  beforeAll(() => {
    expect(PLANETS.some(p => p.id === planet)).toBe(true)
    // Fresh: the world a player starting one today gets, with its forest, and its base as main.ts asks for it.
    applyPlanet(planet, SEED, { fresh: true })
    params.set(worldSpaceBases.def.id, 2, 'preset')
    // At rest: a sea still gliding to the new world's level is higher in whichever world is looked at last.
    snapSeaLevel()
    old = made = world()
    const ground = new HeightSampler(old), cliffs = new TerrainOutcroppings(new THREE.Scene(), new RAPIER.World({ x: 0, y: -9.81, z: 0 }), ground, camera, DEFAULT_OUTCROP_RECIPES)
    cliffs.rebuild()
    const at = (p: { x: number; z: number }, a: number): SculptStamp => ({ t: a > 0 ? SCULPT.raise : SCULPT.carve, x: p.x, z: p.z, r: 18, a: Math.abs(a) })
    // Along the ground the base's ramps and footings read: one that kept its old shape would be left standing on air.
    const bases = new SpaceBaseSystem(new THREE.Scene(), new RAPIER.World({ x: 0, y: -9.81, z: 0 }), ground, camera)
    bases.rebuild()
    const read = (bases as unknown as { entries: { footing: number[] }[] }).entries[0].footing, rows = read.length / 3
    const feet = Array.from({ length: 14 }, (_, i) => 3 * Math.floor(rows * i / 14)).map(i => at({ x: read[i], z: read[i + 1] }, -4))
    // A cliff, and a meadow knob with its own shell and scree (#1033).
    const rock = cliffs.obstacles()[0], knob = (cliffs as unknown as { items: TerrainOutcropping[] }).items.find(it => it.variant)
    expect(!!knob, 'a knob to dig at').toBe(planet === 'alpine')
    const river = old.lava.rivers[0]?.points[4]
    const spawn = old.layout.spawns[0]
    strokes.push(['in the open', [at({ x: spawn.x + 90, z: spawn.z + 60 }, 4)]])
    const cavern = old.caverns?.[0], cave = old.caves?.[0]
    const busy = [cavern && at({ x: cavern.centreX + cavern.clearRadius * 0.5, z: cavern.centreZ }, 2), cave && at({ x: cave.x + 20, z: cave.z }, 2), rock && at(rock, 5), knob && at(knob, -5), ...feet, river && at(river, 3)].filter(s => !!s)
    if (busy.length) strokes.push(['on rock, base, river and caves', busy])
  })

  it.each([0, 1])('leaves the world a newcomer would find (stroke %i)', which => {
    if (!strokes[which]) return
    basesAhead = 0
    const next = world(strokes[which][1]), theirs = world(strokes[which][1], true), changed = changedGround(old, next)
    expect(changed, 'the same world').not.toBeNull()
    expect(changed!.empty, 'the stroke moved ground').toBe(false)
    const freshStanding = new Map<string, string[]>()
    for (const [name, make] of Object.entries(SYSTEMS)) {
      const build = (data: TerrainData) => {
        const scene = new THREE.Scene(), physics = new RAPIER.World({ x: 0, y: -9.81, z: 0 }), ground = new HeightSampler(data)
        const system = make(scene, physics, ground)
        system.rebuild()
        return { scene, physics, ground, system, done: () => { system.dispose(); physics.free() } }
      }
      const baseKey = name.replace(/ in view$/, '')
      const shaped = build(old)
      let expected = freshStanding.get(baseKey)
      if (!expected) {
        const fresh = build(theirs)
        expected = standing(fresh.scene, fresh.physics)
        freshStanding.set(baseKey, expected)
        fresh.done()
      }
      const stood = bodies(shaped.physics)
      // What a stroke throws away waits to be freed until its replacement has drawn (core/retire.ts): freed
      // at once, the program it shares goes too, and the renderer builds it again while somebody is playing.
      const freed: string[] = []
      shaped.scene.traverse(o => { if ((o as THREE.Mesh).isMesh) (o as unknown as THREE.EventDispatcher<{ dispose: object }>).addEventListener('dispose', () => freed.push(o.name)) })
      shaped.ground.data = next
      shaped.system.rebuild(changed)
      expect(freed, `${name} frees nothing during a stroke`).toEqual([])
      // A vehicle parked on a deck or against a rock must not feel a stroke made somewhere else.
      if (which === 0) {
        const stands = bodies(shaped.physics), remade = [...stood].filter(([as, handle]) => stands.has(as) && stands.get(as) !== handle)
        expect(remade, `${name} keeps its bodies`).toEqual([])
      }
      expect(standing(shaped.scene, shaped.physics), `${name}, ${strokes[which][0]}`).toEqual(expected)
      shaped.done()
    }
    if (which === 1) expect(basesAhead, 'bases with a foot in the stroke').toBeGreaterThan(0)
  })

  it.runIf(planet === 'alpine')('shades every cliff by the ground it now stands on, in a world opened already shaped', () => {
    const ground = new HeightSampler(old), scene = () => new THREE.Scene(), solid = () => new RAPIER.World({ x: 0, y: -9.81, z: 0 })
    const cliffsOf = (sampler: HeightSampler) => { const c = new TerrainOutcroppings(scene(), solid(), sampler, camera, DEFAULT_OUTCROP_RECIPES); c.rebuild(); return c }
    const unedited = cliffsOf(ground)
    const sites = (unedited as unknown as { items: TerrainOutcropping[] }).items
    // A late arrival chooses the same herd home even when a road has taken one of the cliffs.
    const clearance = (rocks: Pick<TerrainOutcroppings, 'drawnOver' | 'rockOver'>) =>
      sites.map(({ x, z }) => [rocks.drawnOver(x, z, 1), rocks.rockOver(x, z, 1)])
    const before = clearance(unedited)
    const obstacles = unedited.obstacles().map(({ x, z, radius }) => ({ x, z, radius }))
    // The cliffs with the most sky round them: no base or cave holds the ground there.
    const spawn = old.layout.spawns[0], [near, other] = [...sites].filter(it => Math.hypot(it.x - spawn.x, it.z - spawn.z) > 250).sort((a, b) => a.radius - b.radius)
    const lift = (it: TerrainOutcropping, a: number): SculptStamp => ({ t: SCULPT.raise, x: it.x, z: it.z, r: 30, a })
    // Opened shaped, stroked at a cliff, a cliff taken by a road, then both undone, one at a time.
    const road: PlayerPaths = { v: 1, r: [[other.x - 60, other.z, other.x, other.z, other.x + 60, other.z]], s: [] }
    const first = [lift(sites[0], 3)], steps: [string, SculptStamp[], PlayerPaths?][] = [
      ['a stroke at a cliff', [...first, lift(near, 6)]], ['a road through a cliff', [...first, lift(near, 6)], road],
      ['the road taken back', [...first, lift(near, 6)]], ['the stroke taken back', first],
    ]
    let now = world(first)
    ground.data = now
    const mine = cliffsOf(ground), count: number[] = []
    for (const [what, sculpt, paths] of steps) {
      const next = world(sculpt, false, paths), changed = changedGround(now, next)
      expect(changed!.empty, what).toBe(false)
      ground.data = now = next
      drain(mine.rebuildSteps(changed))
      expect(mine.original?.obstacles, what).toEqual(obstacles)
      expect(clearance(mine.original!), what).toEqual(before)
      const has = shaded(mine)
      count.push(has.length)
      expect(has, what).toEqual(shaded(cliffsOf(new HeightSampler(world(sculpt, true, paths)))))
    }
    expect(count[1], 'the road took a cliff').toBeLessThan(count[0])
    expect(count[2]).toBe(count[0])
  }, 60_000)

  it('leaves solid ground everywhere, and the untouched ground its own bodies', () => {
    const next = world(strokes[0][1])
    const shaped = new RAPIER.World({ x: 0, y: -9.81, z: 0 }), fresh = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
    const before = createTerrainColliders(shaped, old, 40, -60)
    const after = reshapeTerrainColliders(shaped, before, next, 40, -60)
    createTerrainColliders(fresh, next, 40, -60)
    expect(shaped.colliders.len()).toBe(fresh.colliders.len())
    if (before.length > 1) expect(after.filter(c => before.includes(c)).length).toBeGreaterThan(before.length - 12)
    shaped.step(); fresh.step()
    const stamp = strokes[0][1][0]
    let holes = 0
    for (let i = 0; i < 1500; i++) {
      // Every third ray falls in the stroke itself.
      const near = i % 3 === 0, a = i * 2.399963, r = near ? Math.sqrt(i / 1500) * 24 : Math.sqrt(i / 1500) * 1000
      const ray = new RAPIER.Ray({ x: (near ? stamp.x : 0) + Math.cos(a) * r, y: 900, z: (near ? stamp.z : 0) + Math.sin(a) * r }, { x: 0, y: -1, z: 0 })
      const one = shaped.castRay(ray, 2000, true)?.timeOfImpact, two = fresh.castRay(ray, 2000, true)?.timeOfImpact
      // A cave mouth is a hole in the ground, and is one in both worlds.
      if (two === undefined) { holes++; expect(one).toBeUndefined() } else expect(one).toBeCloseTo(two, 4)
    }
    expect(holes).toBeLessThan(15)
    shaped.free(); fresh.free()
  })

  /** Every chunk of the ground driven on, as text: where it lies and its shape. */
  const chunks = (physics: RAPIER.World): string[] => {
    const out: string[] = []
    physics.forEachCollider(c => {
      const at = c.translation()
      out.push(`${c.shapeType()} ${at.x} ${at.z} ${digest(c.vertices() ?? [])} ${digest(c.indices() ?? [])} ${digest(c.heightfieldHeights() ?? [])}`)
    })
    return out.sort()
  }

  // The bug this catches (#1582): the picture stops for the working out of every chunk, in the step that swaps the ground.
  it('looks over the ground to be driven on a little at a time, and has only the swap left to do', () => {
    const next = world(strokes[0][1]), heights = next.heights
    const shaped = new RAPIER.World({ x: 0, y: -9.81, z: 0 }), before = createTerrainColliders(shaped, old, 40, -60)
    // Without a cave the ground is one height field, and there is nothing to look over.
    if (before.length === 1) { expect([...reshapeAheadSteps(before, next)]).toEqual([]); return shaped.free() }
    const stood = chunks(shaped)
    let reads = 0
    next.heights = new Proxy(heights, { get: (of, key) => { reads++; const v = Reflect.get(of, key, of) as unknown; return typeof v === 'function' ? (v.bind(of) as unknown) : v } })
    const steps: number[] = [], job = reshapeAheadSteps(before, next)
    for (let done = false; !done; reads = 0) { done = job.next().done!; steps.push(reads) }
    const all = steps.reduce((a, b) => a + b), most = Math.max(...steps)
    expect(chunks(shaped), 'the ground before the next one stands').toEqual(stood)
    // The game gives the ground its cave openings once more as it puts it down.
    adoptRealHoleState(next, serializeRealHoleState(realHoleState(next)!))
    reshapeTerrainColliders(shaped, before, next, 40, -60)
    console.info(`${planet} read the ground ${all} times ahead, at most ${most} in one of ${steps.length} steps, and ${reads} times in the swap`)
    expect(most, 'read of the ground in one step').toBeLessThan(all / 8)
    expect(reads, 'read of the ground in the swap').toBeLessThan(all / 8)
    // What was worked out ahead leaves the same ground as making all of it from nothing.
    next.heights = heights
    const fresh = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
    createTerrainColliders(fresh, next, 40, -60)
    expect(chunks(shaped)).toEqual(chunks(fresh))
    shaped.free(); fresh.free()
  })

  it('never keeps a chunk for looking like one that has gone since', () => {
    const next = world(strokes[0][1]), other = world(strokes[1][1])
    const shaped = new RAPIER.World({ x: 0, y: -9.81, z: 0 }), fresh = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
    const before = createTerrainColliders(shaped, old, 40, -60)
    // Left half way by the stroke that overtakes it, and then looked over against ground that is gone when its turn comes.
    reshapeAheadSteps(before, next).next()
    drain(reshapeAheadSteps(before, next))
    const between = reshapeTerrainColliders(shaped, before, other, 40, -60)
    reshapeTerrainColliders(shaped, between, next, 40, -60)
    createTerrainColliders(fresh, next, 40, -60)
    expect(chunks(shaped)).toEqual(chunks(fresh))
    shaped.free(); fresh.free()
  })
})

describe('a stroke by the sea', () => {
  const BY_THE_SEA: Record<string, Make> = {
    landmarks: (s, w, g) => new Monument(s, w, g, camera),
    wrecks: (s, w, g) => new SunkenStructures(s, w, g, camera),
    reef: (s, w, g) => new BenthicReef(s, w, g, camera),
  }
  /** What is drawn, with how it is coloured and lit: soil creeps up a landmark's stone from the ground at its foot. */
  const look = (scene: THREE.Scene): string[] => {
    const out: string[] = []
    scene.traverse(o => {
      const m = o as THREE.InstancedMesh
      if (m.isMesh) out.push(`${m.name} ${['color', 'normal', 'surf'].map(a => digest(m.geometry.getAttribute(a)?.array ?? [])).join()} ${digest(m.instanceColor?.array ?? [])}`)
    })
    return out.sort()
  }
  let old: TerrainData
  const strokes: Record<string, SculptStamp> = {}
  beforeAll(() => {
    applyPlanet('archipelago', SEED, { fresh: true })
    snapSeaLevel()
    old = made = world()
    const { monument, architectures = [] } = old, wrecks = buildSunkenLayout(old, seaLevel()), rocks = worldReefLayout(old, seaLevel()).colliders
    expect([!!monument, architectures.length > 0, wrecks.length > 0, rocks.length > 0], 'a landmark, an arcade, a wreck and a reef').toEqual([true, true, true, true])
    const at = (p: { x: number; z: number }, a: number): SculptStamp => ({ t: a > 0 ? SCULPT.raise : SCULPT.carve, x: p.x, z: p.z, r: 18, a: Math.abs(a) })
    const ground = new HeightSampler(old), all = [monument!, ...architectures, ...wrecks, ...rocks]
    const away = Array.from({ length: 1600 }, (_, i) => ({ x: (i % 40) * 50 - 975, z: Math.floor(i / 40) * 50 - 975 }))
      .find(p => ground.heightAt(p.x, p.z) > seaLevel() + 4 && all.every(o => Math.hypot(o.x - p.x, o.z - p.z) > 110))
    expect(away, 'dry ground with none of them near').toBeDefined()
    strokes['away from all of them'] = at(away!, 4)
    // The ground right under a landmark is held (heldGround.ts): a stroke reaches its foot from beside it.
    strokes['at the landmark'] = at({ x: monument!.x + monument!.radius + 6, z: monument!.z }, 5)
    strokes['at a wreck'] = at(wrecks[0], 2)
    strokes['in the reef'] = at(rocks[0], 2)
  })

  // Which of them is made again: none for a stroke nowhere near, or the picture stops at every stroke of the brush for things that are the same.
  it.each([['away from all of them', []], ['at the landmark', ['landmarks']], ['at a wreck', ['wrecks']], ['in the reef', ['reef']]] as const)('leaves what a newcomer would find: %s', (where, touched) => {
    const next = world([strokes[where]]), theirs = world([strokes[where]], true), changed = changedGround(old, next)
    expect(changed!.empty).toBe(false)
    const again: string[] = []
    for (const [name, make] of Object.entries(BY_THE_SEA)) {
      const build = (data: TerrainData) => {
        const scene = new THREE.Scene(), physics = new RAPIER.World({ x: 0, y: -9.81, z: 0 }), ground = new HeightSampler(data), system = make(scene, physics, ground)
        system.rebuild()
        return { scene, physics, ground, system, done: () => { system.dispose(); physics.free() } }
      }
      const meshes = (scene: THREE.Scene) => { const out: string[] = []; scene.traverse(o => { if ((o as THREE.Mesh).isMesh) out.push(o.uuid) }); return out }
      const shaped = build(old), fresh = build(theirs), stood = meshes(shaped.scene)
      const beforeStanding = standing(shaped.scene, shaped.physics), beforeLook = look(shaped.scene)
      expect(stood.length, name).toBeGreaterThan(0)
      shaped.ground.data = next
      shaped.system.rebuild(changed)
      expect(standing(shaped.scene, shaped.physics), `${name}, ${where}`).toEqual(standing(fresh.scene, fresh.physics))
      expect(look(shaped.scene), `${name}, ${where}: colours`).toEqual(look(fresh.scene))
      if (meshes(shaped.scene).join() !== stood.join()) again.push(name)
      // The next stroke is judged from this one: taken back, everything is as it was.
      shaped.ground.data = old
      shaped.system.rebuild(changedGround(next, old))
      expect(standing(shaped.scene, shaped.physics), `${name}, ${where}, taken back`).toEqual(beforeStanding)
      expect(look(shaped.scene), `${name}, ${where}, taken back: colours`).toEqual(beforeLook)
      shaped.done(); fresh.done()
    }
    expect(again).toEqual(expect.arrayContaining([...touched]))
    if (!touched.length) expect(again).toEqual([])
  }, 60_000)

  it('lets a crab go on with what it was doing, unless the stroke moved its beach (#1508)', () => {
    let data = old, sameWorld = true, tell = () => {}
    const on = (at: () => TerrainData) => new SpaceCrabs({ scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera() } as never, {
      get data() { return at() }, heightAt: (x, z) => new HeightSampler(at()).heightAt(x, z), onRegenerate: told => { tell = told; return () => {} }, regeneratedByReshape: () => sameWorld,
    }, { fillVehicles: () => {} })
    const crabs = on(() => data), homes = (c: SpaceCrabs) => c.crabs.map(a => [a.homeX, a.homeZ, a.colony, a.member, a.scale, a.seed])
    const first = [...crabs.crabs], ground = new HeightSampler(old)
    expect(first.length).toBeGreaterThan(4)
    for (const c of first) c.burrowProgress = 1
    const far = Array.from({ length: 1600 }, (_, i) => ({ x: (i % 40) * 50 - 975, z: Math.floor(i / 40) * 50 - 975 }))
      .find(p => ground.heightAt(p.x, p.z) > seaLevel() + 6 && first.every(c => Math.hypot(c.homeX - p.x, c.homeZ - p.z) > 200))!
    const inland: SculptStamp = { t: SCULPT.raise, ...far, r: 18, a: 4 }, low = first.filter(c => c.member === 0).sort((a, b) => a.y - b.y)[0]
    // So low a rise that the crabs still live there, a little higher.
    const beach: SculptStamp = { t: SCULPT.raise, x: low.homeX, z: low.homeZ, r: 18, a: 0.4 }
    data = world([inland]); tell()
    expect(crabs.crabs.length).toBe(first.length)
    expect(crabs.crabs.every((c, i) => c === first[i] && c.burrowProgress === 1), 'a stroke inland').toBe(true)

    data = world([inland, beach]); tell()
    const theirs = world([inland, beach], true), newcomer = on(() => theirs)
    expect(homes(crabs), 'a stroke on a beach').toEqual(homes(newcomer))
    expect(crabs.crabs.map(c => c.seed), 'the beach still has its crabs').toContain(low.seed)
    expect(crabs.crabs).not.toContain(low)
    const stayed = crabs.crabs.filter(c => first.includes(c))
    expect(stayed.length).toBeGreaterThan(first.length / 2)
    expect(crabs.crabs.every(c => c.burrowProgress === (stayed.includes(c) ? 1 : 0))).toBe(true)

    sameWorld = false
    data = old; crabs.rebuild()
    expect(crabs.crabs.some(c => first.includes(c)), 'another world').toBe(false)
    crabs.dispose(); newcomer.dispose()
  }, 60_000)
})

describe('what a stroke changed', () => {
  it('is asked for round the edge of the world', () => {
    const tiles = new GroundTiles(2048)
    tiles.mark(-1020, 1020)
    expect(tiles.touches(1010, -1010, 40)).toBe(true)
    expect(tiles.touches(0, 0, 200)).toBe(false)
    expect(tiles.touches(0, 0, 5000)).toBe(true)
    expect(tiles.touches(Number.NaN, 0, 10)).toBe(true)
    const beside = new GroundTiles(2048)
    beside.mark(1020, 1020)
    expect(tiles.meets(beside)).toBe(true)
  })

  it('covers all the ground within reach of a place, also across the corner of its tile', () => {
    for (const [x, z, reach] of [[30, 30, 6], [1, 31, 5], [-1022, 1021, 9], [16, 16, 40], [5, 5, 0]]) {
      const tiles = new GroundTiles(2048)
      tiles.cover(x, z, reach)
      for (let a = 0; a < 6.3; a += 0.1) for (const r of [0, 0.5, 0.99]) expect(tiles.has(x + Math.cos(a) * reach * r, z + Math.sin(a) * reach * r), `${x}, ${z}, ${reach}`).toBe(true)
      expect(tiles.has(x + reach + 70, z)).toBe(false)
    }
  })

  it('counts a thing moved, added or taken away, wherever it is in the list', () => {
    const old = [0, 1, 0, 5, 500, 1, 500, 5], next = [500, 1, 500, 5, 0, 1, 0, 6, -500, 0, 0, 1]
    const moved = movedThings(old, next, 4, 2048)
    expect(moved.has(0, 0)).toBe(true)
    expect(moved.has(-500, 0)).toBe(true)
    expect(moved.has(500, 500)).toBe(false)
  })

  it('compares plans all the way down', () => {
    expect(sameValue({ a: [1, { b: new Float32Array([1, 2]) }] }, { a: [1, { b: new Float32Array([1, 2]) }] })).toBe(true)
    expect(sameValue({ a: [1, { b: new Float32Array([1, 2]) }] }, { a: [1, { b: new Float32Array([1, 3]) }] })).toBe(false)
    expect(sameValue({ a: 1, note: 2 }, { a: 1 })).toBe(false)
    expect(sameValue({ a: 1, note: 2 }, { a: 1 }, true)).toBe(true)
    expect(sameValue({ a: 1 }, { a: 1, more: 2 }, true)).toBe(false)
  })
})

it('still knows the stone that hangs in a cave a stroke never touched, for the glow worms beside it', () => {
  applyPlanet('alpine', SEED, { fresh: true })
  snapSeaLevel()
  const old = made = world(), cave = old.caverns![0], ground = new HeightSampler(old), look = createTerrainMaterial()
  const caverns = new Caverns(new THREE.Scene(), new RAPIER.World({ x: 0, y: -9.81, z: 0 }), ground, camera, look, createCaveRock(look))
  try {
    caverns.update(0)
    caverns.syncColliders(cave.centreX, cave.centreZ)
    const roots = caverns.hangingRoots(cave)
    expect(roots, 'a roof built close by').toBeDefined()
    const far = cave.centreX > 0 ? cave.centreX - 1000 : cave.centreX + 1000
    ground.data = world([{ t: SCULPT.raise, x: far, z: cave.centreZ, r: 18, a: 4 }])
    caverns.rebuild(changedGround(old, ground.data))
    // The new ground has caves of its own making, at the same places.
    const now = ground.data.caverns!.find(c => c.centreX === cave.centreX && c.centreZ === cave.centreZ)!
    expect(now).not.toBe(cave)
    expect(caverns.hangingRoots(now)).toEqual(roots)
  } finally { caverns.dispose() }
}, 60_000)
