/** Desert study. ?view=daylight-grove|closeup|dusk, &seed=802, &tier=0|1|2 to inspect a single tier. */
import * as T from 'three/webgpu'
import { cameraPosition, color, float, mix, mx_noise_float, normalize, pass, positionWorld, smoothstep, vec3 } from 'three/tsl'
import { bloom } from 'three/addons/tsl/display/BloomNode.js'
import { rng } from '../../world/terrain/noise'
import { grow, species, type Species, type Tier } from './plants'
import { desertAtlas, desertSurface } from './surface'
import { basin, height, trail } from './basin'

const q = new URLSearchParams(location.search), seed = Number(q.get('seed') ?? 802)
const view = q.get('view') ?? 'daylight-grove', dusk = view === 'dusk', close = view === 'closeup'
const random = rng(seed ^ 21)
const renderer = new T.WebGPURenderer({ antialias: true })
renderer.setSize(innerWidth, innerHeight)
renderer.shadowMap.enabled = true
renderer.shadowMap.type = T.PCFShadowMap
renderer.toneMapping = T.ACESFilmicToneMapping
renderer.toneMappingExposure = dusk ? .86 : .89
renderer.info.autoReset = false
document.body.appendChild(renderer.domElement)
await renderer.init()
if (!('isWebGPUBackend' in renderer.backend)) throw Error('WebGPU required')

const scene = new T.Scene()
const camera = new T.PerspectiveCamera(close ? 45 : 46, innerWidth / innerHeight, .08, 380)
if (close) {
  camera.position.set(-3.91, 6.16, 9.63)
  camera.lookAt(-4.62, .79, 6.65)
} else {
  camera.position.set(.22, 3.12, 18)
  camera.lookAt(0, 4.36, -13)
}
const sun = new T.DirectionalLight(dusk ? 0xff8347 : 0xffe1b0, dusk ? 3.4 : 3.85)
sun.position.set(...(dusk ? [6, 8, -35] : [-21, 24, 12]) as [number, number, number])
sun.castShadow = true
sun.shadow.mapSize.set(4096, 4096)
Object.assign(sun.shadow.camera, { left: -26, right: 26, top: 21, bottom: -21, near: .1, far: 90 })
sun.shadow.normalBias = .025
sun.shadow.bias = -.00017
scene.add(sun, new T.HemisphereLight(dusk ? 0xb6acff : 0xb1deff, dusk ? 0xef6660 : 0xffae7d, dusk ? .74 : 1.75))

// Thin cloud bands, a pale satellite and the compact hot core of the setting sun.
const sky = new T.MeshBasicNodeMaterial({ side: T.BackSide, fog: false, depthWrite: false })
const ray = normalize(positionWorld.sub(cameraPosition))
const altitude = smoothstep(-.04, .42, ray.y)
const gradient = mix(color(dusk ? 0xff7327 : 0xffedc7).mul(dusk ? 2.2 : 1.6),
  color(dusk ? 0x251850 : 0x066698), altitude.pow(.46))
const cloudAt = ray.mul(vec3(4, 27, 4))
const mist = mx_noise_float(cloudAt).add(mx_noise_float(cloudAt.mul(4.2)).mul(.26))
const clouds = smoothstep(.15, .66, mist).mul(.42)
const moon = ray.distance(normalize(vec3(.179, .343, -1)))
const disc = smoothstep(.061, .062, moon).oneMinus()
const stone = mx_noise_float(ray.mul(76)).mul(.18).add(.82)
  .mul(smoothstep(.121, .24, ray.x.add(ray.y.mul(.09))).mul(.78).add(.22))
const sunlight = ray.distance(normalize(vec3(.023, .164, -1)))
const halo = float(.007).div(sunlight.pow(2).add(.008))
const solar = smoothstep(.033, .035, sunlight).oneMinus().mul(6).add(halo)
sky.colorNode = mix(gradient, color(dusk ? 0xff8057 : 0xfffaf2), clouds)
  .add(vec3(.95, .75, .53).mul(disc).mul(stone).mul(dusk ? .31 : .49))
  .add(vec3(1, .46, .11).mul(solar).mul(dusk ? 2.1 : 0))
const dome = new T.Mesh(new T.SphereGeometry(230, 48, 32), sky)
dome.renderOrder = -1
scene.add(dome)

const { atlas, bytes } = desertAtlas(seed)
const material = desertSurface(atlas, dusk)
type Plant = { name: Species; x: number; z: number; scale: number; yaw: number }
const layout: Plant[] = []
function place(name: Species, x: number, z: number, scale = 1, yaw = 0) {
  layout.push({ name, x, z, scale, yaw })
}
place('Sunvault', -7.64, -2.6, 1, .42)
place('Sunvault', 16.8, -13, .94, 2.8)
place('Sunvault', -10.4, -23, .81, 4)
place('Ember Harp', 6.38, 1.5, 1.06, .32)
place('Ember Harp', -6.4, -11.7, .86, 3)
place('Ember Harp', 11.1, -3, .8, 2)
place('Dawnwheel', -4.62, 6.65, 1, .17)
place('Dawnwheel', 6.91, 4.63, .86, 2.6)
place('Dawnwheel', -8.29, 3.08, .74)
place('Windbells', 3.92, 6.74, 1.02)
place('Windbells', -6.76, 5.38, 1.14)
place('Windbells', -5.2, .4, 1)
for (let i = 0; i < 135; i++) {
  const z = -5 - random() * 60, x = (random() - .5) * 47
  const name = species[i % 4], clearance = name === 'Sunvault' ? 9.4 : 6.25
  if (Math.abs(x - trail(z)) < clearance) continue
  if (layout.some(p => Math.hypot(x - p.x, z - p.z) < (name === 'Sunvault' ? 9 : 3.8))) continue
  place(name, x, z, .64 + .49 * random(), random() * 6.28)
}
basin(scene, seed, dusk, layout)
const stats: Record<string, number[]> = {}
let plantCalls = 0, plantTriangles = 0
const pivot = new T.Object3D()
for (const name of species) {
  stats[name] = []
  for (const tier of [0, 1, 2] as Tier[]) {
    const geo = grow(name, tier, seed)
    const tris = geo.index!.count / 3
    if (tris > [14000, 3500, 550][tier]) throw Error(name + ' over budget at tier ' + tier + ': ' + tris)
    stats[name].push(tris)
    const plants = layout.filter(p => {
      const d = Math.hypot(p.x - camera.position.x, p.z - camera.position.z)
      const level = q.has('tier') ? Number(q.get('tier')) : d < 26 ? 0 : d < 53 ? 1 : 2
      return p.name === name && tier === level
    })
    if (!plants.length) { geo.dispose(); continue }
    const batch = new T.InstancedMesh(geo, material, plants.length)
    batch.name = name + ' ' + tier
    batch.castShadow = batch.receiveShadow = true
    plants.forEach((p, i) => {
      pivot.position.set(p.x, height(p.x, p.z), p.z)
      pivot.rotation.y = p.yaw
      pivot.scale.setScalar(p.scale)
      pivot.updateMatrix()
      batch.setMatrixAt(i, pivot.matrix)
      const warm = .5 + .5 * Math.sin(p.yaw * 4)
      batch.setColorAt(i, new T.Color(.85 + .24 * warm, .97, 1.1 - .32 * warm))
    })
    batch.onAfterRender = (_renderer, _scene, eye) => {
      if (eye === camera) { plantCalls++; plantTriangles += batch.count * tris }
    }
    scene.add(batch)
  }
}

// Two metre survey rod with alternating twenty centimetre bands.
const staff = new T.InstancedMesh(new T.CylinderGeometry(.043, .043, .2, 12),
  new T.MeshStandardMaterial(), 10)
const x = -2.58, z = 3.12
for (let i = 0; i < 10; i++) {
  staff.setMatrixAt(i, new T.Matrix4().makeTranslation(x, height(x, z) + .1 + .2 * i, z))
  staff.setColorAt(i, new T.Color(i % 2 ? 0xff140e : 0xfffcf2))
}
staff.castShadow = true
scene.add(staff)
const pipeline = new T.RenderPipeline(renderer)
const main = pass(scene, camera).getTextureNode()
pipeline.outputNode = main.add(bloom(main, dusk ? .51 : .1, .38, dusk ? .64 : 1.67))
function render() {
  renderer.info.reset()
  plantCalls = plantTriangles = 0
  pipeline.render()
  return { stats, bytes, plantCalls, plantTriangles, frameCalls: renderer.info.render.drawCalls,
    backend: renderer.backend.constructor.name, count: layout.length }
}
render()
Object.assign(window, { desert: { render } })
window.addEventListener('resize', () => {
  renderer.setSize(innerWidth, innerHeight)
  camera.aspect = innerWidth / innerHeight
  camera.updateProjectionMatrix()
  render()
})
