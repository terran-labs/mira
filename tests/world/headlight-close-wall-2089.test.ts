/**
 * Close-range underwater headlights at High+ (`HeadlightSpot`, #2089).
 *
 * Bugs these catch:
 *   - on desktop High/Cinematic/Ultra (and mobile Cinematic/Ultra) where real-time `HeadlightSpot`s
 *     are active, submerged spotlights previously applied the full squared grazing-bed boost
 *     (`mix(1, range.x, far)^2 * range.z` up to ~13x) plus lamp-distance water-transmission
 *     amplification to head-on lake walls with no near-field ceiling, turning pale Alpine lake
 *     walls nearly white (~211, 222, 203 / 255) and flattening their 3D form when viewed up close;
 *   - clamping on perturbed bump normal instead of unperturbed geometric normal would flatten
 *     rock relief on close walls;
 *   - holding back near walls must not darken far underwater seabed reach (20..50 m) or alter
 *     dry-air headlights or introduce a discontinuity at the waterline;
 *   - `HeadlightSpotNode` fails WGSL/GLSL compilation across terrain, cave rock, plain, and
 *     `lampsAsPainted` materials.
 */
import { describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import {
  HeadlightSpot,
  UNDERWATER_GRAZING_NL_END,
  UNDERWATER_GRAZING_NL_START,
  UNDERWATER_NEAR_IRRADIANCE_CAP,
  evalUnderwaterHeadlightGain,
} from '../../src/vehicles/effects/headlightSpot'
import { lampsAsPainted } from '../../src/vehicles/effects/lampDarkGround'
import { LAMP_POSES, SPOT_MATCH, lampRangeScale, underwaterBeam } from '../../src/vehicles/effects/lamps'
import { headlightBrightness, headlightScale } from '../../src/vehicles/effects/headlights'
import { twilightBeamBoost } from '../../src/vehicles/effects/index'
import { postBloomThreshold } from '../../src/fx/post/params'
import { agxDisplay } from '../../src/world/terrain/caves/skyAccessParams'
import { createTerrainMaterial } from '../../src/world/terrain/material'
import { createCaveRock } from '../../src/world/terrain/caves/rockMaterial'
import { presetCell } from '../../src/core/quality'
import { buildStages, shaderScopeErrors } from '../lib/shaderScope'

/** Three.js r187 `getDistanceAttenuation` with `decay = 1` (SPOT_DECAY). */
function spotDistAtten(d: number, cutoff: number): number {
  const ratio = d / cutoff
  const w = Math.max(0, 1 - ratio * ratio * ratio * ratio)
  return (w * w) / Math.max(d, 0.01)
}

/** Previous uncapped underwater multiplier (before #2089), for far-reach preservation checks. */
function legacyUnderwaterGain(lightDist: number, rangeX: number, rangeZ: number, camWater: number, ext: number): number {
  const t = Math.min(1, Math.max(0, (lightDist - 3) / 9))
  const far = t * t * (3 - 2 * t)
  const s = 1 + (rangeX - 1) * far
  const throwGain = s * s * (1 / rangeZ + (1 - 1 / rangeZ) * far)
  const trans = far > 0 && camWater > 0.001
    ? Math.exp(Math.min(3, lightDist * (1 - 1 / rangeX) * far * ext * camWater))
    : 1
  return throwGain * trans
}

function makeTwoSubmergedHeadlights(): HeadlightSpot[] {
  const spots: HeadlightSpot[] = []
  for (const x of [-0.6, 0.6]) {
    const spot = new HeadlightSpot(0xfffde0, 10, 250, Math.PI / 4, 1, 1)
    spot.waterRange.set(2.5, 0, 2.1)
    spot.position.set(x, -11, -1.8)
    spot.target.position.set(x, -12, -26)
    spots.push(spot)
  }
  return spots
}

function makeTerrainMesh(material: T.Material): T.Mesh {
  const geom = new T.PlaneGeometry(16, 16, 2, 2)
  geom.rotateX(-Math.PI / 2)
  const count = geom.attributes.position.count
  geom.setAttribute('volcanic', new T.BufferAttribute(new Float32Array(count), 1))
  geom.setAttribute('road', new T.BufferAttribute(new Float32Array(count).fill(100), 1))
  geom.setAttribute('cavity', new T.BufferAttribute(new Float32Array(count), 1))
  return new T.Mesh(geom, material)
}

function makeCaveMesh(material: T.Material): T.Mesh {
  const geom = new T.BoxGeometry(4, 4, 4)
  const count = geom.attributes.position.count
  geom.setAttribute('cavernData', new T.BufferAttribute(new Float32Array(count * 4), 4))
  geom.setAttribute('caveFill', new T.BufferAttribute(new Float32Array(count), 1))
  geom.setAttribute('caveMouth', new T.BufferAttribute(new Float32Array(count), 1))
  return new T.Mesh(geom, material)
}

describe('close-range underwater headlights at High+ (#2089)', () => {
  const depth = 12
  const rangeX = lampRangeScale(depth)
  const rangeZ = underwaterBeam(depth).gain
  const cutoff = LAMP_POSES.buggy.reach * underwaterBeam(depth).reach
  const ext = 2.3 / 38 // Alpine clear freshwater extinction (~0.0605/m)
  const alpineNightExposure = 2.0 // Alpine sky.exposure 0.2 * autoExposure cap 10
  const buggyTotalIntensity = 1600 * headlightScale().beam * SPOT_MATCH * headlightBrightness.value * twilightBeamBoost(1, alpineNightExposure, 0)

  it('leaves dry-air spotlights exact 1 and transitions continuously across the waterline', () => {
    for (const lightDist of [1, 4, 12, 30]) {
      for (const geomNL of [0.05, 0.5, 0.95]) {
        expect(evalUnderwaterHeadlightGain({
          lightDist, camDist: 4, spotAtten: 0.95, distAtten: spotDistAtten(lightDist, 50),
          geomNL, rangeX: 1, rangeZ: 1, waterLevel: 0, worldY: -1, camWater: 0, ext,
        })).toBe(1)
      }
    }

    // Continuous across shallow submergence rangeX: 1.0 -> 1.04 (no step pop at the waterline).
    let prev = 1
    for (let step = 1; step <= 40; step++) {
      const rx = 1 + step * 0.002
      const rz = 1 + step * 0.002
      const g = evalUnderwaterHeadlightGain({
        lightDist: 4, camDist: 4, spotAtten: 0.95, distAtten: spotDistAtten(4, cutoff),
        geomNL: 0.9, rangeX: rx, rangeZ: rz, waterLevel: 0, worldY: -2, camWater: 1, ext,
      })
      expect(Number.isFinite(g)).toBe(true)
      expect(Math.abs(g - prev), `waterline jump at rangeX=${rx.toFixed(3)}`).toBeLessThan(0.06)
      prev = g
    }
  })

  it('holds close-to-mid pale Alpine lake walls well below white-out and preserves 3D rock relief contrast', () => {
    // High/Cinematic/Ultra desktop tiers all run real-time HeadlightSpots.
    for (const level of [3, 4, 5] as const) {
      expect(presetCell('light.headlights', level, 'desktop')).toBe(true)
    }

    const paleWallAlbedo = 0.46 // Alpine shore / pale granite wall
    const spotAtten = 0.95
    const camDist = 4
    const camFog = Math.exp(-camDist * ext)

    for (const lightDist of [2, 3, 4, 6, 8, 10, 12, 16]) {
      const da = spotDistAtten(lightDist, cutoff)
      const gain = evalUnderwaterHeadlightGain({
        lightDist, camDist, spotAtten, distAtten: da, geomNL: 0.9,
        rangeX, rangeZ, waterLevel: 0, worldY: -depth, camWater: 1, ext,
      })
      // Lamp-side effective underwater geometric irradiance stays bounded by the soft ceiling.
      const camTrans = Math.exp(Math.min(3, Math.min(lightDist, camDist) * (1 - 1 / rangeX) * (lightDist <= 3 ? 0 : lightDist >= 12 ? 1 : ((lightDist - 3) / 9) ** 2 * (3 - 2 * (lightDist - 3) / 9)) * ext))
      const geomIrr = spotAtten * da * (rangeZ * gain / camTrans) * 0.9
      expect(geomIrr, `geomIrr at ${lightDist} m`).toBeLessThanOrEqual(UNDERWATER_NEAR_IRRADIANCE_CAP + 1e-6)

      // Ridge (bumpNL = 0.95) vs trough (bumpNL = 0.55) on the same steep wall (geomNL = 0.9):
      // exposed radiance stays far below post.bloomThreshold and never washes out to near-white.
      const radHi = buggyTotalIntensity * da * (rangeZ * gain) * (spotAtten * 0.95 / Math.PI) * paleWallAlbedo
      const radLo = buggyTotalIntensity * da * (rangeZ * gain) * (spotAtten * 0.55 / Math.PI) * paleWallAlbedo
      const exposedHi = radHi * camFog * alpineNightExposure
      const exposedLo = radLo * camFog * alpineNightExposure
      expect(exposedHi, `exposed radiance at ${lightDist} m`).toBeLessThan(postBloomThreshold.def.default * 0.5)
      expect(exposedHi / exposedLo, `bump relief ratio at ${lightDist} m`).toBeCloseTo(0.95 / 0.55, 6)

      const srgbHi = 255 * agxDisplay(exposedHi)
      const srgbLo = 255 * agxDisplay(exposedLo)
      expect(srgbHi, `AgX sRGB peak on pale wall at ${lightDist} m`).toBeLessThan(190)
      expect(srgbHi - srgbLo, `AgX rock relief contrast at ${lightDist} m`).toBeGreaterThanOrEqual(20)
    }
  })

  it('never amplifies underwater light beyond zero-water radiance when the camera inspects a wall up close', () => {
    for (const lightDist of [8, 12, 20, 35, 50]) {
      const da = spotDistAtten(lightDist, cutoff)
      const nearCam = evalUnderwaterHeadlightGain({
        lightDist, camDist: 4, spotAtten: 0.95, distAtten: da, geomNL: 0.9,
        rangeX, rangeZ, waterLevel: 0, worldY: -depth, camWater: 1, ext,
      })
      const behindCar = evalUnderwaterHeadlightGain({
        lightDist, camDist: lightDist + 8, spotAtten: 0.95, distAtten: da, geomNL: 0.9,
        rangeX, rangeZ, waterLevel: 0, worldY: -depth, camWater: 1, ext,
      })
      // Camera close to the wall receives strictly less transmission boost than behind the car.
      expect(nearCam, `nearCam < behindCar at ${lightDist} m`).toBeLessThan(behindCar)
      // At equal camera distance >= lightDist, behind-car transmission matches full sight path.
      const behindFurther = evalUnderwaterHeadlightGain({
        lightDist, camDist: lightDist + 20, spotAtten: 0.95, distAtten: da, geomNL: 0.9,
        rangeX, rangeZ, waterLevel: 0, worldY: -depth, camWater: 1, ext,
      })
      expect(behindFurther).toBeCloseTo(behindCar, 9)
    }
  })

  it('preserves far underwater seabed reach (20..50 m) and grazing-bed throw gain', () => {
    const restH = LAMP_POSES.buggy.restHeight
    for (const lightDist of [20, 30, 50]) {
      const da = spotDistAtten(lightDist, cutoff)
      const geomNL = restH / lightDist
      expect(geomNL).toBeLessThan(UNDERWATER_GRAZING_NL_START)
      const gain = evalUnderwaterHeadlightGain({
        lightDist, camDist: lightDist + 8, spotAtten: 0.95, distAtten: da, geomNL,
        rangeX, rangeZ, waterLevel: 0, worldY: -depth, camWater: 1, ext,
      })
      const legacy = legacyUnderwaterGain(lightDist, rangeX, rangeZ, 1, ext)
      // Far flat seabed retains >= 95% of its legacy throw gain and transmission reach.
      expect(gain / legacy, `far seabed retention at ${lightDist} m`).toBeGreaterThanOrEqual(0.95)
      expect(gain / legacy, `never exceeds legacy at ${lightDist} m`).toBeLessThanOrEqual(1 + 1e-6)
    }

    // Grazing-to-steep incidence transition is strictly monotonic (steep walls never get more gain than flat beds).
    let prev = Infinity
    for (const geomNL of [0.05, UNDERWATER_GRAZING_NL_START, 0.35, UNDERWATER_GRAZING_NL_END, 0.95]) {
      const gain = evalUnderwaterHeadlightGain({
        lightDist: 12, camDist: 12, spotAtten: 0.95, distAtten: spotDistAtten(12, cutoff),
        geomNL, rangeX, rangeZ, waterLevel: 0, worldY: -depth, camWater: 1, ext,
      })
      expect(gain).toBeLessThanOrEqual(prev + 1e-9)
      prev = gain
    }
  })

  it('compiles HeadlightSpot across terrain, cave rock, plain, and lampsAsPainted materials in WGSL and GLSL', () => {
    const spots = makeTwoSubmergedHeadlights()
    const terrain = createTerrainMaterial()
    const cave = createCaveRock(terrain)
    const plainMat = new T.MeshStandardNodeMaterial({ color: 0x8a8782 })
    const animalMat = lampsAsPainted(new T.MeshStandardNodeMaterial({ color: 0x222222 }))
    const terrainMesh = makeTerrainMesh(terrain.material)
    const caveMesh = makeCaveMesh(cave.material)
    const plainMesh = new T.Mesh(new T.BoxGeometry(1, 1, 1), plainMat)
    const animalMesh = new T.Mesh(new T.BoxGeometry(1, 1, 1), animalMat)

    try {
      for (const [label, look, lava, snow] of [
        ['Alpine', 2, false, 120],
        ['Glacial', 4, false, 30],
        ['Volcanic', 0, true, 1e6],
      ] as const) {
        terrain.setLook(look, lava, lava, snow)
        for (const [Builder, lang] of [[T.WGSLNodeBuilder, 'wgsl'], [T.GLSLNodeBuilder, 'glsl']] as const) {
          const st = buildStages(terrainMesh, Builder, spots)
          expect(shaderScopeErrors(st.vertex, st.fragment, lang), `${label} terrain (${lang})`).toEqual([])
        }
      }

      for (const [Builder, lang] of [[T.WGSLNodeBuilder, 'wgsl'], [T.GLSLNodeBuilder, 'glsl']] as const) {
        const caveSt = buildStages(caveMesh, Builder, spots)
        expect(shaderScopeErrors(caveSt.vertex, caveSt.fragment, lang), `cave-rock (${lang})`).toEqual([])
        const plainSt = buildStages(plainMesh, Builder, spots)
        expect(shaderScopeErrors(plainSt.vertex, plainSt.fragment, lang), `plain (${lang})`).toEqual([])
        const animalSt = buildStages(animalMesh, Builder, spots)
        expect(shaderScopeErrors(animalSt.vertex, animalSt.fragment, lang), `animal (${lang})`).toEqual([])
      }
    } finally {
      terrainMesh.geometry.dispose()
      caveMesh.geometry.dispose()
      plainMesh.geometry.dispose()
      animalMesh.geometry.dispose()
      plainMat.dispose()
      animalMat.dispose()
      cave.dispose()
      terrain.dispose()
      for (const spot of spots) spot.dispose()
    }
  })
})
