/**
 * Issue #794: dust amount restraint and ground-matched dust color across biomes.
 *
 * Owner bug report on Alrephae · Alpine (seed 811024, alpineRevision=1, y = 3.1 m):
 *   "Why is everything so insanely dusty in your latest betas? The color of the dust isn't
 *    even matching the color of the ground."
 *
 * Invariants held here:
 *  - Alpine rev 1 lush meadow near lake level (y = 0.8..4.9 m) classifies as 'grass', never 'sand',
 *    and its dust colour matches dark olive/emerald Sierra meadow turf rather than pale grey shingle.
 *  - Alpine rev 1 montane/subalpine forest stays 'grass' below ZONE_BANDS.treeLimit * zoneTop,
 *    rather than misclassifying as pale scree or snow against basin-only layout summitHeight.
 *  - Clean rock (and caves, decks, ice) emits strictly 0 dust on every biome.
 *  - Lush green grass emits minimal subtle dust compared to Desert sand and volcanic ash.
 *  - Slow crawling (<= 2.4 m/s) emits zero wheel dust; moving drives scale smoothly with speed.
 *  - Ground-matched dust colours hold across Alpine grass, Desert sand, and volcanic ash.
 */
import { afterEach, describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import type { Game, System } from '../../src/core/Game'
import type { Terrain } from '../../src/world/Terrain'
import type { Vehicle } from '../../src/vehicles/Vehicle'
import { params } from '../../shared/params'
import { classifySurface, type SurfaceInput, type SurfaceKind } from '../../src/world/terrain/surface'
import { ZONE_BANDS } from '../../src/world/terrain/elevationZones'
import { DUST_AMOUNTS, DUST_SURFACES, dustSourceAt, type DustTerrain } from '../../src/vehicles/effects/dustSource'
import { dustGroundColour, luminance, tone, type RGB } from '../../src/vehicles/effects/groundTone'
import type { TerrainData } from '../../src/world/terrain/generate'
import { DUSTS } from '../../src/vehicles/effects/treads'
import { attachVehicleEffects } from '../../src/vehicles/effects'
import type { ParticleBatch } from '../../src/vehicles/effects/ParticleBatch'

afterEach(() => {
  for (const s of DUST_SURFACES) params.set(`fx.dustAmount.${s}`, DUST_AMOUNTS[s])
})

const SIZE = 2048

function mockTerrain(look: number, kind: SurfaceKind, alpineRev = 0): DustTerrain & Terrain {
  return {
    size: SIZE,
    heightAt: () => 3.1,
    normalAt: (_x: number, _z: number, o: T.Vector3) => o.set(0, 1, 0),
    surfaceAt: () => kind,
    lookIndex: () => look,
    alpineRevision: () => alpineRev,
    isInsideCavernAt: () => false,
    liquidHeightAt: () => 0,
    liquidKindAt: () => 'water',
  } as unknown as DustTerrain & Terrain
}

function driveDust(terrain: Terrain, speed: number, seconds = 2.0): number {
  const systems: System[] = []
  const camera = new T.PerspectiveCamera()
  const game = {
    scene: new T.Scene(),
    camera,
    frames: 0,
    renderer: { toneMappingExposure: 1 },
    add(s: System) { systems.push(s); return s },
    remove(s: System) { systems.splice(systems.indexOf(s), 1); s.dispose?.() },
  } as unknown as Game

  const object = new T.Group()
  let x = 0
  const y = 3.1
  const offsets = [[-1.1, -1.3], [1.1, -1.3], [-1.1, 1.3], [1.1, 1.3]]
  const contacts = offsets.map(() => ({ grounded: true, point: new T.Vector3(), normal: new T.Vector3(0, 1, 0), slip: 0.2 }))
  const v = {
    kind: 'buggy',
    object,
    body: { translation: () => ({ x, y: y + 0.5, z: 0 }), linvel: () => ({ x: speed, y: 0, z: 0 }) },
    prevPos: new T.Vector3(),
    currPos: new T.Vector3(),
    input: { x: 0, y: 1, z: 0, brakes: false, special: false },
    colors: { accent: '#40c0ff' },
    wheelsGrounded: 4,
    wingsOpen: false,
    landedThisStep: false,
    landingImpact: 0,
    getWheelEffects() {
      contacts.forEach((c, i) => c.point.set(object.position.x + offsets[i][0], y, object.position.z + offsets[i][1]))
      return contacts
    },
  }
  object.position.set(x, y + 0.5, 0)

  const detach = attachVehicleEffects(game, terrain, v as unknown as Vehicle, { local: true })
  try {
    const world = systems[0] as unknown as { dust: ParticleBatch; update(dt: number): void }
    const steps = Math.round(seconds / 0.05)
    for (let i = 0; i < steps; i++) {
      x += speed * 0.05
      object.position.set(x, y + 0.5, 0)
      world.update(0.05)
    }
    return world.dust.emitted
  } finally {
    detach()
  }
}

describe('dust amount restraint and ground-matched color (#794)', () => {
  it('classifies Alpine rev 1 lakeside meadow and montane forest as grass, never pale shore sand or premature scree', () => {
    const baseAlpine: SurfaceInput = {
      look: 2,
      slope: 0.03,
      height: 3.1,
      sea: 0,
      lavaSea: false,
      snowHeight: 136,
      volcanic: 0,
      roadDist: 40,
      madeRoad: true,
      alpineRev: 1,
      zoneTop: 630,
    }
    // Owner's screenshot height (3.1 m above lake) and whole turfed bank band are lush meadow grass.
    expect(classifySurface({ ...baseAlpine, height: 1.0 })).toBe('grass')
    expect(classifySurface({ ...baseAlpine, height: 3.1 })).toBe('grass')
    expect(classifySurface({ ...baseAlpine, height: 4.8 })).toBe('grass')
    // Submerged lakebed still stays soft sediment ('sand').
    expect(classifySurface({ ...baseAlpine, height: -1.0, waterDepth: 1.0 })).toBe('sand')
    // Montane & subalpine forest below ZONE_BANDS.treeLimit * zoneTop stays grass, not scree/snow.
    expect(classifySurface({ ...baseAlpine, height: 120 })).toBe('grass')
    expect(classifySurface({ ...baseAlpine, height: 200 })).toBe('grass')
    // Above tree limit transitions to alpine fell-field ('dust'), and above snow band to 'snow'.
    expect(classifySurface({ ...baseAlpine, height: 630 * ZONE_BANDS.treeLimit + 10 })).toBe('dust')
    expect(classifySurface({ ...baseAlpine, height: 630 * ZONE_BANDS.snow + 10, slope: 0.1 })).toBe('snow')
  })

  it('matches dust color to actual ground across Alpine rev 1 grass, Desert sand, and Volcanic ash', () => {
    // Alpine rev 1 meadow grass: dark emerald/olive turf & damp soil, never pale grey shingle.
    const alpineSrc = dustSourceAt(mockTerrain(2, 'grass', 1), 1, 3.1, 24)
    expect(alpineSrc.surface).toBe('grass')
    expect(alpineSrc.rgb[1]).toBeGreaterThan(alpineSrc.rgb[0])
    expect(alpineSrc.rgb[1]).toBeGreaterThan(alpineSrc.rgb[2] * 1.8)
    expect(luminance(alpineSrc.rgb)).toBeLessThan(0.12)
    // Compare against Alpine shore shingle to verify it is dramatically darker & greener.
    const shingle: RGB = [0, 0, 0]
    dustGroundColour(2, 'sand', 1, 24, SIZE, shingle, 1)
    expect(luminance(shingle)).toBeGreaterThan(luminance(alpineSrc.rgb) * 3)

    // Desert sand: warm golden sand.
    const desertSrc = dustSourceAt(mockTerrain(1, 'sand', 0), 10, 3.1, 20)
    expect(desertSrc.surface).toBe('sand')
    expect(desertSrc.rgb[0]).toBeGreaterThan(desertSrc.rgb[1])
    expect(desertSrc.rgb[1]).toBeGreaterThan(desertSrc.rgb[2] * 1.4)

    // At this dry shelf the hollow holds loam in Perlin and moss in the
    // WebGPU noise field. The exposed crest stays charcoal in both.
    const data = { size: 16, cell: 4, resolution: 5, heights: new Float32Array(25).fill(8),
      volcanic: new Float32Array(25) } as TerrainData
    for (const f16 of [false, true]) for (const cavity of [-.2, .2]) {
      const terrain = { ...mockTerrain(0, 'dust'), data, size: data.size,
        liquidKindAt: () => 'lava' as const, heightAt: () => 8, fireCavityAt: () => cavity }
      const dust = dustSourceAt(terrain, 0, 8, 0, undefined, { hasFeature: name => f16 && name === 'shader-f16' })
      const bed = cavity < 0 ? new T.Color(0x191816).lerp(new T.Color(0x2c2a29), .5) : new T.Color(f16 ? 0x243d2b : 0x241f20)
      const expected = tone([bed.r, bed.g, bed.b], DUSTS.dust, [0, 0, 0])
      expect(dust.surface).toBe('dust')
      for (let i = 0; i < 3; i++) expect(dust.rgb[i]).toBeCloseTo(expected[i], 6)
    }

    // Clean rock emits strictly 0 dust across all biomes.
    for (const look of [0, 1, 2]) {
      expect(dustSourceAt(mockTerrain(look, 'rock', look === 2 ? 1 : 0), 10, 3.1, 20).amount).toBe(0)
    }
  })

  it('keeps lush grass subtle, suppresses slow-crawl dust, and prevents runaway emission on sand and dust', () => {
    expect(DUST_AMOUNTS.grass).toBeLessThanOrEqual(0.12)
    expect(DUST_AMOUNTS.sand).toBeGreaterThan(DUST_AMOUNTS.grass * 5)
    expect(DUST_AMOUNTS.dust).toBeGreaterThan(DUST_AMOUNTS.grass * 4)
    expect(DUST_AMOUNTS.rock).toBe(0)

    const alpineGrass = mockTerrain(2, 'grass', 1)
    const desertSand = mockTerrain(1, 'sand', 0)
    const volcanicDust = mockTerrain(0, 'dust', 0)
    const cleanRock = mockTerrain(2, 'rock', 1)

    // Slow crawl (<= 2.4 m/s) emits zero wheel dust even on Desert sand.
    expect(driveDust(desertSand, 0.8)).toBe(0)
    expect(driveDust(desertSand, 2.2)).toBe(0)
    expect(driveDust(alpineGrass, 2.2)).toBe(0)

    // Clean rock emits zero dust even at high speed.
    expect(driveDust(cleanRock, 16)).toBe(0)

    // At 12 m/s cruising speed for 2 seconds:
    //  - Alpine grass emits only subtle flecks (< 12 puffs total across 4 wheels)
    //  - Desert sand & Volcanic ash emit clear, visible, yet restrained plumes (far less than grass's 5x+ ratio)
    const grassCount = driveDust(alpineGrass, 12)
    const sandCount = driveDust(desertSand, 12)
    const volcanicCount = driveDust(volcanicDust, 12)

    expect(grassCount).toBeLessThan(12)
    expect(sandCount).toBeGreaterThan(grassCount * 4)
    expect(volcanicCount).toBeGreaterThan(grassCount * 3)
    expect(sandCount).toBeLessThan(90)
    expect(volcanicCount).toBeLessThan(75)
  })
})
