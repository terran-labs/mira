/** glacial-veg-astra.html?view=daylight-grove|closeup|dusk&seed=802
 * Use tier=0,1,2 to inspect one mesh tier throughout the scene.
 */
import * as T from 'three/webgpu'
import { pass } from 'three/tsl'
import { bloom } from 'three/addons/tsl/display/BloomNode.js'
import { grow, species, type Kind, type Tier } from './flora'
import { paintVeins, surface, atlasSize } from './surface'
import { shelf } from './shelf'
import { rng } from '../world/terrain/noise'

const query = new URLSearchParams(location.search)
const view = query.get('view')
const dusk = view === 'dusk',
  close = view === 'closeup'
const seed = Number(query.get('seed') ?? 802)
const random = rng(seed)
const renderer = new T.WebGPURenderer({ antialias: true })
renderer.setSize(innerWidth, innerHeight)
renderer.toneMapping = T.ACESFilmicToneMapping
renderer.toneMappingExposure = dusk ? 0.86 : 0.73
renderer.info.autoReset = false
renderer.shadowMap.enabled = true
document.body.appendChild(renderer.domElement)
await renderer.init()
if (!('isWebGPUBackend' in renderer.backend)) throw Error('WebGPU is required')

const scene = new T.Scene(),
  bank = new T.Group()
const camera = new T.PerspectiveCamera(close ? 40 : 41, innerWidth / innerHeight, 0.05, 180)

if (close) {
  camera.position.set(3.03, 5.63, 10.51)
  camera.lookAt(4.63, 0.97, 5.21)
} else {
  camera.position.set(0, dusk ? 3.17 : 4.9, 21.7)
  camera.lookAt(0, dusk ? 4.87 : 4.18, 0)
}
scene.fog = new T.Fog(dusk ? 0x393672 : 0xaed8f3, close ? 8 : 22, close ? 24 : 92)
scene.add(bank)
const hemi = new T.HemisphereLight(dusk ? 0x90bbff : 0xc6e5ff, 0x426caa, dusk ? 0.41 : 1.51)
const sun = new T.DirectionalLight(dusk ? 0x71a9ff : 0xffdfb3, dusk ? 0.78 : close ? 2.12 : 3.35)
sun.position.set(-11, 16, 8)
sun.castShadow = true
sun.shadow.mapSize.set(2048, 2048)
Object.assign(sun.shadow.camera, { left: -15, right: 15, top: 14, bottom: -14, near: 0.1, far: 48 })
sun.shadow.normalBias = 0.026
const rim = new T.DirectionalLight(dusk ? 0x967fff : 0xffdeb6, dusk ? 1.08 : 3.1)
rim.position.set(3, 4, -6)
scene.add(sun, hemi, rim)

const glacier = shelf(scene, bank, dusk, seed)
const atlas = paintVeins(seed)
const skin = surface(atlas, dusk)
const placements: { kind: Kind; at: T.Matrix4; distance: number }[] = []
function plant(kind: Kind, x: number, z: number, size: number, angle = random() * 6.28) {
  const p = new T.Vector3(x, 0.12 * size, z)
  glacier.drift(x, z, (kind === 'bristlecone' ? 3 : 1.62) * size, 0.19 * size)
  const at = new T.Matrix4().makeRotationY(angle).scale(new T.Vector3().setScalar(size)).setPosition(p)
  placements.push({ kind, at, distance: camera.position.distanceTo(p) / size })
}

// A clear lane of blue ice runs between the stands. All scenery is visual only.
plant('bristlecone', -6.34, -0.26, 1.09, 0.11)
plant('bristlecone', 6.85, -6, 0.98, 2.74)
plant('bristlecone', -10, -8, 0.84, 0.42)
plant('chimes', 6.62, 2.62, 1.04, 1.1)
plant('chimes', -3.51, 2.4, 0.81, 2.74)
plant('chimes', -10.66, 3.15, 0.77)
plant('sunrose', 4.64, 5.2, 1.08, 0.57)
plant('sunrose', -4.64, 6.6, 0.93, 0.83)
plant('sunrose', -7.4, 5, 0.61)
plant('sunrose', 7.83, 5.91, 0.63)
plant('sunrose', 2.54, 3.04, 0.55)
for (let i = 0; i < 48; i++) {
  const x = (random() - 0.5) * 57,
    z = -10 - random() * 23
  if (Math.abs(x) < 4.9) continue
  plant(i % 3 ? 'bristlecone' : 'chimes', x, z, 0.46 + 0.51 * random())
}
for (let i = 0; i < 91; i++) {
  const x = (random() - 0.5) * 31,
    z = random() * 24 - 16
  if (Math.abs(x) < 2.51 || (Math.abs(x) < 12 && z > 0)) continue
  plant(i % 4 ? 'sunrose' : 'chimes', x, z, 0.13 + 0.47 * random())
}
glacier.finish()
const costs: Record<string, { triangles: number; instances: number; height: number }[]> = {}
let batches = 0
const forced = query.has('tier') ? Number(query.get('tier')) : null
for (const kind of species) {
  costs[kind] = []
  for (const tier of [0, 1, 2] as Tier[]) {
    const geo = grow(kind, tier, seed)
    if (geo.index!.count / 3 > [14000, 3500, 550][tier]) throw Error(kind + ' exceeds tier ' + tier)
    const group = placements.filter(
      (p) => p.kind === kind && (forced ?? (p.distance < 28 ? 0 : p.distance < 46 ? 1 : 2)) === tier,
    )
    costs[kind].push({
      triangles: geo.index!.count / 3,
      instances: group.length,
      height: geo.boundingBox!.max.y,
    })
    if (!group.length) {
      geo.dispose()
      continue
    }
    const mesh = new T.InstancedMesh(geo, skin.material, group.length)
    group.forEach((p, i) => {
      mesh.setMatrixAt(i, p.at)
      mesh.setColorAt(i, new T.Color().setRGB(0.77 + 0.23 * random(), 0.85 + 0.15 * random(), 1))
    })
    mesh.castShadow = tier !== 2
    mesh.receiveShadow = true
    bank.add(mesh)
    batches++
  }
}
if (!close) {
  const staff = new T.InstancedMesh(
    new T.CylinderGeometry(0.052, 0.052, 0.1, 12),
    new T.MeshStandardMaterial(),
    20,
  )
  for (let i = 0; i < 20; i++) {
    staff.setMatrixAt(i, new T.Matrix4().makeTranslation(-1.41, 0.05 + 0.1 * i, 0.68))
    staff.setColorAt(i, new T.Color(i % 2 ? 0xff4811 : 0xffffff))
  }
  bank.add(staff)
  for (const y of [0.95, 1.95]) {
    const flag = new T.Mesh(
      new T.BoxGeometry(0.32, 0.1, 0.04),
      new T.MeshStandardMaterial({ color: 0xff4811 }),
    )
    flag.position.set(-1.25, y, 0.68)
    bank.add(flag)
  }
}
if (dusk)
  for (const [x, y, z, hue] of [
    [-2, 2, 3, 0xff9741],
    [6.2, 1.7, 3, 0x28ffff],
    [-4, 1, 7, 0x309eff],
  ]) {
    const spill = new T.PointLight(hue, 8, 5)
    spill.position.set(x, y, z)
    bank.add(spill)
  }
const snow = new T.InstancedMesh(
  new T.IcosahedronGeometry(1, 0),
  new T.MeshBasicMaterial({ color: new T.Color(0xbfefff).multiplyScalar(dusk ? 3.8 : 1.3) }),
  590,
)
for (let i = 0; i < snow.count; i++) {
  const r = 0.004 + 0.019 * random() ** 3
  snow.setMatrixAt(
    i,
    new T.Matrix4()
      .makeScale(r, r, r)
      .setPosition((random() - 0.5) * 32, random() ** 1.8 * 9, random() * 21 - 14),
  )
}
bank.add(snow)
const pipeline = new T.RenderPipeline(renderer)
const main = pass(scene, camera).getTextureNode()
pipeline.outputNode = main.add(bloom(main, dusk ? 0.47 : 0.2, 0.46, dusk ? 0.57 : 1.15))
function draw(t: number) {
  renderer.info.reset()
  skin.seconds.value = t
  snow.position.set(0.18 * Math.sin(t), 0.09 * Math.sin(0.74 * t), 0.13 * Math.cos(t * 0.7))
  glacier.reflect(renderer, camera, t)
  pipeline.render()
  return { calls: renderer.info.render.drawCalls, triangles: renderer.info.render.triangles }
}
draw(0)
Object.assign(window, { grove: { costs, batches, atlasSize, draw, webgpu: true } })
if (!query.has('capture'))
  renderer.setAnimationLoop((ms) => {
    draw(ms / 1000)
  })
