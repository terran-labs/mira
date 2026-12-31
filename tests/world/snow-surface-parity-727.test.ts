/**
 * Issue #727: CPU surface classification matches the terrain shader's drawn snow mask across
 * classic Alpine, Alpine Ascent, Sierra zoned Alpine rev 1, Mars frost, and Glacial worlds, so
 * tyre dust, tyre marks, sound, and grip agree with the ground drawn on screen.
 */
import * as THREE from 'three/webgpu'
import { afterEach, describe, expect, it } from 'vitest'
import { ALPINE_SIERRA_SETTINGS } from '../../shared/alpineSierra'
import { params } from '../../shared/params'
import { settingsForRecipe } from '../../src/world/planetMap'
import { planetById } from '../../src/world/planetRecipes'
import { terrainSnowHeight } from '../../src/world/terrain/alpineIce'
import { cachedCavity, sampleCavity } from '../../src/world/terrain/cavity'
import { ZONE_ASPECT, ZONE_BANDS, zoneTop } from '../../src/world/terrain/elevationZones'
import { LOOK_GLACIAL, glacialFieldPhases, sampleGlacialField } from '../../src/world/terrain/glacialFields'
import { HeightSampler } from '../../src/world/terrain/sampler'
import {
  SNOW_SURFACE_THRESHOLD,
  type TerrainSnowQuery,
  classicSnowCover,
  evalTerrainSnowCover,
  fastNoise3Cpu,
  glacialHeldCover,
  mxPerlinNoise2Cpu,
  mxPerlinNoise3Cpu,
  zoneSnowCover,
} from '../../src/world/terrain/snowCover'
import { classifySurface, sampleGrid } from '../../src/world/terrain/surface'
import { dustSourceAt, type DustTerrain } from '../../src/vehicles/effects/dustSource'
import { PRESSED_SNOW, TREADS, treadStyleFor } from '../../src/vehicles/effects/treads'
import { gripAt, surfaceGrip } from '../../src/vehicles/surfaceGrip'
import type { Terrain } from '../../src/world/Terrain'
import { sharedTerrain } from './sharedTerrain'

afterEach(() => {
  params.set(surfaceGrip.snow.def.id, surfaceGrip.snow.def.default)
  params.set(surfaceGrip.dust.def.id, surfaceGrip.dust.def.default)
})

const alpineRecipe = planetById('alpine')!
const glacialRecipe = planetById('ice')!
const marsRecipe = planetById('ares')!

const sierraSettings = (alpineRevision = 1) => ({
  ...settingsForRecipe(alpineRecipe),
  alpineAscent: ALPINE_SIERRA_SETTINGS['terrain.alpineAscent'],
  alpineRelief: ALPINE_SIERRA_SETTINGS['terrain.alpineRelief'],
  alpineRevision,
  snowLine: ALPINE_SIERRA_SETTINGS['terrain.snowLine'],
  treeCover: ALPINE_SIERRA_SETTINGS['terrain.treeCover'],
})

function makeSnowQuery(over: Partial<TerrainSnowQuery>): TerrainSnowQuery {
  return {
    x: 0, y: 0, z: 0, seamShiftX: 0, seamShiftZ: 0,
    nx: 0, ny: 1, nz: 0, look: 2, snowHeight: 1e6, summit: 300, zoneTop: 0,
    alpineAscent: false, alpineRelief: 0, alpineRev: 0, blendWidth: 0.6,
    cavity: 0, roadDist: 100, useF16: true,
    zoneSnowOn: 1, zoneSnowLine: ZONE_BANDS.snow, zoneSnowSoftness: 0.07,
    zoneSnowAspect: ZONE_ASPECT, zoneSnowHold: 0.45, zoneWindScour: 0.75,
    ...over,
  }
}

describe('snow surface parity with terrain shader (#727)', () => {
  it('keeps high Rift floors bare and only a thin frost on the lips above them', () => {
    const q = makeSnowQuery({ look: 9, y: 180, snowHeight: 98 })
    for (const useF16 of [false, true]) {
      // Sample along the lip so a bare fleck cannot stand for the whole ledge.
      const cover = (cavity: number, nz: number) => Math.max(...Array.from({ length: 32 }, (_, x) =>
        evalTerrainSnowCover({ ...q, x, useF16, cavity, nz, ny: Math.sqrt(1 - nz * nz) })))
      expect(cover(0, 0)).toBe(0)
      expect(cover(0.4, -0.3)).toBe(0)
      expect(cover(-0.7, -0.3)).toBeGreaterThan(cover(-0.7, 0.3))
      expect(cover(-0.7, -0.3)).toBeLessThan(SNOW_SURFACE_THRESHOLD)
    }
  })

  it('classifies Alpine seed 7 at (420, 297) and Sierra rev 1 snowy plateau (800, -760) as snow, not scree dust', () => {
    const n = new THREE.Vector3()

    // 1. Classic Alpine seed 7 at the exact coordinates reported in #727: (420, 297).
    const classicSettings = settingsForRecipe(alpineRecipe)
    const classicData = sharedTerrain(7, classicSettings)
    const classicSampler = new HeightSampler(classicData)
    const cy = classicSampler.heightAndNormalAt(420, 297, n)
    const cSnowHeight = terrainSnowHeight(classicData)
    const cRoadDist = sampleGrid(classicData, classicData.roadDist, 420, 297)
    const cVolcanic = sampleGrid(classicData, classicData.volcanic, 420, 297)
    const cSnowCover = evalTerrainSnowCover(makeSnowQuery({
      x: 420, y: cy, z: 297, nx: n.x, ny: n.y, nz: n.z,
      look: classicSettings.look, snowHeight: cSnowHeight, summit: classicData.layout.summitHeight,
      roadDist: cRoadDist, useF16: true,
    }))
    expect(cSnowCover).toBeGreaterThanOrEqual(SNOW_SURFACE_THRESHOLD)
    expect(classifySurface({
      look: classicSettings.look, slope: 1 - n.y, height: cy, sea: 0, lavaSea: false,
      snowHeight: cSnowHeight, volcanic: cVolcanic, roadDist: cRoadDist, madeRoad: true,
      snowCover: cSnowCover,
    })).toBe('snow')

    // 2. Live Sierra Alpine rev 1 seed 7 at (800, -760), where zoneSnow paints solid white snow
    //    well below `zoneTop * ZONE_BANDS.snow` due to north aspect / noise shift.
    const sSettings = sierraSettings()
    const sData = sharedTerrain(7, sSettings)
    const sSampler = new HeightSampler(sData)
    const sCav = cachedCavity(sData)
    const sZoneTop = zoneTop(sData)
    const sSnowHeight = terrainSnowHeight(sData)
    const sy = sSampler.heightAndNormalAt(800, -760, n)
    const sRoadDist = sampleGrid(sData, sData.roadDist, 800, -760)
    const sVolcanic = sampleGrid(sData, sData.volcanic, 800, -760)
    const sSnowCover = evalTerrainSnowCover(makeSnowQuery({
      x: 800, y: sy, z: -760, nx: n.x, ny: n.y, nz: n.z,
      look: sSettings.look, snowHeight: sSnowHeight, summit: sData.layout.summitHeight,
      zoneTop: sZoneTop, alpineAscent: true, alpineRelief: 4, alpineRev: 1,
      cavity: sampleCavity(sCav, sData.size, sData.cell, 800, -760),
      roadDist: sRoadDist, useF16: true,
    }))
    expect(sy).toBeLessThan(sZoneTop * ZONE_BANDS.snow)
    expect(sSnowCover).toBeGreaterThanOrEqual(SNOW_SURFACE_THRESHOLD)
    expect(classifySurface({
      look: sSettings.look, slope: 1 - n.y, height: sy, sea: 0, lavaSea: false,
      snowHeight: sSnowHeight, volcanic: sVolcanic, roadDist: sRoadDist, madeRoad: true,
      alpineRev: 1, zoneTop: sZoneTop, snowCover: sSnowCover,
    })).toBe('snow')
  })

  it('matches drawn snow threshold and slope band across classic Alpine, Sierra rev 1, shelf snow, Ascent, and Mars', () => {
    const n = new THREE.Vector3()
    const configs = [
      { label: 'classic-alpine-7-f16', seed: 7, settings: settingsForRecipe(alpineRecipe), useF16: true, zoneSnowOn: 1 },
      { label: 'classic-alpine-7-perlin', seed: 7, settings: settingsForRecipe(alpineRecipe), useF16: false, zoneSnowOn: 1 },
      { label: 'sierra-rev1-7-f16', seed: 7, settings: sierraSettings(1), useF16: true, zoneSnowOn: 1 },
      { label: 'sierra-rev1-290489-perlin', seed: 290489, settings: sierraSettings(1), useF16: false, zoneSnowOn: 1 },
      { label: 'sierra-rev2-373048-f16', seed: 373048, settings: sierraSettings(ALPINE_SIERRA_SETTINGS['terrain.alpineRevision']), useF16: true, zoneSnowOn: 1 },
      { label: 'sierra-shelf-7', seed: 7, settings: sierraSettings(1), useF16: true, zoneSnowOn: 0 },
      { label: 'ascent-relief1-7', seed: 7, settings: { ...settingsForRecipe(alpineRecipe), alpineAscent: 1, alpineRelief: 1 }, useF16: true, zoneSnowOn: 1 },
      { label: 'mars-frost-1', seed: 1, settings: settingsForRecipe(marsRecipe), useF16: true, zoneSnowOn: 1 },
    ] as const

    for (const cfg of configs) {
      const data = sharedTerrain(cfg.seed, cfg.settings)
      const sampler = new HeightSampler(data)
      const sh = terrainSnowHeight(data)
      const rev = cfg.settings.alpineRevision ?? 0
      const zt = cfg.settings.look === 2 && rev >= 1 ? zoneTop(data) : 0
      const ascent = cfg.settings.look === 2 && (cfg.settings.alpineAscent ?? 0) === 1
      const relief = cfg.settings.alpineRelief ?? 0
      const cav = cfg.settings.look === 9 || (ascent && (relief === 4 || relief === 3)) ? cachedCavity(data) : null

      let sampled = 0
      let snowCount = 0
      let belowOldLineSnow = 0
      let scouredBareAboveLine = 0

      for (let x = -720; x <= 720; x += 60) {
        for (let z = -720; z <= 720; z += 60) {
          const y = sampler.heightAndNormalAt(x, z, n)
          if (y <= 1) continue
          const rd = sampleGrid(data, data.roadDist, x, z)
          if (rd < 12) continue // skip road/verge
          const vol = sampleGrid(data, data.volcanic, x, z)
          const c = cav ? sampleCavity(cav, data.size, data.cell, x, z) : 0
          const cover = evalTerrainSnowCover(makeSnowQuery({
            x, y, z, nx: n.x, ny: n.y, nz: n.z,
            look: cfg.settings.look, snowHeight: sh, summit: data.layout.summitHeight,
            zoneTop: zt, alpineAscent: ascent, alpineRelief: relief, alpineRev: rev,
            cavity: c, roadDist: rd, useF16: cfg.useF16, zoneSnowOn: cfg.zoneSnowOn,
          }))
          const surface = classifySurface({
            look: cfg.settings.look, slope: 1 - n.y, height: y, sea: 0, lavaSea: false,
            snowHeight: sh, volcanic: vol, roadDist: rd, madeRoad: cfg.settings.look === 2,
            alpineRev: rev, zoneTop: zt, snowCover: cover,
          })
          sampled++
          const expectedSnow = cover >= SNOW_SURFACE_THRESHOLD
          expect(surface === 'snow', `${cfg.label} (${x},${z}) y=${y.toFixed(1)} cover=${cover.toFixed(3)} got ${surface}`).toBe(expectedSnow)
          if (expectedSnow) {
            snowCount++
            if (zt > 0 && y < zt * ZONE_BANDS.snow) belowOldLineSnow++
            if (zt === 0 && !ascent && y < sh + 22) belowOldLineSnow++
          } else if (zt > 0 && cfg.zoneSnowOn > 0.5 && y > zt * ZONE_BANDS.snow && 1 - n.y < 0.42) {
            scouredBareAboveLine++
          }
        }
      }

      expect(sampled, cfg.label).toBeGreaterThan(100)
      if (cfg.settings.look === 2) {
        expect(snowCount, `${cfg.label} has snowy points`).toBeGreaterThan(0)
      }
      // Sierra rev 1 with zoned snow genuinely captures both lower aspect/noise snow AND wind-scoured bare ridges.
      if (cfg.label === 'sierra-rev1-7-f16') {
        expect(belowOldLineSnow).toBeGreaterThan(0)
        expect(scouredBareAboveLine).toBeGreaterThan(0)
      }
      // Classic Alpine genuinely captures noise-lowered snow below snowHeight + 22.
      if (cfg.label === 'classic-alpine-7-f16') {
        expect(belowOldLineSnow).toBeGreaterThan(0)
      }
    }
  })

  it('names Glacial ground as its shader draws it: snow, opal ice, and slate where it is too steep for either', () => {
    const n = new THREE.Vector3()
    const settings = settingsForRecipe(glacialRecipe)
    expect(settings.look).toBe(LOOK_GLACIAL)

    for (const seed of [1, 7]) {
      const data = sharedTerrain(seed, settings)
      const sampler = new HeightSampler(data)
      const phases = glacialFieldPhases(seed)
      const sh = terrainSnowHeight(data)
      const count = { snow: 0, ice: 0, rock: 0 }

      for (let x = -720; x <= 720; x += 40) {
        for (let z = -720; z <= 720; z += 40) {
          const y = sampler.heightAndNormalAt(x, z, n)
          if (y <= 1) continue
          const rd = sampleGrid(data, data.roadDist, x, z)
          if (rd < 12) continue
          const field = sampleGlacialField(x, z, data.size, phases)
          const query = makeSnowQuery({
            x, y, z, nx: n.x, ny: n.y, nz: n.z,
            look: LOOK_GLACIAL, snowHeight: sh, summit: data.layout.summitHeight, roadDist: rd,
            glacialField: field, glacialLand: 1,
          })
          const held = glacialHeldCover(query), cover = evalTerrainSnowCover(query)
          expect(cover).toBeCloseTo(held * (1 - field), 10)
          const slope = 1 - n.y
          const surf = classifySurface({
            look: LOOK_GLACIAL, slope, height: y, sea: 0, lavaSea: false,
            snowHeight: sh, volcanic: 0, roadDist: rd, madeRoad: false,
            snowCover: cover, glacialIce: held * field,
          })
          const at = `seed ${seed} (${x},${z}) slope ${slope.toFixed(2)} field ${field.toFixed(2)}`
          if (slope <= 0.16) expect(surf, at).toBe(field >= 0.5 ? 'ice' : 'snow')
          if (slope >= 0.5) expect(surf, at).toBe('rock')
          expect(['snow', 'ice', 'rock'], at).toContain(surf)
          count[surf as keyof typeof count]++
        }
      }
      expect(count.snow, `seed ${seed}`).toBeGreaterThan(50)
      expect(count.ice, `seed ${seed}`).toBeGreaterThan(50)
      expect(count.rock, `seed ${seed}`).toBeGreaterThan(5)
    }
  })

  it('resolves dust, tyre marks, grip, and audio surface lookup to snow on visibly snowy ground', () => {
    const sSettings = sierraSettings()
    const sData = sharedTerrain(7, sSettings)
    const sSampler = new HeightSampler(sData)
    const sCav = cachedCavity(sData)
    const sZoneTop = zoneTop(sData)
    const sSnowHeight = terrainSnowHeight(sData)
    const n = new THREE.Vector3()

    const mockSnowTerrain: DustTerrain & Terrain = {
      size: sData.size,
      heightAt: (x: number, z: number) => sSampler.heightAt(x, z),
      surfaceAt: (x: number, z: number) => {
        const y = sSampler.heightAndNormalAt(x, z, n)
        const rd = sampleGrid(sData, sData.roadDist, x, z)
        const cover = evalTerrainSnowCover(makeSnowQuery({
          x, y, z, nx: n.x, ny: n.y, nz: n.z,
          look: sSettings.look, snowHeight: sSnowHeight, summit: sData.layout.summitHeight,
          zoneTop: sZoneTop, alpineAscent: true, alpineRelief: 4, alpineRev: 1,
          cavity: sampleCavity(sCav, sData.size, sData.cell, x, z),
          roadDist: rd, useF16: true,
        }))
        return classifySurface({
          look: sSettings.look, slope: 1 - n.y, height: y, sea: 0, lavaSea: false,
          snowHeight: sSnowHeight, volcanic: 0, roadDist: rd, madeRoad: true,
          alpineRev: 1, zoneTop: sZoneTop, snowCover: cover,
        })
      },
      lookIndex: () => sSettings.look,
      alpineRevision: () => 1,
      isInsideCavernAt: () => false,
      liquidHeightAt: () => -Infinity,
      liquidKindAt: () => null,
    } as unknown as DustTerrain & Terrain

    const x = 800, z = -760
    const y = mockSnowTerrain.heightAt(x, z)
    // 1. Audio & shared surfaceAt resolves to 'snow'.
    const kind = mockSnowTerrain.surfaceAt!(x, z)
    expect(kind).toBe('snow')

    // 2. Tyre dust resolves to snow spray, not scree dust.
    const snowDust = dustSourceAt(mockSnowTerrain, x, y, z)
    expect(snowDust.surface).toBe('snow')
    expect(snowDust.amount).toBeGreaterThan(0)

    // 3. Tyre marks resolve to snow / pressed snow ruts rather than scree dust treads.
    expect(treadStyleFor(sSettings.look, kind, false, false)).toBe(TREADS.snow)
    expect(treadStyleFor(sSettings.look, kind, false, true)).toBe(PRESSED_SNOW)

    // 4. Tyre grip resolves via surfaceGrip.snow (not surfaceGrip.dust).
    params.set(surfaceGrip.dust.def.id, surfaceGrip.snow.value / 2)
    expect(gripAt(mockSnowTerrain, x, z)).toBeCloseTo(surfaceGrip.snow.value, 5)
  })

  it('resolves dust, tyre marks, grip, and audio surface lookup to snow on visibly snowy Alpine rev 2 ground', () => {
    const rev = ALPINE_SIERRA_SETTINGS['terrain.alpineRevision']
    const rev2Settings = sierraSettings(rev)
    const data = sharedTerrain(373048, rev2Settings)
    const sampler = new HeightSampler(data)
    const cav = cachedCavity(data)
    const zt = zoneTop(data)
    const sh = terrainSnowHeight(data)
    const n = new THREE.Vector3()

    let best: { x: number; y: number; z: number; cover: number } | null = null
    for (let x = -800; x <= 800; x += 40) {
      for (let z = -800; z <= 800; z += 40) {
        const y = sampler.heightAndNormalAt(x, z, n)
        if (y <= 10) continue
        const rd = sampleGrid(data, data.roadDist, x, z)
        if (rd < 12) continue
        const cover = evalTerrainSnowCover(makeSnowQuery({
          x, y, z, nx: n.x, ny: n.y, nz: n.z,
          look: rev2Settings.look, snowHeight: sh, summit: data.layout.summitHeight,
          zoneTop: zt, alpineAscent: true, alpineRelief: 4, alpineRev: rev,
          cavity: sampleCavity(cav, data.size, data.cell, x, z),
          roadDist: rd, useF16: true,
        }))
        if (cover >= SNOW_SURFACE_THRESHOLD && (!best || cover > best.cover)) best = { x, y, z, cover }
      }
    }
    expect(best).not.toBeNull()

    const mockRev2Terrain: DustTerrain & Terrain = {
      size: data.size,
      heightAt: (x: number, z: number) => sampler.heightAt(x, z),
      surfaceAt: (x: number, z: number) => {
        const y = sampler.heightAndNormalAt(x, z, n)
        const rd = sampleGrid(data, data.roadDist, x, z)
        const cover = evalTerrainSnowCover(makeSnowQuery({
          x, y, z, nx: n.x, ny: n.y, nz: n.z,
          look: rev2Settings.look, snowHeight: sh, summit: data.layout.summitHeight,
          zoneTop: zt, alpineAscent: true, alpineRelief: 4, alpineRev: rev,
          cavity: sampleCavity(cav, data.size, data.cell, x, z),
          roadDist: rd, useF16: true,
        }))
        return classifySurface({
          look: rev2Settings.look, slope: 1 - n.y, height: y, sea: -10_000, lavaSea: false,
          snowHeight: sh, volcanic: sampleGrid(data, data.volcanic, x, z), roadDist: rd, madeRoad: true,
          alpineRev: rev, zoneTop: zt, snowCover: cover,
        })
      },
      lookIndex: () => rev2Settings.look,
      alpineRevision: () => rev,
      isInsideCavernAt: () => false,
      liquidHeightAt: () => -Infinity,
      liquidKindAt: () => null,
    } as unknown as DustTerrain & Terrain

    const { x, y, z } = best!
    const kind = mockRev2Terrain.surfaceAt!(x, z)
    expect(kind).toBe('snow')

    const snowDust = dustSourceAt(mockRev2Terrain, x, y, z)
    expect(snowDust.surface).toBe('snow')
    expect(snowDust.amount).toBeGreaterThan(0)

    expect(treadStyleFor(rev2Settings.look, kind, false, false)).toBe(TREADS.snow)
    expect(treadStyleFor(rev2Settings.look, kind, false, true)).toBe(PRESSED_SNOW)

    params.set(surfaceGrip.dust.def.id, surfaceGrip.snow.value / 2)
    expect(gripAt(mockRev2Terrain, x, z)).toBeCloseTo(surfaceGrip.snow.value, 5)
  })

  it('keeps mirrored noise functions bounded, responsive to seam shift, and preserves #794 Alpine meadow grass', () => {
    // Both noise mirrors stay finite, bounded, and vary across coordinates.
    let minF16 = Infinity, maxF16 = -Infinity
    let minMx3 = Infinity, maxMx3 = -Infinity
    let minMx2 = Infinity, maxMx2 = -Infinity
    for (let i = -20; i <= 20; i++) {
      const a = fastNoise3Cpu(i * 0.37, i * 0.19, -i * 0.23)
      const b = mxPerlinNoise3Cpu(i * 0.37, i * 0.19, -i * 0.23)
      const c = mxPerlinNoise2Cpu(i * 0.37, -i * 0.29)
      expect(Number.isFinite(a) && Number.isFinite(b) && Number.isFinite(c)).toBe(true)
      minF16 = Math.min(minF16, a); maxF16 = Math.max(maxF16, a)
      minMx3 = Math.min(minMx3, b); maxMx3 = Math.max(maxMx3, b)
      minMx2 = Math.min(minMx2, c); maxMx2 = Math.max(maxMx2, c)
    }
    expect(maxF16 - minF16).toBeGreaterThan(0.4)
    expect(maxMx3 - minMx3).toBeGreaterThan(0.4)
    expect(maxMx2 - minMx2).toBeGreaterThan(0.4)
    expect(Math.max(Math.abs(minF16), Math.abs(maxF16))).toBeLessThanOrEqual(1.2)
    expect(Math.max(Math.abs(minMx3), Math.abs(maxMx3))).toBeLessThanOrEqual(1.2)
    expect(Math.max(Math.abs(minMx2), Math.abs(maxMx2))).toBeLessThanOrEqual(1.2)

    // Seam shift translates classic snow sampling identically to shifting world x/z.
    const a = evalTerrainSnowCover(makeSnowQuery({ x: 420, y: 120, z: 297, snowHeight: 110, seamShiftX: 2048, seamShiftZ: -2048 }))
    const b = evalTerrainSnowCover(makeSnowQuery({ x: 420 + 2048, y: 120, z: 297 - 2048, snowHeight: 110 }))
    expect(a).toBeCloseTo(b, 10)

    // Slope steepness cuts snow off identically to the shader's slope band.
    expect(classicSnowCover(500, 0.5, 100, 0.6, 0, 0, 0, 0)).toBe(0)
    expect(zoneSnowCover(0, 500, 0, 0, 0.3, 0, 600, 0, 0, 0, 0)).toBe(0)

    // #794 preservation: Sierra Alpine rev 1 lakeside meadow at y = 3.1 m has zero snow cover and stays 'grass'.
    const meadowCover = evalTerrainSnowCover(makeSnowQuery({
      x: 10, y: 3.1, z: 24, nx: 0, ny: 0.99, nz: 0,
      look: 2, snowHeight: 136, summit: 630, zoneTop: 630,
      alpineAscent: true, alpineRelief: 4, alpineRev: 1,
    }))
    expect(meadowCover).toBe(0)
    expect(classifySurface({
      look: 2, slope: 0.01, height: 3.1, sea: 0, lavaSea: false,
      snowHeight: 136, volcanic: 0, roadDist: 40, madeRoad: true,
      alpineRev: 1, zoneTop: 630, snowCover: meadowCover,
    })).toBe('grass')
  })
})
