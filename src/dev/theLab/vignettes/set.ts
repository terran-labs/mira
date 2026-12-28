/**
 * The small stage every home vignette is photographed on: a planet's own sky, ground and sea round
 * a few square metres of scenery, in the light the game gives that planet at that hour.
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
import type { AlienSkyMesh } from '../../../world/sky/AlienSkyMesh'
import { sunDayLength, sunTimeOfDay } from '../../../world/sky/skyParams'
import type { Vec3 } from '../../../world/sky/skyMath'
import { cameraInWater, liquidDaylight } from '../../../world/water/daylight'
import { waterSsr } from '../../../world/water/ssr'
import { createWaterSurface } from '../../../world/water/surface'
import { WATER_RENDER_ORDER } from '../../../world/terrain/volcanics'
import { syncShowroomEnvironment } from '../../../vehicles/skins/showroom'
import { createLight } from './light'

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
  /** The hour that anything keeping the planet's time stands at. The clock is stopped there, so a picture is the same on every visit. */
  hour?: number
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

/** A sheet with its rows close together at the middle and a hundred metres apart at the edge. */
function sheet(height: (x: number, z: number) => number, middle: Point, fine: number, n: number) {
  const geometry = new THREE.PlaneGeometry(2, 2, n, n).rotateX(-Math.PI / 2)
  const position = geometry.getAttribute('position')
  const spread = (u: number) => fine * u + (REACH - fine) * u ** 5
  for (let i = 0; i < position.count; i++) {
    const x = middle[0] + spread(position.getX(i)), z = middle[2] + spread(position.getZ(i))
    position.setXYZ(i, x, height(x, z), z)
  }
  return geometry
}

function groundGeometry(height: (x: number, z: number) => number, middle: Point, fine: number, coarse: boolean) {
  const geometry = sheet(height, middle, fine, coarse ? 130 : SEGMENTS), { count } = geometry.getAttribute('position')
  geometry.setAttribute('volcanic', new THREE.BufferAttribute(new Float32Array(count), 1))
  geometry.setAttribute('road', new THREE.BufferAttribute(new Float32Array(count).fill(9999), 1))
  geometry.computeVertexNormals()
  return geometry
}

/** Still water, knowing how deep it is at every point: that is what colours it. */
function seaGeometry(level: number, bed: (x: number, z: number) => number, middle: Point, fine: number) {
  const geometry = sheet(() => level, middle, fine, 110), position = geometry.getAttribute('position')
  const depth = Float32Array.from({ length: position.count }, (_, i) => bed(position.getX(i), position.getZ(i)))
  geometry.setAttribute('groundHeight', new THREE.BufferAttribute(depth, 1))
  return geometry
}

/** How far from the deep's colour to the light's the water is at eye level, where the bed fades into it. */
const HAZE = .45

/** Water seen from inside it: light from above, the deep below. */
function waterBackdrop(tint: number, deep: number) {
  const geometry = new THREE.SphereGeometry(900, 24, 24)
  const position = geometry.getAttribute('position'), colours = new Float32Array(position.count * 3)
  const above = new THREE.Color(tint), below = new THREE.Color(deep), mixed = new THREE.Color()
  for (let i = 0; i < position.count; i++) {
    mixed.lerpColors(below, above, THREE.MathUtils.clamp(HAZE + position.getY(i) / 900, 0, 1)).toArray(colours, i * 3)
  }
  geometry.setAttribute('color', new THREE.BufferAttribute(colours, 3))
  return new THREE.Mesh(geometry, new THREE.MeshBasicNodeMaterial({
    vertexColors: true, side: THREE.BackSide, fog: false, depthWrite: false,
  }))
}

/**
 * Everything the sets share. The sky's, the ground's and the water's shaders are the largest in a
 * picture, so a studio builds each once and hands it from set to set.
 */
export function createStudio(renderer: THREE.WebGPURenderer, mobile: boolean) {
  const lights = createLight(renderer)
  let earth: ReturnType<typeof createTerrainMaterial> | undefined
  let water: ReturnType<typeof createWaterSurface> | undefined
  return {
    /** Build a set. Draw it as often as it needs, then call its `dispose` before the next. */
    build: (set: VignetteSet) => buildSet(set, renderer, mobile, lights, () => earth ??= createTerrainMaterial(), () => water ??= createWaterSurface('still')),
    dispose() {
      lights.dispose()
      earth?.dispose()
      water?.material.dispose()
    },
  }
}
export type BuiltSet = Awaited<ReturnType<ReturnType<typeof createStudio>['build']>>

async function buildSet(set: VignetteSet, renderer: THREE.WebGPURenderer, mobile: boolean, lights: ReturnType<typeof createLight>,
  earth: () => ReturnType<typeof createTerrainMaterial>, still: () => ReturnType<typeof createWaterSurface>) {
  applyPlanet(set.planet, 7, { source: 'preset', fresh: true, nameSeed: 1, resetWorld: true })
  sunDayLength.value = 0
  sunTimeOfDay.value = set.hour ?? 12
  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera(set.fov ?? 34, 16 / 9, .2, 22000)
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
  const settings = currentTerrainSettings()
  const { sky } = lights, light = lights.light(scene, sun, settings.look)
  const { key, fill, from, day, night } = light
  renderer.toneMappingExposure = (set.exposure ?? 1) * (set.underwater ? .5 : light.exposure)
  let backdrop: THREE.Object3D = sky
  if (!set.underwater) add(sky)

  const reach = set.shadow ?? 14
  key.target.position.set(...set.look)
  key.position.copy(key.target.position).addScaledVector(from, reach * 6)
  key.castShadow = true
  key.shadow.mapSize.setScalar(mobile ? 1024 : 2048)
  Object.assign(key.shadow.camera, { left: -reach, right: reach, top: reach, bottom: -reach, near: reach * .5, far: reach * 14 })
  key.shadow.normalBias = reach * .0016
  key.shadow.bias = -.0004
  key.shadow.radius = 2.4
  add(key, () => key.dispose())
  add(key.target)
  add(fill)

  if (set.underwater) {
    const { tint, deep, haze } = set.underwater
    const water = waterBackdrop(tint, deep)
    backdrop = water
    add(water, () => { water.geometry.dispose(); water.material.dispose() })
    scene.fog = new THREE.FogExp2(new THREE.Color(deep).lerp(new THREE.Color(tint), HAZE), haze)
    // What is left of the daylight down here has the water's own colour.
    key.color.set(tint).lerp(new THREE.Color(0xffffff), .6)
    key.intensity = 3
    fill.color.set(tint).lerp(new THREE.Color(0xffffff), .2)
    fill.groundColor.set(deep).lerp(new THREE.Color(tint), .3)
    fill.intensity = 1.7
  } else if (light.air > 0) {
    scene.fog = new THREE.FogExp2(new THREE.Color(...light.mean), .00028)
  }

  const palette = paletteFor(settings.look)
  if (set.ground) {
    const material = earth()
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
    add(ground, () => geometry.dispose())
  }
  if (set.sea !== undefined && !set.underwater) {
    const water = still()
    water.setColours(palette.seaShallow, palette.seaDeep)
    water.setEnvironment(scene.environment)
    water.setSun(from, key.color)
    water.update(set.sea)
    const geometry = seaGeometry(set.sea, set.ground ?? (() => -40), set.look, set.fine ?? 14)
    const sea = new THREE.Mesh(geometry, water.material as THREE.Material)
    sea.renderOrder = WATER_RENDER_ORDER
    sea.frustumCulled = false
    add(sea, () => geometry.dispose())
  }

  const ground = set.ground ?? (() => 0)
  const dispose = () => {
    for (const undo of spent.reverse()) undo()
    scene.clear()
    cameraInWater.value = 0
    liquidDaylight.value = 1
  }
  let animate: Animate | void
  try { animate = await set.furnish({ scene, camera, renderer, sky, mobile, ground, night, add, free }) } catch (error) {
    dispose()
    throw error
  }
  scene.updateMatrixWorld(true)
  syncShowroomEnvironment()
  animate?.(set.at ?? 0, .1)
  return {
    scene, camera, animate,
    draw() {
      backdrop.position.copy(camera.position)
      cameraInWater.value = set.underwater ? 1 : 0
      liquidDaylight.value = set.underwater ? set.underwater.daylight : Math.min(1, day)
      // The game settles its mirrored shores over several frames. A single one would only show their grain.
      const mirrors = waterSsr.value
      waterSsr.value = 0
      try { renderer.render(scene, camera) } finally { waterSsr.value = mirrors }
    },
    dispose,
  }
}
