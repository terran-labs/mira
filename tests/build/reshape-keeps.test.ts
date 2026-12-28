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
import { snapSeaLevel } from '../../src/world/seaLevel'
import { SpaceBaseSystem } from '../../src/world/architecture/SpaceBaseSystem'
import { PLANETS, applyPlanet } from '../../src/world/planets'
import { LakeFloorScenery } from '../../src/world/terrain/LakeFloorScenery'
import { MarsRocks } from '../../src/world/terrain/MarsRocks'
import { DEFAULT_OUTCROP_RECIPES } from '../../src/world/terrain/outcropRecipes'
import { TerrainOutcroppings, type TerrainOutcropping } from '../../src/world/terrain/TerrainOutcroppings'
import { Caverns } from '../../src/world/terrain/caves/Caverns'
import { createCaveRock } from '../../src/world/terrain/caves/rockMaterial'
import { applyRealHoleOpenings } from '../../src/world/terrain/caves/realHoles'
import { createTerrainColliders, reshapeTerrainColliders } from '../../src/world/terrain/collider'
import { generateTerrain, type TerrainData } from '../../src/world/terrain/generate'
import { GroundTiles, changedGround, movedThings, sameValue } from '../../src/world/terrain/groundTiles'
import type { PlayerPaths } from '../../src/world/terrain/playerPaths'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { SCULPT, type SculptStamp } from '../../src/world/terrain/sculpt'
import { createTerrainMaterial } from '../../src/world/terrain/material'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { Trees } from '../../src/world/terrain/trees'
import { Volcanics } from '../../src/world/terrain/volcanics'

const SEED = 373048
/** The planet with nothing shaped on it, held for as long as somebody plays there (ProceduralTerrain.keepMade). */
let made: TerrainData
/** The world after some strokes. `alone`: as somebody joining makes it, with an unshaped world of their own. */
const world = (sculpt: readonly SculptStamp[] = [], alone = false, paths?: PlayerPaths): TerrainData => {
  const shaped = sculpt.length > 0 || !!paths
  const data = generateTerrain(SEED, currentTerrainSettings(), shaped ? { sculpt, ...(paths ? { paths } : {}), made: alone } : undefined)
  for (const d of data.made ? [data, data.made] : [data]) { sealSeam(d); applyRealHoleOpenings(d) }
  if (shaped && !alone) data.made = made
  return data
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
    for (const [name, make] of Object.entries(SYSTEMS)) {
      const build = (data: TerrainData) => {
        const scene = new THREE.Scene(), physics = new RAPIER.World({ x: 0, y: -9.81, z: 0 }), ground = new HeightSampler(data)
        const system = make(scene, physics, ground)
        system.rebuild()
        return { scene, physics, ground, system, done: () => { system.dispose(); physics.free() } }
      }
      const shaped = build(old), fresh = build(theirs)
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
      expect(standing(shaped.scene, shaped.physics), `${name}, ${strokes[which][0]}`).toEqual(standing(fresh.scene, fresh.physics))
      shaped.done(); fresh.done()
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
