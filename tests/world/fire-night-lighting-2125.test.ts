/**
 * Issue #2125: Fire / Volcanic dusk & night lighting imbalance (vehicle collapses pitch black
 * while terrain washes out bright & flat).
 *
 * Verifies:
 *  - Fire ground microfacet sky return (`fireSkyReturn`) preserves midday obsidian glass while
 *    preventing dusk/sunset/night washout and double-stacking above `outdoorMinimum`.
 *  - Vehicles (paint, trim, tyres) stay coherently readable outdoors on Fire at dusk (`sunY = 0.24`,
 *    Seed 882876) and deep night (`sunY = -0.25`) through Fire's steep `BIOME_LOOKS.volcanic`
 *    contrast S-curve (`0.82`) and AgX tone map, without glowing from within.
 *  - Both the elevated vehicle dusk/night fill (`vehicleDuskFill`) and Fire IBL lift (`envLift`)
 *    are strictly scoped to Fire outdoors: strictly 0 / 1 on every non-Fire biome at day, dusk,
 *    and deep night, and attenuated cleanly to 0 / 1 inside caves on every world (including Fire).
 *  - Updated WGSL/GLSL shaders for both `fireGroundLighting` and `addNightReadability` compile
 *    with zero scope errors.
 */
import * as THREE from 'three/webgpu'
import { float, vec3 } from 'three/tsl'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { applyChannelDefaults, params } from '../../shared/params'
import type { Game } from '../../src/core/Game'
import { BIOME_LOOKS, gradeFor, shadowToeNow } from '../../src/fx/post/looks'
import { postShadowToe, postToneMap } from '../../src/fx/post/params'
import { OMEGA_COLOURS } from '../../src/vehicles/omega/omegaBody'
import {
  addNightReadability,
  fireVehicleDuskReadability,
  vehicleFireFillLevel,
  vehicleNightFillRadiance,
  vehicleNightFillScale,
} from '../../src/vehicles/skins/nightReadability'
import { fireVehicleEnvLift, showroomLights } from '../../src/vehicles/skins/showroomLights'
import { createEnvironment } from '../../src/world/Environment'
import { applyPlanet, PLANETS } from '../../src/world/planets'
import * as orbit from '../../src/world/sky/ephemeris'
import { luminance } from '../../src/world/sky/skyMath'
import { NIGHT_SKY_DIR_Y } from '../../src/world/sky/starlightNight'
import type { Terrain } from '../../src/world/Terrain'
import { skyAccessLight } from '../../src/world/terrain/caves/skyAccessNodes'
import {
  CAVE_MIN_EDGE,
  caveMinimum,
  exposedForShown,
  nightGroundMinimum,
  nightGroundRelief,
  nightLightOnFace,
  nightMinimumShare,
  nightReliefOnFace,
  openGroundTarget,
  openMinimumTint,
  shownFor,
} from '../../src/world/terrain/caves/skyAccessParams'
import { fireGroundLighting, fireSkyReturn } from '../../src/world/terrain/fireReflection'
import { validateShaderMesh } from '../lib/shaderScope'

type WorldId = keyof typeof BIOME_LOOKS

function linearRgb(hex: number): [number, number, number] {
  const c = new THREE.Color(hex)
  return [c.r, c.g, c.b]
}

function makeEnv(world: WorldId, seed = 882876) {
  applyPlanet(world, seed, { timeOfDay: 12 })
  params.set('sun.dayLength', 0)
  let sunY = 0.8
  const spy = vi.spyOn(orbit, 'surfaceSky').mockImplementation((_id, _t, _h, _lat, _az, sun) => {
    sun.splice(0, 3, Math.sqrt(Math.max(0, 1 - sunY * sunY)), sunY, 0)
    return []
  })
  const scene = new THREE.Scene()
  const renderer = { toneMappingExposure: 1 }
  const env = createEnvironment(
    { scene, camera: new THREE.PerspectiveCamera(), renderer, worldDrawDue: () => false } as unknown as Game,
    { size: 2048, heightAt: () => 80, summit: () => ({ x: 0, rimHeight: 540, z: 0 }) } as unknown as Terrain,
  )
  const sun = scene.children.find((o): o is THREE.DirectionalLight => o instanceof THREE.DirectionalLight)!
  const hemi = scene.children.find((o): o is THREE.HemisphereLight => o instanceof THREE.HemisphereLight)!
  const look = gradeFor(BIOME_LOOKS[world], 1, { contrast: 0, saturation: 1, warmth: 0 })
  const baseGrade = { gain: luminance(look.gain), lift: luminance(look.lift), contrast: look.contrast }
  const tone = Number(postToneMap.def.default)

  const sample = (y: number) => {
    sunY = y
    for (let i = 0; i < 12; i++) env.update!(1, 0)
    const exposure = renderer.toneMappingExposure
    const grade = { ...baseGrade, toe: shadowToeNow(Number(postShadowToe.def.default), y, 1) }
    const skyL = luminance([hemi.color.r, hemi.color.g, hemi.color.b]) / Math.PI
    const bounceL = luminance([hemi.groundColor.r, hemi.groundColor.g, hemi.groundColor.b]) / Math.PI
    const directLum = luminance([sun.color.r, sun.color.g, sun.color.b])
    const isNightKey = skyAccessLight.keyIsSky > 0
    const directY = isNightKey ? NIGHT_SKY_DIR_Y : Math.max(0, y)
    const directOnGround = (directLum * directY) / Math.PI
    const floor = Math.max(skyAccessLight.night, skyAccessLight.duskFloor)
    const snapSky = skyAccessLight.sky
    const snapBounce = skyAccessLight.bounce
    const snapKeyDirY = skyAccessLight.keyDir.y
    const snapNight = skyAccessLight.night
    const snapDuskFloor = skyAccessLight.duskFloor
    const snapGroundLight = skyAccessLight.groundLight
    const snapKey = skyAccessLight.key
    const snapMoonUp = skyAccessLight.moonUp
    const snapHeadlight = Number(scene.userData.headlightLevel ?? 0)
    const snapFireLevel = vehicleFireFillLevel(scene)
    const snapEnvLift = Number(showroomLights.envLift.value ?? 1)
    const minExposed = exposedForShown(
      openGroundTarget(nightGroundMinimum.def.default, caveMinimum.def.default),
      grade,
      tone,
    )
    const openMinK = floor > 0 ? (floor * minExposed) / (CAVE_MIN_EDGE * exposure) : 0
    const form = 0.87
    const display = (rad: number) => 255 * shownFor(rad * exposure, grade, tone)

    const terrainDisplay = (albedo: number, shaded: boolean) => {
      const diff = albedo * (directOnGround * (shaded ? 0.14 : 1) + skyL * (shaded ? 0.52 : 1))
      const nLight = nightLightOnFace(1, isNightKey ? NIGHT_SKY_DIR_Y : 0, skyL, bounceL, snapKey)
      const litRatio = openMinK > 0 ? (albedo * nLight) / Math.max(openMinK * form, 1e-9) : Infinity
      const floorShare = openMinK > 0
        ? nightMinimumShare(albedo, litRatio, nightGroundRelief.def.default, nightReliefOnFace(1, nLight, snapGroundLight))
        : 0
      const outdoorFloor = openMinK * form * floorShare
      let fireExtra = 0
      if (world === 'volcanic') {
        const sr = fireSkyReturn(
          snapSky,
          snapBounce,
          snapKeyDirY,
          snapNight,
          snapDuskFloor,
          snapGroundLight,
          exposure,
        )
        const body = Math.sqrt(Math.min(0.053, albedo))
        const response = 1 * 0.52 + 0.52 + 0.25 * 0.29
        const hillShare = shaded ? 0.52 : 1
        const target = sr * body * response * hillShare
        const floorSeen = openMinK * CAVE_MIN_EDGE
        fireExtra = Math.max(0, target - (diff + floorSeen))
      }
      return display(diff + fireExtra + outdoorFloor)
    }

    const vehicleDisplay = (
      hex: number,
      metalness: number,
      up: number,
      edge: number,
      shaded: boolean,
      groundBounceScale = 1,
      openAir = 1,
      includeFireFill = true,
    ) => {
      const rgb = linearRgb(hex)
      const diffAlb = luminance(rgb) * (1 - metalness)
      const directPart = shaded ? 0 : diffAlb * directOnGround
      const skyPart = skyL * (shaded ? 0.52 : 1)
      const bouncePart = bounceL * (shaded ? groundBounceScale : 1)
      const hemiRad = diffAlb * (bouncePart + (skyPart - bouncePart) * up)
      // Baseline nightFill (shipped formula):
      const baseFillRad = snapHeadlight > 0
        ? luminance(rgb) * snapHeadlight * 0.025 + (0.2126 * 0.009 + 0.7152 * 0.012 + 0.0722 * 0.018) * edge * edge * snapHeadlight
        : 0
      // Fire-only outdoor fill:
      const fireScale = includeFireFill ? vehicleNightFillScale(snapFireLevel, exposure, grade, tone) : 0
      const tint: [number, number, number] = [
        openMinimumTint(0, snapMoonUp),
        openMinimumTint(1, snapMoonUp),
        openMinimumTint(2, snapMoonUp),
      ]
      const fireFillRad = includeFireFill ? luminance(vehicleNightFillRadiance(rgb, up, edge, fireScale, tint, openAir)) : 0
      return display(directPart + hemiRad + Math.max(baseFillRad, fireFillRad))
    }

    return {
      exposure,
      headlightLevel: snapHeadlight,
      vehicleDuskFill: snapFireLevel,
      envLift: snapEnvLift,
      terrainDisplay,
      vehicleDisplay,
    }
  }

  return { scene, sample, end: () => { env.dispose?.(); spy.mockRestore() } }
}

afterEach(() => {
  vi.restoreAllMocks()
  applyChannelDefaults('production')
  applyPlanet('volcanic', 1)
})

describe('Fire / Volcanic dusk & night vehicle-to-terrain lighting balance (#2125)', () => {
  it('keeps fireSkyReturn bounded in exposed units across dusk, sunset, and deep night while preserving midday obsidian', () => {
    const noon = fireSkyReturn(0.55, 0.55, 0.8, 0, 0, 0.55, 0.39)
    const dusk = fireSkyReturn(0.51, 0.53, 0.24, 0, 0.68, 0.51, 0.49)
    const sunset = fireSkyReturn(0.54, 0.52, 0.05, 0.84, 1.11, 0.54, 0.44)
    const night = fireSkyReturn(0.003, 0.001, 0.5, 1, 1, 0.051, 2.26)

    expect(noon).toBeCloseTo(0.25, 4)
    // Exposed return dims strictly from midday through dusk, sunset, and midnight without hitting zero.
    expect(dusk * 0.49).toBeLessThan(noon * 0.39)
    expect(sunset * 0.44).toBeLessThan(dusk * 0.49)
    expect(night * 2.26).toBeLessThan(sunset * 0.44)
    expect(night * 2.26).toBeGreaterThan(0)
    // Non-finite inputs stay safely zero/finite.
    expect(Number.isFinite(fireSkyReturn(NaN, Infinity, NaN, NaN, NaN, NaN, NaN))).toBe(true)
    expect(fireSkyReturn(NaN, 0, 0, 0, 0, 0, 0)).toBe(0)
  })

  it('reproduces Fire Seed 882876 at dusk (sunY = 0.24) and deep night (sunY = -0.25) with coherent terrain and readable Omega', () => {
    const env = makeEnv('volcanic', 882876)
    try {
      const noon = env.sample(0.8)
      const dusk = env.sample(0.24)
      const sunset = env.sample(0.05)
      const night = env.sample(-0.25)

      // Midday stays untouched for vehicles and keeps hill-shadow relief on Fire terrain.
      expect(noon.vehicleDuskFill).toBe(0)
      const noonLit = noon.terrainDisplay(0.025, false)
      const noonShaded = noon.terrainDisplay(0.025, true)
      const noonOmegaLit = noon.vehicleDisplay(OMEGA_COLOURS.paint, 0.25, 0.5, 0.4, false)
      const noonWhiteLit = noon.vehicleDisplay(0xe0e0e0, 0.25, 0.5, 0.4, false)
      expect(noonLit).toBeGreaterThan(noonShaded)

      // Coherent Fire outdoor IBL lift against Fire ground's FIRE_REFLECTION = 1 / 0.15:
      // default weather sits between heavy storm ash and clear sky, while clear sky reaches full lift.
      expect(fireVehicleEnvLift(0, 0)).toBe(1)
      expect(fireVehicleEnvLift(1, 1)).toBeGreaterThan(1)
      expect(fireVehicleEnvLift(1, 0)).toBeGreaterThan(fireVehicleEnvLift(1, 1))
      expect(dusk.envLift).toBeGreaterThan(fireVehicleEnvLift(1, 1))
      expect(dusk.envLift).toBeLessThanOrEqual(fireVehicleEnvLift(1, 0))
      params.set('weather.storminess', 0)
      const clearDuskLift = env.sample(0.24).envLift
      params.set('weather.storminess', 0.9)
      const stormDuskLift = env.sample(0.24).envLift
      params.set('weather.storminess', 0.5)
      expect(clearDuskLift).toBeCloseTo(fireVehicleEnvLift(1, 0), 3)
      expect(stormDuskLift).toBeLessThan(dusk.envLift)
      expect(stormDuskLift).toBeGreaterThan(1)

      // Dusk (sunY = 0.24, exact owner shot): Fire terrain stays darker than midday and keeps
      // hill-shadow relief, while Omega paint, upper rim, and tyres stay readable above shadowed
      // ground even under #1842-style reduced ground bounce.
      const duskTerrLit = dusk.terrainDisplay(0.025, false)
      const duskTerrShaded = dusk.terrainDisplay(0.025, true)
      expect(duskTerrLit).toBeLessThan(noonLit)
      expect(duskTerrShaded).toBeLessThan(duskTerrLit)

      const duskOmegaBeta = dusk.vehicleDisplay(OMEGA_COLOURS.paint, 0.25, 0.5, 0.4, true, 1)
      const duskOmegaShadedBounce = dusk.vehicleDisplay(OMEGA_COLOURS.paint, 0.25, 0.5, 0.4, true, 0.3)
      const duskOmegaNoFire = dusk.vehicleDisplay(OMEGA_COLOURS.paint, 0.25, 0.5, 0.4, true, 0.3, 1, false)
      const duskOmegaRim = dusk.vehicleDisplay(OMEGA_COLOURS.paint, 0.25, 0.75, 0.85, true, 0.3)
      const duskTyre = dusk.vehicleDisplay(0x171b20, 0, 0.45, 0.5, true, 0.3)
      const duskTyreNoFire = dusk.vehicleDisplay(0x171b20, 0, 0.45, 0.5, true, 0.3, 1, false)
      const duskWhite = dusk.vehicleDisplay(0xe0e0e0, 0.25, 0.5, 0.4, true, 0.3)

      expect(duskOmegaBeta).toBeGreaterThan(duskTerrLit)
      expect(duskOmegaShadedBounce).toBeGreaterThan(duskTerrShaded)
      expect(duskOmegaShadedBounce).toBeGreaterThan(duskOmegaNoFire)
      expect(duskOmegaShadedBounce).toBeLessThan(noonOmegaLit)
      expect(duskOmegaRim).toBeGreaterThan(duskOmegaShadedBounce)
      expect(duskTyre).toBeGreaterThan(duskTyreNoFire)
      expect(duskTyre).toBeLessThan(duskOmegaShadedBounce)
      expect(duskWhite).toBeLessThan(noonWhiteLit)

      // Sunset (sunY = 0.05): zero washout spike brighter than midday.
      expect(sunset.terrainDisplay(0.025, false)).toBeLessThan(noonLit)

      // Deep night (sunY = -0.25): Fire terrain stays darker than noon while remaining visible,
      // Omega lifts cleanly above shadowed ground without outshining midday, and Fire's fill adds
      // at most a few levels to white paint over the same car without it.
      const nightTerrLit = night.terrainDisplay(0.025, false)
      const nightTerrShaded = night.terrainDisplay(0.025, true)
      const nightOmega = night.vehicleDisplay(OMEGA_COLOURS.paint, 0.25, 0.5, 0.4, true, 0.3)
      const nightOmegaNoFire = night.vehicleDisplay(OMEGA_COLOURS.paint, 0.25, 0.5, 0.4, true, 0.3, 1, false)
      const nightOmegaRim = night.vehicleDisplay(OMEGA_COLOURS.paint, 0.25, 0.75, 0.85, true, 0.3)
      const nightTyre = night.vehicleDisplay(0x171b20, 0, 0.45, 0.5, true, 0.3)
      const nightTyreNoFire = night.vehicleDisplay(0x171b20, 0, 0.45, 0.5, true, 0.3, 1, false)
      const nightWhite = night.vehicleDisplay(0xe0e0e0, 0.25, 0.5, 0.4, true, 0.3)
      const nightWhiteNoFire = night.vehicleDisplay(0xe0e0e0, 0.25, 0.5, 0.4, true, 0.3, 1, false)

      expect(nightTerrLit).toBeLessThan(noonLit)
      expect(nightTerrShaded).toBeGreaterThan(0)
      expect(nightTerrShaded).toBeLessThanOrEqual(nightTerrLit)
      expect(nightOmega).toBeGreaterThan(nightTerrShaded)
      expect(nightOmega).toBeGreaterThan(nightOmegaNoFire)
      expect(nightOmega).toBeLessThan(noonOmegaLit)
      expect(nightOmegaRim).toBeGreaterThan(nightOmega)
      expect(nightTyre).toBeGreaterThan(nightTyreNoFire)
      expect(nightTyre).toBeLessThan(nightOmega)
      expect(nightWhite - nightWhiteNoFire).toBeLessThanOrEqual(4)
      expect(nightWhite).toBeLessThan(noonWhiteLit)

      // Deep inside a Fire cave (openAir = 0): Fire's outdoor fill drops strictly to 0.
      expect(vehicleNightFillRadiance(linearRgb(OMEGA_COLOURS.paint), 0.5, 0.4, 1, [1, 1, 1], 0)).toEqual([0, 0, 0])
      expect(fireVehicleDuskReadability(-0.25, 1, 0)).toBe(0)
      expect(fireVehicleDuskReadability(0.24, 1, 0)).toBe(0)
    } finally {
      env.end()
    }
  })

  it('keeps non-Fire biomes and caves strictly untouched (zero Fire fill, neutral envLift = 1) at day, dusk, and deep night', () => {
    // Pure helper checks: non-Fire always 0, caves always 0, Fire noon 0, Fire dusk/night > 0.
    expect(fireVehicleDuskReadability(0.24, 0, 1)).toBe(0)
    expect(fireVehicleDuskReadability(-0.25, 0, 1)).toBe(0)
    expect(fireVehicleDuskReadability(0.8, 1, 1)).toBe(0)
    expect(fireVehicleDuskReadability(0.24, 1, 0)).toBe(0)
    expect(fireVehicleDuskReadability(-0.25, 1, 0)).toBe(0)
    expect(fireVehicleDuskReadability(0.24, 1, 1)).toBeGreaterThan(0)
    expect(fireVehicleDuskReadability(-0.25, 1, 1)).toBe(1)

    // Every non-Fire planet has vehicleDuskFill === 0 and envLift === 1 at day, dusk, AND deep night.
    for (const planet of PLANETS) {
      if (planet.id === 'volcanic') continue
      const worldId = planet.id as WorldId
      if (!(worldId in BIOME_LOOKS)) continue
      const env = makeEnv(worldId, 42)
      try {
        for (const y of [0.8, 0.24, -0.25]) {
          const s = env.sample(y)
          expect(s.vehicleDuskFill, `${planet.id} sunY=${y} vehicleDuskFill`).toBe(0)
          expect(s.envLift, `${planet.id} sunY=${y} envLift`).toBe(1)
        }
      } finally {
        env.end()
      }
    }
    expect(Number(showroomLights.envLift.value)).toBe(1)
  })

  it('compiles updated fireGroundLighting and addNightReadability shaders cleanly across WGSL and GLSL', () => {
    const terrainMat = new THREE.MeshStandardNodeMaterial({ color: 0x181714, roughness: 0.4 })
    terrainMat.setupLightingModel = fireGroundLighting(float(1), float(1), vec3(0, 0, 0))
    const terrainMesh = new THREE.Mesh(new THREE.PlaneGeometry(4, 4), terrainMat)
    expect(validateShaderMesh(terrainMesh)).toEqual([])
    terrainMesh.geometry.dispose()
    terrainMat.dispose()

    const vehicleGroup = new THREE.Group()
    const paintMat = new THREE.MeshStandardNodeMaterial({ color: OMEGA_COLOURS.paint, roughness: 0.72, metalness: 0.25 })
    const vehicleMesh = new THREE.Mesh(new THREE.BoxGeometry(2, 1, 4), paintMat)
    vehicleGroup.add(vehicleMesh)
    addNightReadability(vehicleGroup)
    expect(validateShaderMesh(vehicleMesh)).toEqual([])
    vehicleMesh.geometry.dispose()
    paintMat.dispose()
  })
})
