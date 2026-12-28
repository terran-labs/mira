/**
 * The world arch where somebody shapes the ground (#993, #542).
 *
 * The bugs this catches: the arch's place was looked for on the ground as a player had left it, so a
 * pit dug beside the arch could send it across the map, for the one who dug and for everybody in the
 * room; nothing kept a brush off its footing, so a pit under it left the ring standing in the air; and
 * a pond, a river or a wood across the way shuts the door as surely as a wall does.
 *
 * Everything here goes through the page's own generation and the real terrain worker.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { params, worldLavaAltitude } from '../../shared/params'
import { canonicalSeed } from '../../shared/publicWorldIdentity'
import { wrapDelta } from '../../shared/wrap'
import { createWorld, initPhysics } from '../../src/core/physics'
import { archClearingDiscs } from '../../src/world/arch/archClearing'
import { archWorldSea, archWorldSettings, asPlayed } from '../../src/world/arch/archGround'
import { NO_HAND_WORK } from '../../src/world/terrain/handWork'
import { archGroundOf, archSite, type ArchSea } from '../../src/world/arch/archLayout'
import type { ArchSite } from '../../src/world/arch/contract'
import { worldArch } from '../../src/world/arch/params'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { MAX_TREES, TREE_STRIDE } from '../../src/world/terrain/forest'
import { forgetPlanet, generateTerrain, passesForWorld, playerPasses, type TerrainData } from '../../src/world/terrain/generate'
import { HOLD_FADE } from '../../src/world/terrain/heldGround'
import { lavaSurfaceAt } from '../../src/world/terrain/lava'
import { LeadKeeper } from '../../src/world/terrain/leadKeeper'
import { setPathsSource } from '../../src/world/terrain/playerPaths'
import { ProceduralTerrain } from '../../src/world/terrain/ProceduralTerrain'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { SCATTER, setScatterSource } from '../../src/world/terrain/scatter'
import { SCULPT, setSculptSource, type SculptStamp } from '../../src/world/terrain/sculpt'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import '../../src/world/water/params'
import { sharedTerrain } from './sharedTerrain'

type Message = Record<string, unknown> & { key: string }
/** The terrain worker's own module, with the message channel's copying and no thread. */
const scope = {
  onmessage: null as ((event: { data: Message }) => void) | null,
  heard: [] as Message[],
  answer: (_: Event): void => {},
  postMessage(reply: Message, transfer?: Transferable[]) { scope.answer({ data: structuredClone(reply, { transfer }) } as MessageEvent) },
}
const worker = {
  addEventListener(type: string, listener: (event: Event) => void) { if (type === 'message') scope.answer = listener },
  removeEventListener() {},
  postMessage(message: Message) { scope.heard.push(message); scope.onmessage!({ data: structuredClone(message) }) },
}

const previous = params.snapshot('world')
beforeAll(async () => {
  await initPhysics()
  vi.stubGlobal('self', scope)
  try { await import('../../src/world/terrain/terrainWorker') } finally { vi.unstubAllGlobals() }
})
const layHandsOff = () => { setSculptSource(null); setPathsSource(null); setScatterSource(null) }
afterEach(() => { layHandsOff(); scope.heard = [] })
afterAll(() => { params.applySnapshot(previous, 'preset'); snapSeaLevel() })

/** That world as a public one is played, with its arch or without. */
function enter(recipe: string, arch: boolean): number {
  const seed = canonicalSeed(recipe)
  applyPlanet(recipe, seed, { source: 'preset', fresh: true })
  params.set('world.spaceBases', 2, 'preset')
  params.set(worldArch.def.id, arch, 'preset')
  snapSeaLevel()
  return seed
}
/** The world as its seed makes it, as the far view has it. */
const untouched = (seed: number): TerrainData => asPlayed(structuredClone(sharedTerrain(seed, currentTerrainSettings(), { sealed: true })))
const farPlace = (recipe: string, seed: number, sea: ArchSea = archWorldSea({ recipe, seed })): ArchSite => archSite(archGroundOf(untouched(seed), sea), recipe, seed)

type Page = Pick<ProceduralTerrain, 'worldArchSite' | 'prepare'> & {
  seed: number; data: TerrainData; prepared: Map<string, unknown>; sampler: HeightSampler
  generate(): TerrainData; settleGround(): void; rebuildSteps(token: number): Generator<unknown>
  reseatWorldArch(): void; regenerate(): void; regenerateStaged(): Promise<void>
}
/** A ProceduralTerrain with only its ground: no renderer, meshes or vegetation. */
function page(seed: number): Page {
  const quiet = new Proxy({}, { get: () => () => {} })
  return Object.assign(Object.create(ProceduralTerrain.prototype), {
    seed, lastGenerateMs: 0, look: quiet, game: { world: createWorld(9.81) }, terrainWorker: () => worker,
    listeners: new Set(), pictures: new Set(), bloomSkin: {}, leads: new LeadKeeper(), prepared: new Map(), preparing: new Map(), building: 0, serial: 0, version: 0,
    trees: { *rebuildSteps() {} }, spaceBases: { rebuild() {} }, rtin: { offer() {} }, colliderX: 0, colliderZ: 0, ice: null, iceKey: '', iceTop: -Infinity, restSurface: 0, restGround: 0,
    bodies: { sea: { kind: 'sea', liquid: 'water', frozen: false }, inland: { kind: 'inland', liquid: 'water', frozen: false } },
  }) as Page
}
/** The page as it first loads. */
function loaded(seed: number): Page {
  const t = page(seed)
  t.data = t.generate()
  t.sampler = new HeightSampler(t.data)
  t.settleGround()
  return t
}

/** Every sample of the ground with how far it lies outside the ground the arch keeps, metres: under 0 on it. */
function* besideArch(d: TerrainData, site: ArchSite): Generator<{ k: number; out: number }> {
  const discs = archClearingDiscs(site), half = d.size / 2
  for (let k = 0; k < d.heights.length; k++) {
    const x = (k % d.resolution) * d.cell - half, z = Math.floor(k / d.resolution) * d.cell - half
    let out = Infinity
    for (const c of discs) out = Math.min(out, Math.hypot(wrapDelta(c.x, x, d.size), wrapDelta(c.z, z, d.size)) - c.radius)
    yield { k, out }
  }
}

describe('the world arch on ground somebody shapes', () => {
  it('prepares the destination with its own saved pit and agrees with a late joiner', async () => {
    const recipe = 'desert', seed = enter(recipe, true), place = farPlace(recipe, seed)
    const settings = archWorldSettings({ recipe, seed }), sea = archWorldSea({ recipe, seed })
    const sculpt = [{ t: SCULPT.carve, x: place.pose.p[0], z: place.pose.p[2], r: 90, a: 60 }]
    const t = loaded(enter('moon', true))
    await t.prepare(seed, settings, { ...NO_HAND_WORK, sculpt, arch: { recipe, sea } })
    expect(t.prepared.size).toBe(1)
    t.seed = enter(recipe, true)
    setSculptSource(() => sculpt)
    t.rebuildSteps(0).next()
    expect(t.prepared.size).toBe(0)
    expect(t.worldArchSite()).toEqual(place)
    forgetPlanet()
    const joined = loaded(seed)
    expect(joined.worldArchSite()).toEqual(place)
    expect(Buffer.from(joined.data.heights.buffer).equals(Buffer.from(t.data.heights.buffer))).toBe(true)
    expect(joined.data.shaped).toBe(true)
    // The worker sent the ground for the saved seats too, as a page without the ring builds it.
    params.set(worldArch.def.id, false, 'preset')
    const unheld = loaded(seed).data.heights
    for (const data of [t.data, joined.data]) {
      expect(Buffer.from(data.withoutArch!.heights.buffer).equals(Buffer.from(unheld.buffer))).toBe(true)
    }
  }, 60_000)

  it.each(['alpine', 'desert'])('%s: stays where it is, with its foot on the ground, over pits dug under it and 40 m beside it', async recipe => {
    const seed = enter(recipe, true), place = farPlace(recipe, seed), plain = untouched(seed)
    const { p, n } = place.pose
    setSculptSource(() => [
      { t: SCULPT.carve, x: p[0], z: p[2], r: 90, a: 80 },
      { t: SCULPT.carve, x: p[0] - n[2] * 40, z: p[2] + n[0] * 40, r: 60, a: 80 },
    ])
    // Loaded into that world, and made again by the worker, each finding the place for itself.
    forgetPlanet()
    const t = loaded(seed)
    expect(t.worldArchSite(), 'on the page').toEqual(place)
    const onPage = t.data.heights
    forgetPlanet()
    await t.prepare(seed)
    t.rebuildSteps(0).next()
    expect(t.prepared.size, 'the worker\'s ground is taken').toBe(0)
    expect(t.data.heights).not.toBe(onPage)
    expect(t.worldArchSite(), 'from the worker').toEqual(place)

    for (const heights of [onPage, t.data.heights]) {
      let moved = 0, deepest = 0
      for (const { k, out } of besideArch(plain, place)) {
        const dug = plain.heights[k] - heights[k]
        if (out <= 0) moved = Math.max(moved, Math.abs(dug))
        else if (out < 60) deepest = Math.max(deepest, dug)
      }
      expect(moved, 'ground under the footing and the way through').toBeLessThan(1e-3)
      expect(deepest, 'the pits are there, beside it').toBeGreaterThan(10)
    }
  }, 60_000)

  it('raised where a player has built a hill, takes the ground it stands on and leaves them the rest', () => {
    const seed = enter('desert', true), place = farPlace('desert', seed), plain = untouched(seed)
    const hill: SculptStamp = { t: SCULPT.raise, x: place.pose.p[0], z: place.pose.p[2], r: 120, a: 40 }
    setSculptSource(() => [hill])
    params.set(worldArch.def.id, false, 'preset')
    const before = loaded(seed)
    params.set(worldArch.def.id, true, 'preset')
    const after = loaded(seed)
    expect(before.worldArchSite()).toBeNull()
    expect(after.worldArchSite()).toEqual(place)
    let lost = 0, buried = 0, kept = 0
    for (const { k, out } of besideArch(plain, place)) {
      if (out <= 0) buried = Math.max(buried, Math.abs(after.data.heights[k] - plain.heights[k]))
      else if (out >= HOLD_FADE) {
        lost = Math.max(lost, Math.abs(after.data.heights[k] - before.data.heights[k]))
        kept = Math.max(kept, after.data.heights[k] - plain.heights[k])
      }
    }
    expect(buried, 'metres of hill over the footing and the way through').toBeLessThan(1e-3)
    expect(lost, 'metres their hill lost anywhere else').toBe(0)
    expect(kept, 'metres of it still standing').toBeGreaterThan(5)
  }, 60_000)

  it.each<[string, readonly SculptStamp[]]>([
    ['nothing made by hand', []],
    ['a hill, a pit and a pond', [{ t: SCULPT.raise, x: 300, z: -200, r: 60, a: 12 }, { t: SCULPT.carve, x: -260, z: 240, r: 50, a: 9 }, { t: SCULPT.pond, x: -260, z: 240, r: 30, a: 0 }]],
  ])('off, with %s: the ground is the same to the last bit, by the same work', async (_, sculpt) => {
    const seed = enter('volcanic', false), settings = currentTerrainSettings()
    // The world's passes and the player's, run as a plain list: nothing of the arch is on this way.
    const plain = generateTerrain(seed, settings, { passes: playerPasses(passesForWorld({ settings }), { sculpt }) })
    sealSeam(plain)
    setSculptSource(() => sculpt)
    const same = (made: TerrainData) => {
      for (const name of ['heights', 'volcanic', 'roadDist', 'trees'] as const) {
        expect(Buffer.from(made[name].buffer).equals(Buffer.from(plain[name].buffer)), name).toBe(true)
      }
      expect(made.lava).toEqual(plain.lava)
      expect(Object.keys(made.timings).sort(), 'the passes it took').toEqual(Object.keys(plain.timings).sort())
      expect('worldArch' in made).toBe(false)
    }
    forgetPlanet()
    const t = page(seed)
    same(t.generate())
    await t.prepare(seed)
    expect(scope.heard).toHaveLength(1)
    expect('arch' in scope.heard[0], 'the worker is not asked about an arch').toBe(false)
    if (sculpt.length) return
    // And an arch on ground nobody has touched costs its making nothing.
    params.set(worldArch.def.id, true, 'preset')
    same(t.generate())
  }, 60_000)

  /** Its place hangs on the sea too. Looked for on the shaped ground, it would part from where a later player finds it. */
  it('on shaped ground, moves with the sea to where the untouched planet would have it', () => {
    const seed = enter('ice', true), { p } = farPlace('ice', seed).pose
    setSculptSource(() => [{ t: SCULPT.carve, x: p[0], z: p[2], r: 120, a: 60 }])
    const t = loaded(seed)
    let reshaped = 0
    t.regenerate = () => { throw new Error('the world was built again from nothing, in view') }
    t.regenerateStaged = async () => { reshaped++; t.rebuildSteps(0).next() }

    params.set(worldLavaAltitude.def.id, 15, 'preset')
    snapSeaLevel()
    t.reseatWorldArch()
    expect(reshaped).toBe(1)
    const frozen = params.get('world.seaFrozen')!.value === true && params.get('world.seaKind')!.value === 1
    expect(t.worldArchSite()).toEqual(farPlace('ice', seed, { level: 15, frozen }))
    // Settled: asked again with the same sea, nothing is made.
    t.reseatWorldArch()
    expect(reshaped).toBe(1)
  }, 60_000)
})

describe('the way through the arch, with all a player can pour and plant aimed at it', () => {
  let place: ArchSite, plain: TerrainData
  /** The same work by hand on the same world, without the arch and with it. */
  let off: TerrainData, on: TerrainData
  beforeAll(() => {
    const seed = enter('alpine', true)
    place = farPlace('alpine', seed)
    plain = untouched(seed)
    const { p, n } = place.pose
    /** A spot so many metres along the way, and so many to the side of it. */
    const at = (along: number, side = 0) => ({ x: p[0] + n[0] * along - n[2] * side, z: p[2] + n[2] * along + n[0] * side })
    // Ten metres behind the plane the unedited slope can hold a pond even on the current Alpine terrain.
    setSculptSource(() => [at(-45), at(-10), at(0), at(45), at(0, 35), at(0, -35)].map(a => ({ t: SCULPT.pond, ...a, r: 18, a: 0 })))
    // Rivers that rise on the way, and all round it.
    const ring = Array.from({ length: 8 }, (_, i) => at(Math.cos(i * Math.PI / 4) * 140, Math.sin(i * Math.PI / 4) * 140))
    setPathsSource(() => ({ v: 1, r: [], s: [at(-22), at(22), ...ring].map(a => [a.x, a.z] as const) }))
    setScatterSource(() => [at(-45), at(0), at(45)].map((a, s) => ({ k: SCATTER.trees, ...a, r: 60, d: 1, s })))
    try {
      on = loaded(seed).data
      params.set(worldArch.def.id, false, 'preset')
      off = loaded(seed).data
    } finally { layHandsOff() }
  }, 60_000)

  /** True for a place on the ground the arch keeps. */
  const inWay = (x: number, z: number) => archClearingDiscs(place).some(d => Math.hypot(wrapDelta(d.x, x, plain.size), wrapDelta(d.z, z, plain.size)) < d.radius)

  it('no pond or river lies across it', () => {
    /** The deepest water a player poured over that ground, metres. */
    const deepest = (d: TerrainData) => {
      let deep = 0
      for (const { k, out } of besideArch(d, place)) {
        if (out > 0) continue
        const x = (k % d.resolution) * d.cell - d.size / 2, z = Math.floor(k / d.resolution) * d.cell - d.size / 2
        deep = Math.max(deep, lavaSurfaceAt(d.lava, x, z, -Infinity) - d.heights[k])
      }
      return deep
    }
    const rivers = (d: TerrainData) => d.lava.rivers.filter(r => r.player && r.points.some(q => inWay(q.x, q.z))).length
    const ponds = (d: TerrainData) => d.lava.pools.filter(q => q.player && inWay(q.x, q.z)).length
    expect(rivers(off), 'rivers across it, were there no arch').toBeGreaterThan(0)
    expect(ponds(off), 'ponds in it, were there no arch').toBeGreaterThan(0)
    expect(rivers(on)).toBe(0)
    expect(ponds(on)).toBe(0)
    expect(deepest(on), 'metres of water in it').toBe(0)
    let moved = 0
    for (const { k, out } of besideArch(plain, place)) if (out <= 0) moved = Math.max(moved, Math.abs(on.heights[k] - plain.heights[k]))
    expect(moved, 'metres its ground was dug').toBeLessThan(1e-3)
  })

  it('no painted tree stands in it', () => {
    /** The world's own plants are numbered below MAX_TREES, and those under a brush above it. */
    const painted = (d: TerrainData, inside: boolean) =>
      Array.from(d.treeOriginalSlots!).filter((slot, i) => slot >= MAX_TREES && inWay(d.trees[i * TREE_STRIDE], d.trees[i * TREE_STRIDE + 2]) === inside).length
    expect(painted(off, true), 'in it, were there no arch').toBeGreaterThan(0)
    expect(painted(on, false), 'round it').toBeGreaterThan(0)
    expect(painted(on, true)).toBe(0)
  })
})
