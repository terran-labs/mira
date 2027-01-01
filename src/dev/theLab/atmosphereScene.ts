/**
 * Live 3D WebGPU/WebGL atmosphere preview stage for The Forge Atmospheric Studies (#686).
 *
 * Drives the real AlienSkyMesh planetary atmosphere shell, night-side airglow limb, biome-tinted
 * cloud layer, curved horizon, terrain + sea/lava surface, and heightFog + aerial perspective so
 * ground, flight, ridge, and 700 m orbital night-limb views match live gameplay optics.
 */
import * as T from 'three/webgpu'
import { attribute, uniform } from 'three/tsl'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { deferTextureDispose } from '../../core/textureLifecycle'
import { params } from '../../../shared/params'
import {
  aerialMie,
  aerialRayleigh,
  aerialScattering,
  skyAtmoSunPath,
  skyNightGlow,
  skyNightGlowHue,
  skyNightGlowPlanetshine,
  skyOrbitGlow,
  skyUpperDaylight,
  skyUpperDaylightFrom,
  skyUpperDaylightTo,
} from '../../../shared/previewParams'
import { createLavaMaterial } from '../../fx/material'
import { FLAT_CLOUD_FILL, nightAmbientShare } from '../../fx/post/cloudLook'
import { applyCurve, curveFactor, setWorldLowest, updateCurve } from '../../world/curve'
import type { PlanetRecipe } from '../../world/planetRecipes'
import { AlienSkyMesh } from '../../world/sky/AlienSkyMesh'
import { aerialLive, updateAerialLive } from '../../world/sky/aerialPerspective'
import { atmoShade, writeAtmoLut, writeAtmoSunLut } from '../../world/sky/atmoNodes'
import {
  ATMO_MIN_ALTITUDE,
  ATMO_POWER,
  airAt,
  airglowTint,
  atmoDiscE,
  atmoLive,
  atmoRadius,
  atmoSunlight,
  createAtmoState,
  duskTint,
  limbSine,
  nightGlowColour,
  orbitGlowScale,
  planetshineColour,
  skyFloorHeight,
  skyGroundRadius,
  sunPathPin,
  updateAtmoState,
  upperDaylightLift,
} from '../../world/sky/planetaryAtmo'
import {
  TWILIGHT_LEVEL,
  autoExposure,
  betaM,
  betaR,
  glowTint,
  horizonColors,
  luminance,
  nightAmount,
  nightTint,
  sanitizeRGB,
  DEFAULT_DAYLIGHT, DEFAULT_LATITUDE, SUMMER_DECLINATION,
  sunDirection as computeSunDirection,
  sunE,
  sunlightColor,
  twilightAmount,
  twilightTint,
  type RGB,
  type Vec3,
} from '../../world/sky/skyMath'
import {
  cloudCoverage,
  currentSkyParams,
  fogDensity,
  skyAtmoDensity,
  skyAtmoHeight,
  skyAtmoRaySteps,
  skyAurora,
  skyAutoExposure,
  skyExposure,
  skyStars,
} from '../../world/sky/skyParams'
import { brightestSunHeight, limbClearance, terminatorLive } from '../../world/sky/terminator'
import { createTerrainMaterial } from '../../world/terrain/material'
import { paletteFor } from '../../world/terrain/palettes'
import { HeightSampler } from '../../world/terrain/sampler'
import { createWaterSurface } from '../../world/water/surface'
import { heightFog, updateFogLighting, weatherFog } from '../../world/weather/fog'
import { atmosphereValue } from '../../world/weather/params'
import type { AtmosphereCameraId, CloudTintPair } from './atmospherePresets'
import { waitForLabRelease } from './lifetime'
import { manifestSpecimen } from './manifestation'
import type { studyTerrain } from './planetTerrain'

export interface AtmosphereSceneHandle {
  display(result: ReturnType<typeof studyTerrain>, planet: PlanetRecipe, reset: boolean, pose?: number[]): void
  view(id: AtmosphereCameraId, snap?: boolean, pose?: number[]): void
  setHour(hour: number): void
  setCloudTint(tint: CloudTintPair): void
  refreshLighting(): void
}

const DEFAULT_WORLD_SIZE = 2048
const ORBIT_ALTITUDE = 695

export async function createAtmosphereScene(
  landscape: HTMLElement,
  webgl: boolean,
  onOrbit: (pose: string) => void,
  signal: AbortSignal,
): Promise<AtmosphereSceneHandle | undefined> {
  const renderer = new T.WebGPURenderer({ antialias: true, forceWebGL: webgl })
  const canvas = renderer.domElement
  canvas.tabIndex = 0
  canvas.setAttribute(
    'aria-label',
    'Interactive 3D planetary atmosphere study. Drag to orbit, scroll to zoom, or use W A S D and Q E to fly.',
  )
  landscape.prepend(canvas)
  const disposeRenderer = () => waitForLabRelease(signal, renderer.dispose())
  signal.addEventListener('abort', disposeRenderer, { once: true })
  await renderer.init()
  if (signal.aborted) return
  signal.removeEventListener('abort', disposeRenderer)
  canvas.dataset.backend = renderer.backend.constructor.name
  renderer.toneMapping = T.AgXToneMapping
  renderer.shadowMap.enabled = true

  const scene = new T.Scene()
  const camera = new T.PerspectiveCamera(46, 1, 0.3, 22000)
  const orbit = new OrbitControls(camera, canvas)
  orbit.maxPolarAngle = Math.PI * 0.92
  orbit.minDistance = 4
  orbit.maxDistance = 4200
  orbit.addEventListener('end', () =>
    onOrbit([...camera.position.toArray(), ...orbit.target.toArray()].map((x) => x.toFixed(2)).join(',')),
  )

  const ground = createTerrainMaterial()
  ground.setDetail(0.6)
  const lava = createLavaMaterial({ far: true })
  const magma = createLavaMaterial()
  const water = createWaterSurface('still')
  magma.material.maskNode = attribute<'float'>('molten', 'float').greaterThan(0.27)

  applyCurve(ground.material)
  applyCurve(lava.material)
  applyCurve(magma.material)
  applyCurve(water.material)

  const terrain = new T.Mesh(new T.BufferGeometry(), ground.material as T.Material)
  const flow = new T.Mesh(new T.BufferGeometry(), magma.material as T.Material)
  const oceanGeom = new T.PlaneGeometry(DEFAULT_WORLD_SIZE, DEFAULT_WORLD_SIZE, 72, 72).rotateX(-Math.PI / 2)
  const ocean = new T.Mesh(oceanGeom, lava.material as T.Material)
  const sky = new AlienSkyMesh()
  sky.scale.setScalar(19000)

  const key = new T.DirectionalLight()
  const fill = new T.HemisphereLight()
  terrain.castShadow = terrain.receiveShadow = true
  key.castShadow = true
  key.shadow.autoUpdate = false
  key.shadow.mapSize.set(1536, 1536)
  Object.assign(key.shadow.camera, { left: -760, right: 760, top: 760, bottom: -760, near: 10, far: 4200 })
  key.shadow.normalBias = 1.6
  key.shadow.camera.updateProjectionMatrix()

  const sunVec = new T.Vector3(0, 1, 0)
  const sunAxis = new T.Vector3(0, 1, 0)
  const fogColorU = uniform(new T.Color(0x646874))
  const fogDensityU = uniform(0.0002)
  const haze = heightFog(fogColorU, fogDensityU, {
    direction: () => sunVec,
    color: () => key.color,
    sky: () => fill.color,
  })
  ;(scene as unknown as { fogNode: unknown }).fogNode = weatherFog(haze)
  scene.add(terrain, flow, ocean, sky, key, key.target, fill)

  const atmo = createAtmoState()
  const prevDust = atmoLive.dust
  atmoLive.dust = atmo.dust
  let atmoTable = NaN
  let atmoSunTable = NaN
  let sampler: HeightSampler | undefined
  let worldSize = DEFAULT_WORLD_SIZE
  let worldLowest = 0
  let dryWorld = false
  let preset: AtmosphereCameraId = 'orbit'
  let hour = DEFAULT_DAYLIGHT.sunrise - .25
  let day = 0.5
  let activeCloudTint: CloudTintPair = { lit: [0.86, 0.38, 0.2], shade: [0.22, 0.12, 0.16] }

  const sunArr: Vec3 = [0, 1, 0]
  const hc = horizonColors(sunArr, currentSkyParams())
  const sunTintRgb: RGB = [1, 1, 1]
  const duskRgb: RGB = [1, 1, 1]
  const glowRgb: RGB = [1, 1, 1]
  const nightRgb: RGB = [0, 0, 0]
  const airglowRgb: RGB = [0, 1, 0.5]
  const shineColor: RGB = [0.72, 0.85, 1]
  const target = new T.Vector3()
  const eye = new T.Vector3()
  let moving = false
  const flight = new Set<string>()
  const forward = new T.Vector3()
  const right = new T.Vector3()

  canvas.addEventListener(
    'keydown',
    (event) => {
      if (!['KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyQ', 'KeyE'].includes(event.code)) return
      event.preventDefault()
      flight.add(event.code)
      moving = false
    },
    { signal },
  )
  canvas.addEventListener(
    'keyup',
    (event) => {
      if (flight.delete(event.code)) {
        onOrbit([...camera.position.toArray(), ...orbit.target.toArray()].map((x) => x.toFixed(2)).join(','))
      }
    },
    { signal },
  )
  canvas.addEventListener('blur', () => flight.clear(), { signal })
  orbit.addEventListener('start', () => {
    moving = false
  })

  function syncAtmosphereAndLight(clockSeconds: number) {
    computeSunDirection(hour, DEFAULT_LATITUDE, 20, sunArr, SUMMER_DECLINATION)
    sunVec.set(sunArr[0], sunArr[1], sunArr[2]).normalize()
    const sp = currentSkyParams()
    const air = Math.max(0, atmosphereValue())
    const airVis = Math.min(1, air)
    const night = nightAmount(sunArr[1])
    day = T.MathUtils.smoothstep(sunArr[1], -0.12, 0.45)

    // Update planetary curve + planetary atmosphere shell uniforms.
    updateCurve(camera.position, worldSize)
    setWorldLowest(worldLowest)
    const altitude = Math.max(camera.position.y, ATMO_MIN_ALTITUDE)
    const radius = atmoRadius(curveFactor())
    const shellHeight = Math.max(200, skyAtmoHeight.value)
    updateAtmoState(atmo, sp, radius, shellHeight, skyAtmoDensity.value, skyAtmoRaySteps.value, skyAtmoSunPath.value)
    if (atmo.lut.ratio !== atmoTable) {
      atmoTable = atmo.lut.ratio
      writeAtmoLut(atmo.lut)
    }
    if (atmo.sunPath > 0 && atmo.sunLut.ratio !== atmoSunTable) {
      atmoSunTable = atmo.sunLut.ratio
      writeAtmoSunLut(atmo.sunLut)
    }

    sky.sunDirection.value.copy(sunVec)
    sky.sunE.value = sunE(sunArr[1])
    sky.betaM.value.fromArray(betaM(sp))
    sky.betaR.value.fromArray(betaR(sp))
    sky.mieDirectionalG.value = sp.mieDirectionalG
    glowTint(sp, glowRgb)
    sky.glowTint.value.set(glowRgb[0], glowRgb[1], glowRgb[2])
    duskTint(sp, duskRgb)
    sky.duskTint.value.set(duskRgb[0], duskRgb[1], duskRgb[2])
    sky.twilightColor.value
      .fromArray(twilightTint(sp))
      .multiplyScalar(twilightAmount(sunArr[1]) * TWILIGHT_LEVEL * airVis)

    const nightSkyRgb = nightTint(sp, nightRgb)
    sky.nightColor.value
      .set(nightSkyRgb[0], nightSkyRgb[1], nightSkyRgb[2])
      .multiplyScalar(night * airVis * 0.08 * sp.nightBrightness)

    // Planetary shell + orbital terminator + night-side limb glow.
    const planetaryOn = air > 0 ? 1 : 0
    atmo.local = atmoLive.local = planetaryOn
    atmoLive.on = planetaryOn
    atmoLive.radius = atmo.shape.radius
    atmoLive.height = atmo.shape.height
    atmoLive.altitude = altitude
    atmoLive.sunPath = atmo.sunPath
    atmoLive.sunPathPin = sunPathPin(altitude, atmo.shape, atmo.sunPath)
    atmoLive.glow = orbitGlowScale(Number(skyOrbitGlow.value), altitude, atmoLive.height)
    airglowTint(sky.betaR.value.toArray() as [number, number, number], airglowRgb)
    nightGlowColour(
      Number(skyNightGlow.value),
      Number(skyNightGlowHue.value),
      airglowRgb,
      altitude,
      atmoLive.height,
      atmoLive.nightGlow,
    )
    // Place a subtle neighbouring world direction opposite the sun so planetshine accents the dark rim.
    atmoLive.planetshineDir[0] = -sunVec.x * 0.8 + 0.25
    atmoLive.planetshineDir[1] = 0.42
    atmoLive.planetshineDir[2] = -sunVec.z * 0.8
    const psLen = Math.hypot(atmoLive.planetshineDir[0], atmoLive.planetshineDir[1], atmoLive.planetshineDir[2]) || 1
    atmoLive.planetshineDir[0] /= psLen
    atmoLive.planetshineDir[1] /= psLen
    atmoLive.planetshineDir[2] /= psLen
    planetshineColour(
      Number(skyNightGlow.value),
      Number(skyNightGlowPlanetshine.value),
      0.7,
      shineColor,
      altitude,
      atmoLive.height,
      atmoLive.planetshine,
    )
    for (let i = 0; i < 3; i++) {
      atmoLive.nightGlow[i] *= atmo.sunScale
      atmoLive.planetshine[i] *= atmo.sunScale
    }
    atmoLive.daylightLift = upperDaylightLift(
      altitude,
      atmo.shape.height,
      skyUpperDaylight.value,
      skyUpperDaylightFrom.value,
      skyUpperDaylightTo.value,
    )
    const skyFloor = skyFloorHeight(dryWorld, worldLowest, ocean.position.y, camera.position.y, atmo.shape.radius, worldSize * 0.5)
    atmoLive.groundRadius = skyGroundRadius(atmo.shape.radius, camera.position.y, skyFloor)
    atmoLive.steps = atmo.steps
    const sunlight = atmoSunlight(sunArr[1], atmo.shape, altitude)
    atmoLive.sunScale = planetaryOn
      ? atmo.sunScale
      : atmo.sunScale * (ATMO_POWER === 1.5 ? sunlight * Math.sqrt(sunlight) : Math.pow(sunlight, ATMO_POWER))
    atmoLive.discE = planetaryOn ? sunE(1) : atmoDiscE(sunArr[1], atmo.shape, altitude)
    atmoLive.planetAir = atmo.air
    atmoLive.limb = limbSine(atmo.shape.radius, altitude)
    atmoLive.air = airAt(altitude, atmo.shape) * atmo.air
    atmoLive.cloudHeight = 320
    atmoLive.tauR[0] = atmo.tauR[0]
    atmoLive.tauR[1] = atmo.tauR[1]
    atmoLive.tauR[2] = atmo.tauR[2]
    atmoLive.tauM[0] = atmo.tauM[0]
    atmoLive.tauM[1] = atmo.tauM[1]
    atmoLive.tauM[2] = atmo.tauM[2]

    // Keep terminatorLive synced for sky shader grading without needing terrain shadow maps.
    terminatorLive.on = planetaryOn
    terminatorLive.camX = camera.position.x
    terminatorLive.camZ = camera.position.z
    terminatorLive.invR = curveFactor()
    terminatorLive.sun[0] = sunVec.x
    terminatorLive.sun[1] = sunVec.y
    terminatorLive.sun[2] = sunVec.z
    terminatorLive.lightSpread = 1
    terminatorLive.duskLift = 0
    terminatorLive.sunLook = 0
    terminatorLive.sunClearance = limbClearance(sunArr[1], altitude, atmo.shape.radius)
    const brightSun = brightestSunHeight(sunArr[1], altitude, atmo.shape.radius)
    terminatorLive.gradeHeight =
      sunArr[1] + (brightSun - sunArr[1]) * (1 - atmoLive.air) * (1 - 0.8 * T.MathUtils.smoothstep(sunArr[1], -0.1, 0.3)) * 0.6
    terminatorLive.skyGradeHeight = terminatorLive.gradeHeight
    atmoShade.strength = 0

    // Aerial perspective + height fog color derived from live horizon radiance.
    horizonColors(sunArr, sp, hc)
    sanitizeRGB(hc.mean)
    sanitizeRGB(hc.zenith)
    sanitizeRGB(hc.side)
    updateAerialLive(
      atmo,
      sp,
      sunArr[1],
      altitude,
      aerialScattering.value > 0.5 && air > 0,
      aerialRayleigh.value,
      aerialMie.value,
      planetaryOn > 0,
    )
    updateFogLighting(night)
    fogDensityU.value = air > 0 ? fogDensity.value : 0
    fogColorU.value.setRGB(hc.mean[0], hc.mean[1], hc.mean[2])
    atmoLive.ground[0] = hc.mean[0] * 0.45
    atmoLive.ground[1] = hc.mean[1] * 0.45
    atmoLive.ground[2] = hc.mean[2] * 0.45

    // Exposure adapts gently from live sky luminance, staying sane for vacuum worlds (Moon).
    const avgLum = Math.max(0.02, luminance(hc.mean) * 0.6 + luminance(hc.zenith) * 0.4)
    const exp = air > 0
      ? Math.max(0.24, Math.min(2.6, skyExposure.value * autoExposure(avgLum, skyAutoExposure.value) * 1.15))
      : Math.max(0.25, skyExposure.value * 1.1)
    renderer.toneMappingExposure = exp

    // Stars, aurora, and biome-accented cloud palette.
    sky.starBrightness.value = Math.max(night, 1 - airVis)
    sky.starFieldGain.value = skyStars.value * Math.max(night, 1 - airVis) * 1.4
    atmoLive.starGain = skyStars.value * (1 - atmoLive.air) * 2.2
    sky.auroraStrength.value = night * skyAurora.value * airVis
    sky.cloudCoverage.value = air > 0 ? cloudCoverage.value : 0
    sky.cloudOffset.value.set(clockSeconds * 0.004, clockSeconds * 0.0018)
    const nightLift = 0.45 * night
    const lt = activeCloudTint.lit
    const st = activeCloudTint.shade
    sky.cloudLitTint.value.set(lt[0], lt[1], lt[2])
    sky.cloudShadeTint.value.set(
      st[0] + (lt[0] - st[0]) * nightLift,
      st[1] + (lt[1] - st[1]) * nightLift,
      st[2] + (lt[2] - st[2]) * nightLift,
    )

    // Direct sun & hemisphere fill aligned with the live sky palette.
    sunlightColor(sunArr, sp, sunTintRgb)
    sanitizeRGB(sunTintRgb, 4)
    sunAxis.copy(sunVec)
    if (sunVec.y < 0.14) sunAxis.set(-0.62, 0.36, 0.34).normalize()
    key.position.copy(key.target.position).addScaledVector(sunAxis, 2100)
    key.shadow.needsUpdate = true
    if (night > 0.65) {
      key.color.setRGB(0.62, 0.74, 0.98)
      key.intensity = 0.62
    } else {
      key.color.setRGB(
        Math.max(0.2, Math.min(1, sunTintRgb[0])),
        Math.max(0.2, Math.min(1, sunTintRgb[1])),
        Math.max(0.2, Math.min(1, sunTintRgb[2])),
      )
      key.intensity = 0.7 + 2.4 * day
    }
    const zLum = Math.max(0.08, luminance(hc.zenith))
    const invZ = 1 / zLum
    fill.color.setRGB(
      Math.min(1, (hc.zenith[0] * invZ) * 0.45 + 0.35),
      Math.min(1, (hc.zenith[1] * invZ) * 0.45 + 0.35),
      Math.min(1, (hc.zenith[2] * invZ) * 0.45 + 0.4),
    )
    fill.groundColor.setRGB(
      Math.min(1, hc.mean[0] * 0.2 + 0.16),
      Math.min(1, hc.mean[1] * 0.2 + 0.14),
      Math.min(1, hc.mean[2] * 0.2 + 0.15),
    )
    const nightFillBonus = Number(params.get('sun.nightSkyFill')?.value ?? 1)
    fill.intensity = (0.35 + 0.65 * day) * (night > 0.5 ? Math.min(2, nightFillBonus * 0.65) : 1)
    const flatShare = FLAT_CLOUD_FILL * nightAmbientShare(1)
    sky.cloudNightFill.value.set(
      night * (fill.color.r + 0.5 * fill.groundColor.r) * (1 / Math.PI) * flatShare,
      night * (fill.color.g + 0.5 * fill.groundColor.g) * (1 / Math.PI) * flatShare,
      night * (fill.color.b + 0.5 * fill.groundColor.b) * (1 / Math.PI) * flatShare,
    )
    ground.setSun(sunAxis, day)
    water.setSun(sunAxis, key.color)
  }

  function view(id: AtmosphereCameraId, snap = false, pose?: number[]) {
    preset = id
    if (!sampler) return
    const { volcano: v } = sampler.data.layout
    const r = Math.max(140, v.radius)
    const h = Math.max(90, v.height)

    if (id === 'ground') {
      const gx = v.x - r * 1.45
      const gz = v.z + r * 1.25
      const gy = Math.max(ocean.position.y + 1.5, sampler.heightAt(gx, gz)) + 3.0
      eye.set(gx, gy, gz)
      target.set(v.x + r * 0.15, Math.max(gy + 16, h * 0.36), v.z - r * 0.25)
    } else if (id === 'flight') {
      const fx = v.x - r * 1.55
      const fz = v.z + r * 1.6
      const fy = Math.max(46, sampler.heightAt(fx, fz) + 38)
      eye.set(fx, fy, fz)
      target.set(v.x + r * 0.1, h * 0.28, v.z - r * 0.1)
    } else if (id === 'ridge') {
      const rx = v.x - r * 1.1
      const rz = v.z + r * 1.45
      const ry = Math.max(185, h * 0.52)
      eye.set(rx, ry, rz)
      target.set(v.x + r * 0.2, h * 0.14, v.z - r * 0.45)
    } else {
      // Orbital Night-Limb (~700 m): orient tangentially along the solar terminator so the
      // twilight horizon glows on the right while the cool night-side limb curves across the left.
      computeSunDirection(hour, DEFAULT_LATITUDE, 20, sunArr, SUMMER_DECLINATION)
      const hl = Math.hypot(sunArr[0], sunArr[2]) || 1
      const hx = sunArr[0] / hl
      const hz = sunArr[2] / hl
      // Horizontal tangent with sun to camera's right: L = (hz, -0.62, -hx) matching the ~42°
      // horizon dip at 695 m altitude. Offset laterally away from the central volcano spire so
      // the curved lava planet, green night-side limb on the left, and twilight sky frame cleanly.
      const lx = hz
      const ly = -0.62
      const lz = -hx
      eye.set(v.x - hx * 380 - lx * 160, ORBIT_ALTITUDE, v.z - hz * 380 - lz * 160)
      target.set(eye.x + lx * 560, eye.y + ly * 560, eye.z + lz * 560)
    }

    if (pose?.length === 6 && pose.every(Number.isFinite)) {
      eye.fromArray(pose)
      target.fromArray(pose, 3)
    }
    moving = !snap && !matchMedia('(prefers-reduced-motion: reduce)').matches
    if (!moving) {
      camera.position.copy(eye)
      orbit.target.copy(target)
      orbit.update()
    }
  }

  function display(
    result: ReturnType<typeof studyTerrain>,
    planet: PlanetRecipe,
    reset: boolean,
    pose?: number[],
  ) {
    const { data, liquid, molten } = result
    const { resolution: n, size, settings } = data
    worldSize = size
    dryWorld = (settings.dry ?? 0) > 0
    let minH = Infinity
    for (let i = 0; i < data.heights.length; i++) if (data.heights[i] < minH) minH = data.heights[i]
    worldLowest = Number.isFinite(minH) ? minH : 0

    const geom = new T.PlaneGeometry(size, size, n - 1, n - 1).rotateX(-Math.PI / 2)
    const pos = geom.getAttribute('position')
    const vent = data.layout.volcano
    key.target.position.set(vent.x, vent.height * 0.3, vent.z)
    for (let i = 0; i < pos.count; i++) pos.setY(i, data.heights[i])
    geom.setAttribute('volcanic', new T.BufferAttribute(data.volcanic, 1))
    geom.setAttribute('road', new T.BufferAttribute(data.roadDist, 1))
    geom.computeVertexNormals()

    const wetGeom = new T.BufferGeometry()
    const vertices = pos.clone()
    for (let i = 0; i < vertices.count; i++) vertices.setY(i, liquid[i])
    wetGeom.setAttribute('position', vertices)
    wetGeom.setAttribute('molten', new T.BufferAttribute(molten, 1))
    const indices = geom.index!.array
    const wet: number[] = []
    for (let i = 0; i < indices.length; i += 3) {
      const a = indices[i], b = indices[i + 1], c = indices[i + 2]
      if (Math.max(molten[a], molten[b], molten[c]) > 0.27) wet.push(a, b, c)
    }
    wetGeom.setIndex(wet)
    wetGeom.computeVertexNormals()

    const previousTerrain = terrain.geometry
    terrain.geometry = geom
    deferTextureDispose(previousTerrain)
    const previousFlow = flow.geometry
    flow.geometry = wetGeom
    deferTextureDispose(previousFlow)

    const nextOcean = new T.PlaneGeometry(size, size, 72, 72).rotateX(-Math.PI / 2)
    const previousOcean = ocean.geometry
    ocean.geometry = nextOcean
    deferTextureDispose(previousOcean)

    sampler = new HeightSampler(data)
    const isLava = planet.values['world.seaKind'] === 0
    const pal = paletteFor(settings.look)
    water.setColours(pal.seaShallow, pal.seaDeep)
    flow.material = isLava ? magma.material : water.material
    ocean.material = isLava ? lava.material : water.material
    ocean.visible = !dryWorld
    ocean.position.y = Number(planet.values['world.lavaAltitude'] ?? 0)
    ground.setSea(ocean.position.y)
    ground.setLook(settings.look, isLava, isLava, settings.snowLine * data.layout.volcano.height)
    ground.setSummit(data.layout.volcano.height)
    ground.setRoads(data.roads, size, data.layout.spawns)

    if (reset) view(preset, true, pose)
    syncAtmosphereAndLight(performance.now() * 0.001)
    canvas.dataset.generation = String(Number(canvas.dataset.generation ?? 0) + 1)
  }

  let prior = performance.now()
  renderer.setPixelRatio(Math.min(devicePixelRatio, 1.6))

  signal.addEventListener(
    'abort',
    () => {
      void renderer.setAnimationLoop(null)
      atmoLive.on = 0
      atmoLive.local = 0
      atmoLive.daylightLift = 0
      atmoLive.nightGlow[0] = atmoLive.nightGlow[1] = atmoLive.nightGlow[2] = 0
      atmoLive.planetshine[0] = atmoLive.planetshine[1] = atmoLive.planetshine[2] = 0
      atmoLive.dust = prevDust
      aerialLive.on = 0
      terminatorLive.on = 0
      atmoShade.strength = 0
      orbit.dispose()
      ground.dispose()
      lava.material.dispose()
      magma.material.dispose()
      water.material.dispose()
      for (const mesh of [terrain, flow, ocean, sky]) mesh.geometry.dispose()
      ;(sky.material as T.Material).dispose()
      key.dispose()
      scene.clear()
      disposeRenderer()
    },
    { once: true },
  )

  await renderer.setAnimationLoop(() => {
    if (!sampler || !(canvas.clientWidth > 0 && canvas.clientHeight > 0)) return
    const now = performance.now()
    const rawDt = (now - prior) / 1000
    const dt = Number.isFinite(rawDt) ? Math.max(0, Math.min(0.1, rawDt)) : 0
    prior = now
    const w = Math.max(1, Math.round(canvas.clientWidth))
    const h = Math.max(1, Math.round(canvas.clientHeight))
    if (
      Math.abs(canvas.width - w * renderer.getPixelRatio()) >= 1 ||
      Math.abs(canvas.height - h * renderer.getPixelRatio()) >= 1
    ) {
      renderer.setSize(w, h, false)
    }
    camera.aspect = w / h
    camera.updateProjectionMatrix()

    if (flight.size) {
      const speed = Math.max(14, camera.position.distanceTo(orbit.target) * 0.65) * dt
      camera.getWorldDirection(forward)
      right.crossVectors(forward, camera.up).normalize()
      forward.multiplyScalar(speed * (Number(flight.has('KeyW')) - Number(flight.has('KeyS'))))
      forward.addScaledVector(right, speed * (Number(flight.has('KeyD')) - Number(flight.has('KeyA'))))
      forward.y += speed * (Number(flight.has('KeyE')) - Number(flight.has('KeyQ')))
      camera.position.add(forward)
      orbit.target.add(forward)
    }
    if (moving) {
      const a = 1 - Math.exp(-dt * 10)
      camera.position.lerp(eye, a)
      orbit.target.lerp(target, a)
      if (camera.position.distanceTo(eye) < 0.08) moving = false
    }
    orbit.update()
    syncAtmosphereAndLight(now * 0.001)
    ground.updateRoadCamera(camera.position.x, camera.position.z)
    lava.update(dt, ocean.position.y, 0.4 + 0.2 * day)
    magma.update(dt, 0, 0.73 + 0.27 * day)
    water.update(ocean.position.y)
    sky.position.copy(camera.position)
    renderer.render(scene, camera)
    if (canvas.dataset.drawn !== canvas.dataset.generation) {
      canvas.dataset.drawn = canvas.dataset.generation
      manifestSpecimen(canvas.parentElement!)
    }
  })

  return {
    display,
    view,
    setHour(nextHour: number) {
      if (!Number.isFinite(nextHour)) return
      hour = nextHour
      syncAtmosphereAndLight(performance.now() * 0.001)
    },
    setCloudTint(tint: CloudTintPair) {
      activeCloudTint = {
        lit: [tint.lit[0], tint.lit[1], tint.lit[2]],
        shade: [tint.shade[0], tint.shade[1], tint.shade[2]],
      }
      syncAtmosphereAndLight(performance.now() * 0.001)
    },
    refreshLighting() {
      syncAtmosphereAndLight(performance.now() * 0.001)
    },
  }
}
