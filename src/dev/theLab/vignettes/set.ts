/**
 * The small stage every home vignette is photographed on: a planet's own sky, ground and sea round
 * a few square metres of scenery, with one key light and the sky's fill.
 *
 * Nothing here generates a world. A set gives its ground as a function of x and z, in local metres,
 * and furnishes it with the models the game itself builds. The grid under it is fine at the middle
 * and coarse towards its far edge, so one mesh is both the snow underfoot and the ridge behind.
 */
import * as THREE from 'three/webgpu'
import { applyPlanet } from '../../../world/planets'
import { currentTerrainSettings } from '../../../world/terrain/settings'
import { createTerrainMaterial } from '../../../world/terrain/material'
import { paletteFor } from '../../../world/terrain/palettes'
import { AlienSkyMesh } from '../../../world/sky/AlienSkyMesh'
import {
  TWILIGHT_LEVEL, autoExposure, betaM, betaR, horizonColors, luminance, nightAmount, nightTint, sanitizeRGB,
  sunE, sunlightColor, twilightAmount, twilightTint, type Vec3,
} from '../../../world/sky/skyMath'
import { cloudCoverage, currentSkyParams, skyAurora, skyAutoExposure, skyExposure, skyStars } from '../../../world/sky/skyParams'
import { cameraInWater, liquidDaylight } from '../../../world/water/daylight'
import { createWaterSurface } from '../../../world/water/surface'

type Point = readonly [number, number, number]

/** Move the scene to a time, `dt` seconds after the last one it was given. */
export type Animate = (seconds: number, dt: number) => void

export interface VignetteStage {
  scene: THREE.Scene
  camera: THREE.PerspectiveCamera
  renderer: THREE.WebGPURenderer
  sky: AlienSkyMesh
  /** The phone builds of every model and material. */
  mobile: boolean
  ground(x: number, z: number): number
  /** 0 by day, 1 at night. */
  night: number
  /** Put something in the picture, and free it when the picture is taken. */
  add(object: THREE.Object3D, dispose?: () => void): void
  /** Something else to free with it. */
  free(dispose: () => void): void
}

export interface VignetteSet {
  /** The planet whose sky, light and ground the picture borrows. */
  planet: string
  /** Where the sun stands, degrees: 0 is behind the subject (-Z), 90 is to the right. */
  sun: { bearing: number; height: number }
  eye: Point
  look: Point
  fov?: number
  /** Height of the ground, metres. Left out, there is none. */
  ground?(x: number, z: number): number
  /** How far the finest part of the ground reaches, metres. */
  fine?: number
  /** Level of the sea. Left out, the scene is dry. */
  sea?: number
  /** The camera is in the water, and the light is what reaches it there. */
  underwater?: { daylight: number; haze: number; tint: number; deep: number }
  /** The sky's own exposure times this. */
  exposure?: number
  /** Half the width of ground the key light's shadows cover, metres. */
  shadow?: number
  /** The moment the picture is taken, seconds into the scene. */
  at?: number
  /** Build it. What comes back moves it to a time in seconds, for the picture and for the live study. */
  furnish(stage: VignetteStage): Animate | void | Promise<Animate | void>
}

const SEGMENTS = 200
const REACH = 1500

/** Rows close together at the middle, a hundred metres apart at the edge. */
function groundGeometry(height: (x: number, z: number) => number, middle: Point, fine: number, coarse: boolean) {
  const n = coarse ? 130 : SEGMENTS
  const geometry = new THREE.PlaneGeometry(2, 2, n, n).rotateX(-Math.PI / 2)
  const position = geometry.getAttribute('position')
  const spread = (u: number) => fine * u + (REACH - fine) * u ** 5
  for (let i = 0; i < position.count; i++) {
    const x = middle[0] + spread(position.getX(i)), z = middle[2] + spread(position.getZ(i))
    position.setXYZ(i, x, height(x, z), z)
  }
  geometry.setAttribute('volcanic', new THREE.BufferAttribute(new Float32Array(position.count), 1))
  geometry.setAttribute('road', new THREE.BufferAttribute(new Float32Array(position.count).fill(9999), 1))
  geometry.computeVertexNormals()
  return geometry
}

/** Water seen from inside it: light from above, the deep below. */
function waterBackdrop(tint: number, deep: number) {
  const geometry = new THREE.SphereGeometry(900, 24, 24)
  const position = geometry.getAttribute('position'), colours = new Float32Array(position.count * 3)
  const above = new THREE.Color(tint), below = new THREE.Color(deep), mixed = new THREE.Color()
  for (let i = 0; i < position.count; i++) {
    mixed.lerpColors(below, above, THREE.MathUtils.smoothstep(position.getY(i) / 900, -.28, .62)).toArray(colours, i * 3)
  }
  geometry.setAttribute('color', new THREE.BufferAttribute(colours, 3))
  return new THREE.Mesh(geometry, new THREE.MeshBasicNodeMaterial({
    vertexColors: true, side: THREE.BackSide, fog: false, depthWrite: false,
  }))
}

/** Build a set. Draw it as often as it needs, then call `dispose`. */
export async function buildSet(set: VignetteSet, renderer: THREE.WebGPURenderer, mobile: boolean) {
  applyPlanet(set.planet, 7, { source: 'preset', fresh: true, nameSeed: 1, resetWorld: true })
  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera(set.fov ?? 34, 16 / 9, .05, 22000)
  camera.position.set(...set.eye)
  camera.lookAt(...set.look)
  const spent: (() => void)[] = []
  const add: VignetteStage['add'] = (object, dispose) => {
    scene.add(object)
    if (dispose) spent.push(dispose)
  }
  const free: VignetteStage['free'] = dispose => { spent.push(dispose) }

  const bearing = THREE.MathUtils.degToRad(set.sun.bearing), height = THREE.MathUtils.degToRad(set.sun.height)
  const sun: Vec3 = [Math.sin(bearing) * Math.cos(height), Math.sin(height), -Math.cos(bearing) * Math.cos(height)]
  const air = currentSkyParams(), airless = air.atmosphere === 0
  const night = nightAmount(sun[1])
  const day = THREE.MathUtils.smoothstep(sun[1], -.12, .45)
  const horizon = horizonColors(sun, air)
  sanitizeRGB(horizon.mean); sanitizeRGB(horizon.zenith)

  const sky = new AlienSkyMesh()
  let backdrop: THREE.Object3D | undefined
  if (!set.underwater) {
    sky.scale.setScalar(19000)
    backdrop = sky
    sky.sunDirection.value.set(...sun)
    sky.sunE.value = sunE(sun[1])
    sky.betaM.value.fromArray(betaM(air))
    sky.betaR.value.fromArray(betaR(air))
    sky.mieDirectionalG.value = air.mieDirectionalG
    sky.twilightColor.value.fromArray(twilightTint(air)).multiplyScalar(airless ? 0 : twilightAmount(sun[1]) * TWILIGHT_LEVEL)
    sky.nightColor.value.fromArray(nightTint(air)).multiplyScalar(airless ? 0 : night * .08 * air.nightBrightness)
    sky.starBrightness.value = airless ? 1 : night
    sky.starFieldGain.value = skyStars.value * (airless ? 1 : night) * 1.4
    sky.auroraStrength.value = airless ? 0 : night * skyAurora.value
    sky.cloudCoverage.value = airless ? 0 : cloudCoverage.value
    add(sky, () => { sky.geometry.dispose(); (sky.material as THREE.Material).dispose() })
  }

  const key = new THREE.DirectionalLight(0xffffff, 1), fill = new THREE.HemisphereLight()
  const reach = set.shadow ?? 14
  // Below the horizon the sun has gone: what is left comes from high on the side it set.
  const from = new THREE.Vector3(...sun)
  if (from.y < .14) from.set(sun[0] * .8, .5, sun[2] * .8).normalize()
  key.target.position.set(...set.look)
  key.position.copy(key.target.position).addScaledVector(from, reach * 6)
  key.castShadow = true
  key.shadow.mapSize.setScalar(mobile ? 1024 : 2048)
  Object.assign(key.shadow.camera, { left: -reach, right: reach, top: reach, bottom: -reach, near: reach * .5, far: reach * 14 })
  key.shadow.normalBias = reach * .0016
  key.shadow.radius = 2.4
  if (night > .65) {
    key.color.setRGB(.62, .74, .98)
    key.intensity = .62
  } else {
    const tint = sanitizeRGB(sunlightColor(sun, air), 4)
    key.color.setRGB(...tint.map(c => THREE.MathUtils.clamp(c, .2, 1)) as Vec3)
    key.intensity = .7 + 2.4 * day
  }
  const zenith = 1 / Math.max(.08, luminance(horizon.zenith))
  fill.color.setRGB(...horizon.zenith.map((c, i) => Math.min(1, c * zenith * .45 + (i === 2 ? .4 : .35))) as Vec3)
  fill.groundColor.setRGB(...horizon.mean.map(c => Math.min(1, c * .2 + .15)) as Vec3)
  fill.intensity = airless ? .16 : .35 + .65 * day
  add(key, () => key.dispose())
  add(key.target)
  add(fill)

  const seen = Math.max(.02, luminance(horizon.mean) * .6 + luminance(horizon.zenith) * .4)
  renderer.toneMappingExposure = (set.exposure ?? 1) * (airless || set.underwater
    ? Math.max(.25, skyExposure.value * 1.1)
    : THREE.MathUtils.clamp(skyExposure.value * autoExposure(seen, skyAutoExposure.value) * 1.15, .24, 2.6))

  if (set.underwater) {
    const { tint, deep, haze } = set.underwater
    const water = waterBackdrop(tint, deep)
    backdrop = water
    add(water, () => { water.geometry.dispose(); water.material.dispose() })
    scene.fog = new THREE.FogExp2(new THREE.Color(deep).lerp(new THREE.Color(tint), .45), haze)
    key.color.set(tint).lerp(new THREE.Color(0xffffff), .55)
    fill.color.set(tint)
    fill.groundColor.set(deep)
    fill.intensity = 1.1
  } else if (!airless) {
    scene.fog = new THREE.FogExp2(new THREE.Color(...horizon.mean), .00028)
  }

  const settings = currentTerrainSettings()
  const palette = paletteFor(settings.look)
  if (set.ground) {
    const material = createTerrainMaterial()
    const geometry = groundGeometry(set.ground, set.look, set.fine ?? 14, mobile)
    material.setDetail(.6)
    material.setSea(set.sea ?? -400)
    material.setLook(settings.look, false, false, settings.snowLine * 200)
    material.setSummit(200)
    material.setRoads([], 2048, [])
    material.setSun(from, day)
    material.updateRoadCamera(camera.position.x, camera.position.z)
    const ground = new THREE.Mesh(geometry, material.material as THREE.Material)
    ground.receiveShadow = true
    ground.frustumCulled = false
    add(ground, () => { geometry.dispose(); material.dispose() })
  }
  if (set.sea !== undefined && !set.underwater) {
    const water = createWaterSurface('still')
    water.setColours(palette.seaShallow, palette.seaDeep)
    water.setSun(from, key.color)
    water.update(set.sea)
    const geometry = new THREE.CircleGeometry(REACH, 96).rotateX(-Math.PI / 2)
    const sea = new THREE.Mesh(geometry, water.material as THREE.Material)
    sea.position.y = set.sea
    add(sea, () => { geometry.dispose(); water.material.dispose() })
  }

  const ground = set.ground ?? (() => 0)
  const animate = await set.furnish({ scene, camera, renderer, sky, mobile, ground, night, add, free })
  scene.updateMatrixWorld(true)
  animate?.(set.at ?? 0, .1)
  return {
    scene, camera, animate,
    draw() {
      backdrop?.position.copy(camera.position)
      cameraInWater.value = set.underwater ? 1 : 0
      liquidDaylight.value = set.underwater ? set.underwater.daylight : Math.min(1, day)
      renderer.render(scene, camera)
    },
    dispose() {
      for (const dispose of spent.reverse()) dispose()
      scene.clear()
      cameraInWater.value = 0
      liquidDaylight.value = 1
    },
  }
}
