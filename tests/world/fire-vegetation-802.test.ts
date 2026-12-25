import { describe, expect, it } from 'vitest'
import { Scene, Vector3, type WebGPURenderer } from 'three/webgpu'
import { params } from '../../shared/params'
import { lavaBankMargin, lavaBankStyle } from '../../shared/previewParams'
import { wrapDelta, wrapDistance } from '../../shared/wrap'
import { PLANETS } from '../../src/world/planets'
import { settingsForRecipe } from '../../src/world/planetMap'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { materializationPointOf } from '../../src/world/terrain/spawn'
import { structuralOccupancy } from '../../src/world/terrain/sceneryOccupancy'
import { nearCavern } from '../../src/world/terrain/caves/cavernLayout'
import { bankAt, bankMarginNow, type BankSources } from '../../src/world/terrain/lavaBanks'
import { lavaSurfaceAt } from '../../src/world/terrain/lava'
import { fireRadius, fireSites } from '../../src/world/terrain/fireFlora/layout'
import { createFireFlora } from '../../src/world/terrain/fireFlora/FireFlora'
import { grow, species } from '../../src/world/terrain/fireFlora/plants'
import { fireFootprint } from '../../src/world/terrain/fireFlora/plantFootprints'
import { fireLevels } from '../../src/world/terrain/fireFlora/mips'
import { spaceBaseBlocker } from './spaceBaseBlocker'

describe('Fire vegetation (#802)', () => {
  it('allocates no scene or atlas resources outside Fire', () => {
    const sampler = { data: { settings: { look: 1 } } } as HeightSampler
    const scene = new Scene()
    // No DOM or GPU in this test. Painting or baking anything would fail.
    expect(
      createFireFlora(
        scene,
        {} as WebGPURenderer,
        sampler,
        () => 0,
        { worldSize: 0, discs: [], strips: [] },
        new Vector3(),
      ),
    ).toBeNull()
    expect(scene.children).toHaveLength(0)
  })
  it('plants all four species on dry land clear of roads, lava, bases, pads and mouths', () => {
    const settings = settingsForRecipe(PLANETS.find((p) => p.id === 'volcanic')!)
    const data = generateTerrain(1, settings)
    const sampler = new HeightSampler(data)
    const { lava, size } = data
    const banks: BankSources = {
      worldSize: size,
      strips: lava.rivers.map((r) => ({ points: r.points, half: r.width * 0.5 })),
      discs: [...lava.pools, ...(lava.lake ? [lava.lake] : [])],
    }
    const liquid = (x: number, z: number) => lavaSurfaceAt(lava, x, z, 0)
    const sites = fireSites(sampler, liquid, banks)
    expect(new Set(sites.map((s) => s.kind))).toEqual(new Set(species))
    expect(sites).toEqual(fireSites(sampler, liquid, banks))
    const occupied = structuralOccupancy(data)
    const pads = [...data.layout.spawns, materializationPointOf(sampler)]
    const hit = { distance: 0, dirX: 0, dirZ: 0, surface: 0 }
    const v = data.layout.volcano
    expect(
      sites.find(({ x, y, z }) => {
        const distance = (p: { x: number; z: number }) => wrapDistance(x, z, p.x, p.z, size)
        return (
          !(y > liquid(x, z)) ||
          occupied.overlaps(x, z, 2) ||
          nearCavern(data, x, z, 5) ||
          bankAt(banks, x, z, 4, hit) ||
          pads.some((p) => distance(p) < 38) ||
          distance(v) < v.calderaRadius ||
          data.caves?.some((c) => distance(c) < c.clearRadius) ||
          spaceBaseBlocker(data.spaceBases, (d) => wrapDelta(0, d, size))(x, z, 0)
        )
      }),
    ).toBeUndefined()
    expect(sites.some((p) => bankAt(banks, p.x, p.z, 35, hit))).toBe(true)
  })
  // Bug: a player's own setting planned the forest, so two friends in one room had different trees to run into (#1093).
  it('gives two friends the same trees in the same places when one keeps wider lava banks bare: some are hidden, none is moved', () => {
    const data = generateTerrain(1, settingsForRecipe(PLANETS.find((p) => p.id === 'volcanic')!))
    const sampler = new HeightSampler(data), { lava, size } = data
    const banks: BankSources = {
      worldSize: size,
      strips: lava.rivers.map((r) => ({ points: r.points, half: r.width * 0.5 })),
      discs: [...lava.pools, ...(lava.lake ? [lava.lake] : [])],
    }
    const plan = () => fireSites(sampler, (x, z) => lavaSurfaceAt(lava, x, z, 0), banks)
    const own = [lavaBankStyle, lavaBankMargin]
    const usual = plan(), key = (p: object) => JSON.stringify(p), hit = { distance: 0, dirX: 0, dirZ: 0, surface: 0 }
    try {
      for (const [style, margin] of [[0, 1], [2, 0], [3, 2]]) {
        params.set(lavaBankStyle.def.id, style)
        params.set(lavaBankMargin.def.id, margin)
        const mine = plan(), here = new Set(mine.map(key)), all = new Set(usual.map(key)), bare = bankMarginNow()
        expect(mine.filter((p) => !all.has(key(p))), `moved at ${bare} m`).toEqual([])
        const gone = usual.filter((p) => !here.has(key(p)))
        expect(gone.filter((p) => !bankAt(banks, p.x, p.z, bare + fireRadius(p.kind, p.scale), hit)), `hidden away from the lava at ${bare} m`).toEqual([])
        // The widest anyone can ask for does hide some.
        if (margin === 2) expect(gone.length).toBeGreaterThan(0)
      }
    } finally {
      for (const p of own) params.set(p.def.id, p.def.default)
    }
  })
  // The animals keep their homes off this much ground. A plant that grew wider would stand in one.
  it('keeps every near plant inside the footprint its neighbours are told of', () => {
    for (const kind of species) {
      const at = grow(kind, 0, 802).getAttribute('position')
      let widest = 0
      for (let i = 0; i < at.count; i++) widest = Math.max(widest, Math.hypot(at.getX(i), at.getZ(i)))
      const { reach } = fireFootprint({ x: 0, y: 0, z: 0, kind, scale: 1, yaw: 0 })
      expect(widest, kind).toBeLessThanOrEqual(reach)
      expect(widest, `${kind}, and it asks for little more than it needs`).toBeGreaterThan(reach * .8)
    }
  })
  it('preserves sparse foliage at cutout distance without darkening exposed edges', () => {
    const w = 32,
      h = 16,
      data = new Uint8Array(w * h * 4)
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x += 4) {
        // One opaque sample in each 4 by 4 patch of foliage.
        if (y % 4 === 0) data.set([255, 155, 55, 255], 4 * (y * w + x))
      }
    const mip = fireLevels(data, w, h)[1]
    expect(mip.data[3]).toBeGreaterThanOrEqual(128)
    expect(mip.data[0]).toBe(255)
    expect(mip.data[7]).toBe(0)
  })
  it.each(species)('%s stays inside the mesh and vertex buffer limits', (kind) => {
    for (const lod of [0, 1, 2] as const) {
      const g = grow(kind, lod, 802)
      expect(g.index!.count / 3).toBeLessThanOrEqual([12000, 3200, 450][lod])
      expect(Object.keys(g.attributes).length + 1).toBeLessThanOrEqual(8)
      expect(g.boundingSphere!.radius).toBeGreaterThan(0)
      for (const a of Object.values(g.attributes)) expect(a.array.every(Number.isFinite)).toBe(true)
      g.dispose()
    }
  })
})
