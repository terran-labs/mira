/**
 * What a brush stroke leaves of the Desert's lizards, their rock and the paddle plants (#542, #1462).
 *
 * The bugs this catches: a hollow dug anywhere sends both families to other ponds and builds their skins again in view;
 * a rock that stays drawn can be driven through, or one that went is still driven into; one plant dug up deals every
 * other a new place; a court goes on in the middle of a plaza somebody built on it.
 */
import * as T from 'three/webgpu'
import { beforeAll, expect, it } from 'vitest'
import { worldLavaAltitude } from '../../shared/params'
import { wrapCoord, wrapDistance } from '../../shared/wrap'
import type { Game } from '../../src/core/Game'
import { initPhysics } from '../../src/core/physics'
import { createCast, reshapeCast, type CastHandle } from '../../src/world/creatures/cast'
import { LIZARDS } from '../../src/world/creatures/drylandFauna/lizards'
import { along, type Fan, type Slide } from '../../src/world/creatures/drylandFauna/lizards/grove'
import { world as placeOf, type Site } from '../../src/world/creatures/drylandFauna/lizards/habitat'
import { slabObstacles } from '../../src/world/creatures/drylandFauna/lizards/slab'
import { Keepsakes } from '../../src/world/creatures/keepsakes'
import type { WorldFaunaContext } from '../../src/world/creatures/worldFauna'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { faunaGround } from '../../src/world/terrain/faunaGround'
import { forestOccupancy } from '../../src/world/terrain/forest'
import { generateTerrain, type GenerateOptions, type TerrainData } from '../../src/world/terrain/generate'
import { changedGround, NotingSampler } from '../../src/world/terrain/groundTiles'
import { lavaSurfaceAt } from '../../src/world/terrain/lava'
import { builtOn, makesRoom } from '../../src/world/terrain/madeGround'
import { sealSeam } from '../../src/world/terrain/sampler'
import { paddleClearings } from '../../src/world/terrain/sceneryFootprints'
import { SCULPT } from '../../src/world/terrain/sculpt'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { harness } from '../vehicles2/harness'

beforeAll(async () => { await initPhysics() })

type Spot = { x: number; z: number }
interface Life { groups: { site: Site; games: { allOut(cycle: number): boolean } }[]; fans: Fan[]; slides: Map<Site, Slide> }
const SEED = 558900
const at = (p: Spot) => `${p.x.toFixed(2)},${p.z.toFixed(2)}`

/** A Desert, its lizards and one brush. */
function desert(game: object = {}) {
  applyPlanet('desert', SEED, { nameSeed: 1, resetWorld: true, fresh: true })
  snapSeaLevel()
  const settings = currentTerrainSettings(), plain = generateTerrain(SEED, settings), sea = worldLavaAltitude.value, { size } = plain
  sealSeam(plain)
  const { world } = harness(9.81, false), scene = new T.Scene(), keep = new Keepsakes(), ground = new NotingSampler(plain)
  let springs: string[] = []
  const context = (top = scene): WorldFaunaContext => {
    const { data } = ground, forest = forestOccupancy(data), own = top === scene
    return {
      data, sampler: ground, ...faunaGround(ground, sea),
      game: { scene: top, camera: new T.PerspectiveCamera(), isPaused: false, ...(own && { world }), ...(own && game) } as unknown as Game,
      clear: (x, z, r) => { ground.note(x, z); return !forest.overlaps(x, z, r) && !builtOn(data, x, z, r) },
      liquidHeightAt: (x, z) => { ground.note(x, z); return lavaSurfaceAt(data.lava, wrapCoord(x, size), wrapCoord(z, size), sea) },
      ...(own && { desertSprings: sites => { const mine = springs = sites.map(at); return () => { if (springs === mine) springs = [] } } }),
    }
  }
  let cast: CastHandle = createCast(context(), [LIZARDS], keep)!
  const lived = (of = scene): Life => of.getObjectByName('Desert Lizards')!.userData.fauna
  return {
    plain, size, scene, ground, lived, world,
    get member() { return cast.living[0].member },
    get springs() { return springs },
    /** The world with these strokes on it, and nothing else: none puts it back as it was made. */
    shape(...strokes: { t: number; place: Spot; r: number; a: number }[]) {
      this.make(strokes.length ? { sculpt: strokes.map(({ t, place, r, a }) => ({ t, x: wrapCoord(place.x, size), z: wrapCoord(place.z, size), r, a })) } : undefined)
    },
    make(work?: GenerateOptions) {
      const old = ground.data
      let data: TerrainData
      if (work) {
        data = generateTerrain(SEED, settings, work)
        sealSeam(data)
        data.made = plain
      } else data = structuredClone(plain)
      ground.data = data
      const moved = changedGround(old, data)!
      cast = reshapeCast(cast, context(), asked => !moved.meets(asked), keep)!
    },
    /** What somebody who joins now finds. */
    joined() {
      const other = new T.Scene(), theirs = createCast(context(other), [LIZARDS])!
      try { return told(lived(other)) } finally { theirs.dispose() }
    },
    stop() { cast.dispose(); keep.dispose(); world.free() },
  }
}

/** Who lives where, who rides, and every plant. */
const told = ({ groups, fans, slides }: Life) => ({
  homes: groups.map(({ site }) => ({ slot: site.slot, at: at(site), rides: slides.has(site) })),
  fans: fans.map(at).sort(),
})
const rocks = (data: TerrainData) => (slabObstacles(data) ?? []).filter(o => o.deck).map(at)

it('leaves both families, their rock and every plant a stroke does not touch as they are', () => {
  const here = desert()
  try {
    const { size, scene, world } = here, first = told(here.lived()), { member } = here, { groups, fans, slides } = here.lived()
    expect(first.homes.length).toBe(2)
    expect(first.homes.some(home => home.rides)).toBe(true)
    expect(rocks(here.plain)).toEqual(first.homes.map(home => home.at))
    const solid = () => { const out: number[] = []; world.forEachCollider(c => { out.push(c.handle) }); return out }, stones = solid()
    expect(stones.length).toBeGreaterThan(0)
    const paint = () => { const out = new Set<unknown>(); scene.traverse(m => { if (m instanceof T.Mesh) out.add(m.material) }); return out }, worn = paint()
    const bodies = () => { const out = new Set<unknown>(); scene.traverse(m => { if (m instanceof T.SkinnedMesh && m.name !== 'Wildlife warm-up') out.add(m.geometry) }); return out }, sculpted = bodies()
    expect(sculpted.size).toBeGreaterThan(0)

    // A hill, as far from all of them as this world allows.
    const spots = Array.from({ length: 200 }, (_, i) => ({ x: size * (i / 200 - .5), z: size * (((i * 73) % 200) / 200 - .5) }))
    const room = (p: Spot) => Math.min(...[...groups.map(g => g.site), ...fans].map(s => wrapDistance(s.x, s.z, p.x, p.z, size)))
    const hill = spots.reduce((a, b) => (room(b) > room(a) ? b : a))
    expect(room(hill)).toBeGreaterThan(60)
    here.shape({ t: SCULPT.raise, place: hill, r: 24, a: 6 })
    expect(here.member).toBe(member)
    expect(told(here.lived())).toEqual(first)
    // The same stone, known to the new ground: whoever steers round it or drives on it finds it there.
    expect(rocks(here.ground.data)).toEqual(first.homes.map(home => home.at))
    expect(solid()).toEqual(stones)
    for (const { site } of groups) expect(paddleClearings(here.ground.data)!.overlaps(site.x, site.z, .1)).toBe(true)

    // One plant out on the sand is dug up. It alone is gone, with the room it kept.
    const lone = fans.find(f => groups.every(({ site }) => wrapDistance(f.x, f.z, site.x, site.z, size) > 85))!
    here.shape({ t: SCULPT.carve, place: lone, r: 5, a: 4 })
    expect(here.member).toBe(member)
    expect(told(here.lived())).toEqual({ homes: first.homes, fans: first.fans.filter(f => f !== at(lone)) })
    expect([...here.springs].sort()).toEqual(told(here.lived()).fans)
    expect(paddleClearings(here.ground.data)!.overlaps(lone.x, lone.z, .1)).toBe(false)
    expect(here.joined()).toEqual(told(here.lived()))

    // The slope they ride is dug: nobody rides, and neither family lives any other way for it.
    const [home, slide] = [...slides][0], other = groups.find(g => g.site !== home)!.games
    const mid = along(slide.foot, slide.uphill, slide.length / 2)
    here.shape({ t: SCULPT.carve, place: placeOf(home, mid.u, mid.v), r: 5, a: 3 })
    let now = told(here.lived())
    expect(now.homes).toEqual(first.homes.map(h => h.at === at(home) ? { ...h, rides: false } : h))
    expect(here.joined()).toEqual(now)
    const same = here.lived().groups.find(({ site }) => site.slot !== home.slot)!.games
    for (let cycle = 0; cycle < 16; cycle++) expect(same.allOut(cycle)).toBe(other.allOut(cycle))
    for (const skin of paint()) expect(worn.has(skin)).toBe(true)
    for (const body of bodies()) expect(sculpted.has(body)).toBe(true)

    // The ground under a court is dug: rock, solids and family go together, and the other family never notices.
    here.shape({ t: SCULPT.carve, place: home, r: 12, a: 5 })
    now = told(here.lived())
    const was = at(home), stayed = first.homes.filter(h => h.at !== was)
    expect(now.homes).toEqual(expect.arrayContaining(stayed))
    expect(now.homes.map(h => h.at)).not.toContain(was)
    expect(rocks(here.ground.data)).toEqual(now.homes.map(h => h.at))
    const standing: number[] = []
    world.forEachCollider(c => { const p = c.translation(); standing.push(Math.min(...here.lived().groups.map(({ site }) => Math.hypot(site.x - p.x, site.z - p.z)))) })
    expect(standing.length).toBeGreaterThan(0)
    expect(Math.max(...standing)).toBeLessThan(.01)
    expect(here.joined()).toEqual(now)
    for (const skin of paint()) expect(worn.has(skin)).toBe(true)
    for (const body of bodies()) expect(sculpted.has(body)).toBe(true)

    // Put back, everybody is home.
    here.shape()
    expect(told(here.lived())).toEqual(first)
    expect(solid().length).toBe(stones.length)
  } finally { here.stop() }
}, 120_000)

it('publishes no rock for a court that has not come in yet, and then on the ground as it is', () => {
  const pending: (() => void)[] = []
  const here = desert({ worldInView: true, backend: 'webgpu', renderer: { backend: {} }, warmHiddenMeshes: (_: unknown, ready: () => void) => { pending.push(ready); return () => {} } })
  try {
    const { member } = here, { groups, fans } = here.lived()
    member.update(.01)
    member.update(.02)
    expect(pending.length).toBe(1)
    here.shape({ t: SCULPT.raise, place: fans.find(f => groups.every(({ site }) => wrapDistance(f.x, f.z, site.x, site.z, here.size) > 85))!, r: 5, a: 4 })
    expect(here.member).toBe(member)
    expect([rocks(here.ground.data), here.springs, here.world.colliders.len()]).toEqual([[], [], 0])
    pending[0]()
    for (let i = 1; i < 5; i++) member.update(.02 + i / 10)
    expect(rocks(here.ground.data)).toEqual(groups.map(({ site }) => at(site)))
    expect(here.world.colliders.len()).toBeGreaterThan(0)
    expect(here.springs.length).toBe(here.lived().fans.length)
  } finally { here.stop() }
}, 60_000)

it('makes room for a piece somebody builds, and for nothing beside it', () => {
  const here = desert()
  try {
    const first = told(here.lived()), { groups, fans } = here.lived(), home = groups[0].site
    const piece = ({ x, z }: Spot, r: number) => ({ x, z, x2: x, z2: z, r })
    const lone = fans.find(f => groups.every(({ site }) => wrapDistance(f.x, f.z, site.x, site.z, here.size) > 85))!
    for (const spot of [home, lone, lone.landing]) expect(makesRoom(here.ground.data, piece(spot, 2))).toBe(true)

    here.make({ scatterKeepOut: [piece(lone, 2)] })
    expect(told(here.lived())).toEqual({ homes: first.homes, fans: first.fans.filter(f => f !== at(lone)) })
    expect(here.joined()).toEqual(told(here.lived()))

    here.make({ scatterKeepOut: [piece(home, 14)] })
    const now = told(here.lived())
    expect(now.homes.map(h => h.at)).not.toContain(at(home))
    expect(now.homes).toEqual(expect.arrayContaining(first.homes.filter(h => h.at !== at(home))))
    expect(rocks(here.ground.data)).toEqual(now.homes.map(h => h.at))
    expect(here.joined()).toEqual(now)

    here.shape()
    expect(told(here.lived())).toEqual(first)
  } finally { here.stop() }
}, 120_000)
