import * as THREE from 'three/webgpu'
import { describe, expect, it } from 'vitest'
import { wrapDelta } from '../../shared/wrap'
import { settingsForRecipe } from '../../src/world/planetMap'
import { applyPlanet, PLANETS } from '../../src/world/planets'
import { alpineNeedleAtlas, NEEDLE_BARK_U, needleSprayU, sierraBarkU, sierraNeedleAtlas, SIERRA_NEEDLE_CUTOFF, sierraShootU } from '../../src/world/terrain/alpineNeedleAtlas'
import { ALPINE_CROWN_RADIUS, alpineCanopyLine, alpineFloorTerrain } from '../../src/world/terrain/alpineCanopy'
import { ALPINE_VALLEY_SEED, ALPINE_VALLEY_START, alpineAscentActive } from '../../src/world/terrain/alpineValley'
import { ALPINE_GROVE_GAP, alpineForestFloorSampler, compactAlpineGroves, forestPass, SPECIES, TREE_STRIDE } from '../../src/world/terrain/forest'
import { generateTerrain } from '../../src/world/terrain/generate'
import { distanceToPolylineCapped } from '../../src/world/terrain/raster'
import { PAD_VEGETATION_CLEAR, ROAD_SHOULDER } from '../../src/world/terrain/roadConstants'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings, KIND_DESERT } from '../../src/world/terrain/settings'
import { freshwaterLakesOf, sierraHeadlandFirSites, sierraHeadlandWillowHeight, sierraIsletFootprint, sierraShorePlantClear, sierraShorePlantSites } from '../../src/world/terrain/forestLayout'
import { riparianKindFor } from '../../src/world/terrain/conifers/riparianPlanting'
import { hash2 } from '../../src/world/terrain/noise'
import { createCanopyBed } from '../../src/world/water/canopyBed'
import { treeContact, treeShape, treeUsesCanopy } from '../../src/world/terrain/trees'

describe('Glacial shore planting', () => {
  it('keeps young fir trials on the landward edges of both headlands', () => {
    const sites = sierraHeadlandFirSites(() => 1.4, 373048, 0.7)
    expect(sites.some(site => site.x < 0)).toBe(true)
    expect(sites.some(site => site.x > 0)).toBe(true)
    expect(sites.every(({ x, z }) => x <= -24.5 || x >= 25 || (x > 0 && z <= -27))).toBe(true)
    expect(sierraHeadlandFirSites(() => -0.5, 1, 0.7)).toEqual([])
    expect(sierraHeadlandFirSites(() => 1.4, 1, 0)).toEqual([])
  })

  it('keeps the inner bank willows low along the approach', () => {
    const scale = 1.25
    expect(sierraHeadlandWillowHeight(21, -18, scale)).toBe(scale)
    expect(sierraHeadlandWillowHeight(-21, -24, scale)).toBe(scale)
    expect(sierraHeadlandWillowHeight(29, -16, scale)).toBeGreaterThan(scale)
  })

  it('surveys willows only on dry ground near water with an open horizon', () => {
    const shore = (x: number) => x <= -20 ? 1.1 : -0.5
    const sites = sierraShorePlantSites(shore, 1, 0.7)
    const willows = sites.filter(site => !site.tree)
    expect(willows.length).toBeGreaterThan(0)
    expect(willows.every(site => shore(site.x) > 0)).toBe(true)
    expect(sierraShorePlantSites(shore, 1, 0.7)).toEqual(sites)
    expect(sierraShorePlantSites(() => 1.1, 1, 0.7).every(site => site.tree)).toBe(true)
    expect(sierraShorePlantSites(() => -0.5, 1, 0.7).every(site => site.tree)).toBe(true)
    const boxedBank = (x: number, z: number) => Math.hypot(x + 20, z + 22) < 15 ? shore(x) : 40
    expect(sierraShorePlantSites(boxedBank, 1, 0.7).every(site => site.tree)).toBe(true)
  })

  it('confines the solid tree trials to two island slots and protects arrival and wildlife footprints', () => {
    const trees = sierraShorePlantSites(() => 1, 373048, 0.7).filter(site => site.tree)
    expect(new Set(trees.map(site => site.slot)).size).toBe(2)
    expect(trees.every(site => sierraIsletFootprint(site.x, site.z))).toBe(true)
    expect(sierraShorePlantClear(0, 24, 1)).toBe(false)
    expect(sierraShorePlantClear(0, -12, 1)).toBe(false)
    expect(sierraShorePlantClear(17, -28, 3)).toBe(false)
    expect(sierraShorePlantClear(-16.5, 0, 1)).toBe(false)
    expect(sierraShorePlantClear(-22, -25, 2)).toBe(true)
    expect(treeContact(SPECIES.bush, 1, true)).toBe('spring')
  })
})

describe('Fresh Alpine groves', () => {
  it('keeps dense pockets across the seam and clears scattered trunks and spring bushes', () => {
    const size = 256
    const plants = [
      126, 8, 0, 1, SPECIES.conifer,
      -64, 8, 0, 1, SPECIES.conifer,
      -125, 8, 7, 1, SPECIES.conifer,
      -119, 8, -6, 1, SPECIES.broadleaf,
      -8, 8, 0, 1, SPECIES.alpineHemlock,
      0, 8, 7, 1, SPECIES.alpineFir,
      7, 8, -6, 1, SPECIES.alpineKrum,
      -64, 8, 6, 1, SPECIES.bush,
      0, 8, -7, 1, SPECIES.bush,
    ]
    const compacted = [...plants], repeat = [...plants]
    const slots = compactAlpineGroves(compacted, size, 100, 1)
    expect(compactAlpineGroves(repeat, size, 100, 1)).toEqual(slots)
    expect(repeat).toEqual(compacted)
    expect(compacted).toEqual(Array.from(slots).flatMap(i => plants.slice(i * TREE_STRIDE, (i + 1) * TREE_STRIDE)))

    const west = [0, 2, 3], east = [4, 5, 6, 8]
    expect(Array.from(slots)).toEqual([...west, ...east])
    for (const a of west) for (const b of east) {
      const x = wrapDelta(plants[a * TREE_STRIDE], plants[b * TREE_STRIDE], size)
      const z = wrapDelta(plants[a * TREE_STRIDE + 2], plants[b * TREE_STRIDE + 2], size)
      expect(Math.hypot(x, z)).toBeGreaterThanOrEqual(ALPINE_GROVE_GAP + 4)
    }
  })

  it('does not let two dense pockets close the driving gap across the seam', () => {
    const size = 256
    const plants = [-92, 92].flatMap(x => [
      x, 8, 0, 1, SPECIES.conifer,
      x + 1, 8, 6, 1, SPECIES.broadleaf,
      x - 1, 8, -6, 1, SPECIES.conifer,
    ])
    const slots = compactAlpineGroves(plants, size, 100, 1)
    expect(plants.length).toBeGreaterThan(0)
    expect(Array.from(slots).every(i => i < 3) || Array.from(slots).every(i => i >= 3)).toBe(true)
  })
})

describe('Alpine ascent forest', () => {
  it('builds both canopy meshes inside each surveyed tree’s reserved footprint', () => {
    for (const species of [SPECIES.alpineFir, SPECIES.alpineHemlock, SPECIES.alpineKrum]) {
      for (const tier of ['near', 'far'] as const) {
        const geometry = treeShape(species, tier)
        try {
          const points = geometry.getAttribute('position')
          let radius = 0
          for (let i = 0; i < points.count; i++) {
            radius = Math.max(radius, Math.hypot(points.getX(i), points.getZ(i)))
          }
          expect(radius).toBeGreaterThan(0)
          expect(radius).toBeLessThanOrEqual(ALPINE_CROWN_RADIUS + 1e-5)
        } finally {
          geometry.dispose()
        }
      }
    }
  })

  it('plants solid trunks beyond drivable shoulders and keeps the arrival and crest clear', () => {
    const alpine = PLANETS.find(({ id }) => id === 'alpine')!
    const data = generateTerrain(ALPINE_VALLEY_SEED, {
      ...settingsForRecipe(alpine), alpineGranite: 1, alpineValleyPilot: 1, alpineAscent: 1, alpineRelief: 1, treeCover: 0.7,
    })
    expect(data.trees.length).toBeGreaterThan(0)
    expect(data.alpineAscent?.crest).toBeDefined()
    const crest = data.alpineAscent!.crest
    let blockedRoad = false, blockedArrival = false, blockedCrest = false, blockedWater = false
    for (let i = 0; i < data.trees.length; i += TREE_STRIDE) {
      const [x, , z, scale, species] = data.trees.subarray(i, i + TREE_STRIDE)
      const crown = ALPINE_CROWN_RADIUS * scale
      expect([SPECIES.alpineFir, SPECIES.alpineHemlock, SPECIES.alpineKrum]).toContain(species)
      expect(treeContact(species, scale, true)).toBe('solid')
      blockedArrival ||= Math.hypot(x - ALPINE_VALLEY_START.x, z - ALPINE_VALLEY_START.z) < crown + PAD_VEGETATION_CLEAR - 0.001
      blockedCrest ||= Math.hypot(x - crest.x, z - crest.z) < crest.turnRadius + crown
      blockedWater ||= data.lava.pools.some(pool => Math.hypot(x - pool.x, z - pool.z) < pool.radius + crown)
      blockedRoad ||= data.roads.some(road => {
        const shoulder = Math.max(ROAD_SHOULDER, road.width * 0.5) + 5
        return distanceToPolylineCapped(road.points, road.closed, x, z, shoulder + crown) < shoulder + crown - 0.001
      })
    }
    expect({ blockedRoad, blockedArrival, blockedCrest, blockedWater }).toEqual({
      blockedRoad: false, blockedArrival: false, blockedCrest: false, blockedWater: false,
    })
  })
})

describe('Detailed canopy on other Alpine seeds', () => {
  it('keeps seed 1 placements and collision species while opting into detailed tree meshes', () => {
    const alpine = PLANETS.find(({ id }) => id === 'alpine')!
    const data = generateTerrain(1, { ...settingsForRecipe(alpine), alpineAscent: 1, alpineRelief: 1, treeCover: 0.7 })
    const off = { ...data, settings: { ...data.settings, alpineAscent: 0 } }
    const desert = { settings: { ...data.settings, kind: KIND_DESERT } }
    forestPass.run(off)
    expect(data.trees).toEqual(off.trees)
    expect(data.treeOriginalSlots).toEqual(off.treeOriginalSlots)
    expect(alpineForestFloorSampler(new HeightSampler(off))).toBeUndefined()
    expect(alpineForestFloorSampler(new HeightSampler({ ...data, settings: desert.settings }))).toBeUndefined()
    const x = data.trees[0], y = data.trees[1], z = data.trees[2]
    const isolated = { ...data, trees: new Float32Array([x, y, z, 1, SPECIES.conifer]) }
    const floor = alpineForestFloorSampler(new HeightSampler(isolated))!
    const grove = { shelter: 0, root: 0, meadow: 0, soil: 0, dry: 0 }
    const clearing = { ...grove }, wrapped = { ...grove }
    floor(x, z, grove)
    floor(x + 48, z, clearing)
    floor(x + data.size, z, wrapped)
    expect(grove.shelter).toBeGreaterThan(clearing.shelter)
    expect(wrapped.shelter).toBeCloseTo(grove.shelter)
    expect(wrapped.meadow).toBeCloseTo(grove.meadow)
    expect(wrapped.soil).toBeCloseTo(grove.soil)
    expect(wrapped.dry).toBeCloseTo(grove.dry)
    expect(wrapped.root).toBeCloseTo(grove.root)
    expect(grove.root).toBeGreaterThan(clearing.root)

    const sampler = new HeightSampler(data)
    const line = alpineCanopyLine(data)
    const turf = { ...grove }, granite = { ...grove }
    alpineFloorTerrain(sampler, x, z, 0, 1, line, 0, 0, turf)
    alpineFloorTerrain(sampler, x, z, 1, 0.8, line, 0, 0, granite)
    expect(turf.soil).toBeGreaterThan(granite.soil)
    expect(granite.dry).toBeGreaterThanOrEqual(turf.dry)
    expect(data.alpineAscent).toBeUndefined()
    expect(alpineAscentActive(data)).toBe(false)
    const planted = new Set<number>()
    for (let i = 4; i < data.trees.length; i += TREE_STRIDE) planted.add(data.trees[i])
    for (const species of [SPECIES.conifer, SPECIES.broadleaf]) {
      expect(planted.has(species)).toBe(true)
      expect(treeUsesCanopy(data, species)).toBe(true)
      expect(treeUsesCanopy(off, species)).toBe(false)
      expect(treeUsesCanopy(desert, species)).toBe(false)
      expect(treeContact(species, 1, true)).toBe('solid')
      const standard = treeShape(species)
      const near = treeShape(species, 'near')
      const far = treeShape(species, 'far')
      try {
        expect(near.hasAttribute('uv')).toBe(true)
        expect(near.index!.count).toBeGreaterThan(far.index!.count)
        expect(far.getAttribute('position').array).not.toEqual(standard.getAttribute('position').array)
      } finally {
        standard.dispose()
        near.dispose()
        far.dispose()
      }
    }
    expect(treeUsesCanopy(data, SPECIES.bush)).toBe(false)
    expect(treeContact(SPECIES.bush, 1, true)).toBe('spring')
  })
})

describe('Alpine canopy cutout', () => {
  it.each([false, true])('keeps Sierra bark solid and foliage attached across mips with glacial=%s', (glacial) => {
    const texture = sierraNeedleAtlas(glacial)
    try {
      const barkColors = new Set<number>()
      for (const { data, width, height } of texture.mipmaps) {
        // Both texels sampled at v=0.5 must preserve the shoot's stem from root to tip.
        const first = Math.max(0, Math.floor(sierraShootU(0) * width - 0.5))
        const last = Math.min(width - 1, Math.ceil(sierraShootU(1) * width - 0.5))
        for (let x = first; x <= last; x++) for (const y of [Math.floor((height - 1) / 2), Math.ceil((height - 1) / 2)]) {
          expect(data[4 * (y * width + x) + 3]).toBeGreaterThanOrEqual(255 * SIERRA_NEEDLE_CUTOFF)
        }
        for (const u of [0, 0.29, 0.66, 1]) for (const v of [0.04, 0.37, 0.71]) {
          const bark = (Math.floor(v * height) * width + Math.floor(sierraBarkU(u) * width)) * 4
          expect(data[bark + 3]).toBe(255)
          if (width === texture.mipmaps[0].width) barkColors.add(data[bark])
        }
        if (width < 8) continue
        let needles = false, holes = false
        for (let y = 0; y < height; y++) for (let x = 0; x < Math.floor(sierraShootU(1) * width); x++) {
          if (data[4 * (y * width + x) + 3] >= 255 * SIERRA_NEEDLE_CUTOFF) needles = true
          else holes = true
        }
        expect(needles && holes).toBe(true)
      }
      expect(barkColors.size).toBeGreaterThan(1)
      const base = texture.mipmaps[0]
      for (let y = 0; y < base.height; y++) {
        const left = (y * base.width + Math.floor(sierraBarkU(0) * base.width)) * 4
        const right = (y * base.width + Math.floor(sierraBarkU(1) * base.width)) * 4
        expect(base.data.slice(left, left + 4)).toEqual(base.data.slice(right, right + 4))
      }
    } finally {
      texture.dispose()
    }
  })

  it.each([false, true])('keeps the Sierra bole seam smooth and both crown tiers inside their clearance with glacial=%s', (glacial) => {
    for (const species of [SPECIES.alpineFir, SPECIES.alpineHemlock, SPECIES.alpineKrum]) {
      for (const tier of ['near', 'far'] as const) {
        const geometry = treeShape(species, tier, true, glacial)
        try {
          const p = geometry.getAttribute('position'), n = geometry.getAttribute('normal'), uv = geometry.getAttribute('uv')
          expect(p.array.every(Number.isFinite) && n.array.every(Number.isFinite) && uv.array.every(Number.isFinite)).toBe(true)
          let envelope = 0, first = -1, last = -1
          for (let i = 0; i < p.count; i++) {
            envelope = Math.max(envelope, Math.hypot(p.getX(i), p.getZ(i)))
            if (p.getY(i) < 0 && Math.abs(uv.getX(i) - sierraBarkU(0)) < 1e-6) first = i
            if (p.getY(i) < 0 && Math.abs(uv.getX(i) - sierraBarkU(1)) < 1e-6) last = i
          }
          expect(envelope * 1.15).toBeLessThanOrEqual(ALPINE_CROWN_RADIUS + 1e-5)
          expect(first).toBeGreaterThanOrEqual(0)
          expect(last).toBeGreaterThanOrEqual(0)
          expect([p.getX(first), p.getY(first), p.getZ(first)]).toEqual([p.getX(last), p.getY(last), p.getZ(last)])
          expect([n.getX(first), n.getY(first), n.getZ(first)]).toEqual([n.getX(last), n.getY(last), n.getZ(last)])
        } finally {
          geometry.dispose()
        }
      }
    }
  })

  it.each([false, true])('anchors each Sierra spray to real bark in both tiers with glacial=%s', (glacial) => {
    for (const species of [SPECIES.alpineFir, SPECIES.alpineHemlock, SPECIES.alpineKrum]) {
      for (const tier of ['near', 'far'] as const) {
        const geometry = treeShape(species, tier, true, glacial)
        try {
          const p = geometry.getAttribute('position'), uv = geometry.getAttribute('uv')
          const bark = new Set<string>(), roots: string[] = []
          for (let i = 0; i < p.count; i++) {
            const u = uv.getX(i)
            if (u <= 0.5 && Math.abs(u - sierraShootU(0)) >= 1e-6) continue
            const point = [p.getX(i), p.getY(i), p.getZ(i)].join(',')
            if (u > 0.5) bark.add(point)
            else roots.push(point)
          }
          expect(roots.length).toBeGreaterThan(0)
          expect(roots.every(root => bark.has(root))).toBe(true)
        } finally {
          geometry.dispose()
        }
      }
    }
  })

  it('keeps bark opaque through mips and fills both sides of the near fan', () => {
    const texture = alpineNeedleAtlas()
    const coverage = (mip: { data: ArrayLike<number>; width: number; height: number }, u: number, v: number) =>
      mip.data[(Math.floor(v * mip.height) * mip.width + Math.floor(u * mip.width)) * 4 + 1]
    try {
      for (const mip of texture.mipmaps) {
        expect(coverage(mip, NEEDLE_BARK_U, 0.5)).toBe(255)
      }
      const base = texture.mipmaps[0]
      const shoulder = needleSprayU(0.42)
      expect(coverage(base, shoulder, 0.34)).toBeGreaterThan(255 * 0.42)
      expect(coverage(base, shoulder, 0.66)).toBeGreaterThan(255 * 0.42)
      expect(coverage(base, needleSprayU(0), 0.05)).toBe(0)
    } finally {
      texture.dispose()
    }
  })
})

describe('Multi-lake Alpine rev 2 riparian broadleaves & canopy reflections (#762)', () => {
  it.each([373048, 1])('plants sunlit riparian broadleaves & cove conifers around elevated rev-2 lakes with bright canopyBed reflections on seed %i', (seed) => {
    try {
      applyPlanet('alpine', seed, { nameSeed: 1, fresh: true })
      const settings = { ...currentTerrainSettings(), alpineAscent: 1, alpineRelief: 4, alpineRevision: 2, landlocked: 0 }
      const data = generateTerrain(seed, settings)
      const sampler = new HeightSampler(data)
      const lakes = freshwaterLakesOf(data)
      const inland = data.inlandLakes ?? []
      expect(inland.length).toBeGreaterThanOrEqual(3)

      let riparianCount = 0, willowCount = 0, submergedCount = 0
      const primary = lakes.find(l => l.primary)!
      let primaryLakeTrees = 0
      let primaryLakeRiparian = 0
      const inlandWithShoreTrees = new Set<number>()

      for (let i = 0; i < data.trees.length; i += TREE_STRIDE) {
        const x = data.trees[i], y = data.trees[i + 1], z = data.trees[i + 2]
        const s = data.trees[i + 3], sp = data.trees[i + 4]
        const slot = i / TREE_STRIDE
        const kind = sp === SPECIES.alpineKrum ? 'krum' : sp === SPECIES.alpineHemlock ? 'pine' : sp === SPECIES.broadleaf ? 'alder' : 'fir'
        const h = hash2(data.treeOriginalSlots?.[slot] ?? slot, 7, data.seed)
        const rip = riparianKindFor(kind, s, h, x, y, z, undefined, sampler)
        if (rip) {
          riparianCount++
          if (rip.kind === 'willow') willowCount++
        }
        const dp = Math.hypot(wrapDelta(x, primary.x, data.size), wrapDelta(z, primary.z, data.size))
        if (dp < primary.radius + 32) {
          primaryLakeTrees++
          if (rip) primaryLakeRiparian++
        }
        inland.forEach((il, idx) => {
          const d = Math.hypot(wrapDelta(x, il.x, data.size), wrapDelta(z, il.z, data.size))
          if (d < il.radius && y < il.surface) submergedCount++
          if (d < il.radius + 32 && y >= il.surface) inlandWithShoreTrees.add(idx)
        })
      }

      expect(submergedCount, 'zero submerged trees').toBe(0)
      expect(primaryLakeTrees, 'primary lake shoreline trees').toBeGreaterThanOrEqual(15)
      expect(primaryLakeRiparian, 'primary lake riparian broadleaves').toBeGreaterThanOrEqual(6)
      expect(riparianCount, 'planet-wide riparian broadleaves').toBeGreaterThanOrEqual(20)
      expect(willowCount, 'leaning shoreline willows').toBeGreaterThanOrEqual(3)
      expect(inlandWithShoreTrees.size, 'every inland lake gets shoreline trees').toBeGreaterThanOrEqual(3)

      // CanopyBed encodes bright riparian crowns as negative values in channel G.
      const bedN = 256
      const bedTex = new THREE.DataTexture(new Uint16Array(bedN * bedN), bedN, bedN, THREE.RedFormat, THREE.HalfFloatType)
      let bound: THREE.DataTexture | null = null
      const canopyBed = createCanopyBed((tex) => { bound = tex })
      try {
        canopyBed.setBed({ texture: bedTex, size: data.size } as Parameters<typeof canopyBed.setBed>[0])
        canopyBed.setCanopy(data)
        expect(bound).toBeTruthy()
        expect((bound as unknown as THREE.DataTexture).format).toBe(THREE.RGFormat)
        const rg = (bound as unknown as THREE.DataTexture).image.data as Uint16Array
        let bright = 0, dark = 0
        for (let k = 0; k < rg.length; k += 2) {
          const g = THREE.DataUtils.fromHalfFloat(rg[k + 1])
          if (g < -0.1) bright++
          else if (g > 0.1) dark++
        }
        expect(bright, 'bright riparian reflection texels').toBeGreaterThan(20)
        expect(dark, 'conifer reflection texels').toBeGreaterThan(100)
      } finally {
        canopyBed.dispose()
        bedTex.dispose()
      }
    } finally {
      applyPlanet('volcanic', 1, { nameSeed: 0 })
    }
  }, 60_000)
})
