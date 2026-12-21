/** mire-veg-astra.html?view=daylight-grove|closeup|dusk&seed=802
 * Use tier=0,1,2 to inspect one mesh tier throughout the scene.
 */
import * as T from 'three/webgpu'
import { mix, pass, positionWorld, smoothstep, vec3 } from 'three/tsl'
import { bloom } from 'three/addons/tsl/display/BloomNode.js'
import { grow, species, type Kind, type Tier } from './flora'
import { paintVeins, surface, atlasSize } from './surface'
import { mire } from './marsh'
import { rng } from '../world/terrain/noise'

const query = new URLSearchParams(location.search)
const view = query.get('view')
const dusk = view === 'dusk', close = view === 'closeup'
const seed = Number(query.get('seed') ?? 802)
const random = rng(seed)
const renderer = new T.WebGPURenderer({ antialias: true })
renderer.setSize(innerWidth, innerHeight)
renderer.toneMapping = T.ACESFilmicToneMapping
renderer.toneMappingExposure = dusk ? .93 : .94
renderer.info.autoReset = false
renderer.shadowMap.enabled = true
document.body.appendChild(renderer.domElement)
await renderer.init()
if (!('isWebGPUBackend' in renderer.backend)) throw Error('WebGPU is required')

const scene = new T.Scene(), bank = new T.Group()
const camera = new T.PerspectiveCamera(close ? 40 : 41, innerWidth / innerHeight, .05, 180)
if (close) {
  camera.position.set(7.2, 3.68, 10.84)
  camera.lookAt(6.42, 1.49, 3.29)
} else {
  camera.position.set(dusk ? 1.9 : .35, dusk ? 3.6 : 5.4, dusk ? 21.3 : 21.6)
  camera.lookAt(0, dusk ? 4.08 : 4.21, .1)
}
scene.fog = new T.Fog(dusk ? 0x252244 : 0x78aea2, close ? 7 : 21, close ? 21 : dusk ? 43 : 51)
const sky = new T.MeshBasicNodeMaterial({ side: T.BackSide, fog: false })
sky.colorNode = mix(dusk ? vec3(.23, .075, .16) : vec3(1.42, 1.15, .69),
  dusk ? vec3(.009, .006, .045) : vec3(.071, .37, .46), smoothstep(0, 48, positionWorld.y))
scene.add(new T.Mesh(new T.SphereGeometry(125, 32, 16), sky))
scene.add(bank)
const hemi = new T.HemisphereLight(dusk ? 0x90bbff : 0xc6e5ff, 0x579592, dusk ? .41 : 1.64)
const sun = new T.DirectionalLight(dusk ? 0x71a9ff : 0xffdfb3, dusk ? .78 : 3.35)
sun.position.set(-11, 16, 8)
sun.castShadow = true
sun.shadow.mapSize.set(2048, 2048)
Object.assign(sun.shadow.camera, { left: -15, right: 15, top: 14, bottom: -14, near: .1, far: 48 })
sun.shadow.normalBias = .026
const rim = new T.DirectionalLight(dusk ? 0xfd71ca : 0xffb676, dusk ? 1.08 : 3.1)
rim.position.set(3, 4, -6)
scene.add(sun, hemi, rim)

const pond = mire(scene, bank, dusk, seed)
const atlas = paintVeins(seed)
const skin = surface(atlas, dusk)
const placements: { kind: Kind, at: T.Matrix4, distance: number }[] = []
function plant(kind: Kind, x: number, z: number, size: number, angle = random() * 6.28) {
  const floating = kind === 'lotus' || kind === 'pad'
  const p = new T.Vector3(x, floating ? 0 : .21, z)
  if (!floating) pond.mound(p.clone().setY(0), (kind === 'lantern' ? 1.37 : 2.69) * size, .42)
  const at = new T.Matrix4().makeRotationY(angle).scale(new T.Vector3().setScalar(size)).setPosition(p)
  placements.push({ kind, at, distance: camera.position.distanceTo(p) / size })
}

// Two separated banks leave an open channel through the roots.
plant('spire', -4.85, -.35, 1, .7)
plant('spire', 6.42, -6.51, .91, 2.1)
plant('spire', -10.6, -5.4, .8)
plant('crown', 4.05, 1.14, .88, 1.1)
plant('crown', -9.6, 2.8, 1.03)
plant('lantern', -2.94, 2.45, .93, .18)
plant('lantern', 7.61, 3.49, .81, .27)
plant('lantern', 2.68, -4.21, 1.16, 2.9)
plant('lantern', -8.61, -.71, 1.04)
plant('lotus', 5.55, 5.1, .91, 1.2)
plant('lotus', -3.65, 7.2, 1.08)
plant('lotus', 1.98, 7.72, .83)
plant('lotus', -7.82, 4.93, .8)
plant('lotus', -.66, -1.19, .64)
plant('pad', 7.94, 5.6, .86)
plant('pad', 3.04, 5.2, .63)
plant('pad', -1.11, 7.98, .56)
plant('pad', -6.1, 6.42, .65)
for (let j = 0; j < 3; j++) for (let i = -5; i <= 5; i++) {
  const x = i * 6.9 + random() * 4
  const z = -11 - j * 8.4 - random() * 3
  if (Math.abs(x) < 4 && j < 2) continue
  plant(random() < .57 ? 'spire' : 'crown', x, z, .65 + .35 * random())
  if (random() < .61) plant('lantern', x + 2.6, z + 2, .62 + .47 * random())
}
for (let i = 0; i < 120; i++) {
  const x = (random() - .5) * 33, z = 10 - random() * 22
  if (Math.abs(x) < 10 && z > -3) continue
  plant(i % 5 ? 'pad' : 'lotus', x, z, .18 + .39 * random())
}
pond.finish()
const costs: Record<string, { triangles: number, instances: number, height: number }[]> = {}
let batches = 0
const forced = query.has('tier') ? Number(query.get('tier')) : null
for (const kind of species) {
  costs[kind] = []
  for (const tier of [0, 1, 2] as Tier[]) {
    const geo = grow(kind, tier, seed)
    const group = placements.filter(p => p.kind === kind &&
      (forced ?? (p.distance < 28 ? 0 : p.distance < 46 ? 1 : 2)) === tier)
    costs[kind].push({ triangles: geo.index!.count / 3, instances: group.length, height: geo.boundingBox!.max.y })
    if (!group.length) { geo.dispose(); continue }
    const mesh = new T.InstancedMesh(geo, skin.material, group.length)
    group.forEach((p, i) => mesh.setMatrixAt(i, p.at))
    mesh.castShadow = tier !== 2
    mesh.receiveShadow = true
    bank.add(mesh)
    batches++
  }
}
if (!close && !dusk) {
  const staff = new T.InstancedMesh(new T.CylinderGeometry(.052, .052, .1, 12),
    new T.MeshStandardMaterial(), 20)
  for (let i = 0; i < 20; i++) {
    staff.setMatrixAt(i, new T.Matrix4().makeTranslation(-1.41, .05 + .1 * i, .68))
    staff.setColorAt(i, new T.Color(i % 2 ? 0xff4811 : 0xffffff))
  }
  bank.add(staff)
  for (const y of [.95, 1.95]) {
    const flag = new T.Mesh(new T.BoxGeometry(.32, .1, .04), new T.MeshStandardMaterial({color: 0xff4811}))
    flag.position.set(-1.25, y, .68)
    bank.add(flag)
  }
}
if (dusk) for (const [x, y, z, hue] of [[-2, 2, 3, 0xff9741], [6.2, 1.7, 3, 0x28ffff], [-4, 1, 7, 0xff6bad]]) {
  const spill = new T.PointLight(hue, 8, 5)
  spill.position.set(x, y, z)
  bank.add(spill)
}
const spores = new T.InstancedMesh(new T.IcosahedronGeometry(1, 0),
  new T.MeshBasicMaterial({ color: new T.Color(0xffcd69).multiplyScalar(dusk ? 3.8 : 1.3) }), 590)
for (let i = 0; i < spores.count; i++) {
  const r = .004 + .019 * random() ** 3
  spores.setMatrixAt(i, new T.Matrix4().makeScale(r, r, r).setPosition(
    (random() - .5) * 32, random() ** 1.8 * 9, random() * 21 - 14))
}
bank.add(spores)
const pipeline = new T.RenderPipeline(renderer)
const main = pass(scene, camera).getTextureNode()
pipeline.outputNode = main.add(bloom(main, dusk ? .47 : .2, .46, dusk ? .57 : 1.15))
function draw(t: number) {
  renderer.info.reset()
  skin.seconds.value = t
  spores.position.set(.18 * Math.sin(t), .09 * Math.sin(.74 * t), .13 * Math.cos(t * .7))
  pond.reflect(renderer, camera, t)
  pipeline.render()
  return { calls: renderer.info.render.drawCalls, triangles: renderer.info.render.triangles }
}
draw(0)
Object.assign(window, { grove: { costs, batches, atlasSize, draw, webgpu: true } })
if (!query.has('capture')) renderer.setAnimationLoop(ms => { draw(ms / 1000) })
