import * as T from 'three/webgpu'
import { uv, vec3, float } from 'three/tsl'
import { paint, botanical, random } from './atlas'
import { Surface, grow, species, radial } from './flora'
import { horizon, lagoon } from './lagoon'

const params = new URLSearchParams(location.search)
const view = params.get('shot'),
  dusk = view === 'dusk',
  close = view === 'closeup'
const seed = Number(params.get('seed') ?? 802),
  rng = random(seed)
const V = T.Vector3,
  C = T.Color,
  { sin, cos, PI } = Math
const scene = new T.Scene()
scene.fog = new T.FogExp2(dusk ? 0x805d98 : 0x9fe8f5, dusk ? 0.0105 : 0.011)
const camera = new T.PerspectiveCamera(close ? 39 : dusk ? 49 : 57, 1.6, 0.05, 350)
if (close) {
  camera.position.set(5.4, 3.15, 9.3)
  camera.lookAt(5, 0.78, 4)
} else if (dusk) {
  camera.position.set(8.4, 2.55, 14.8)
  camera.lookAt(5, 2.9, -5)
} else {
  camera.position.set(6.5, 4.9, 25)
  camera.lookAt(-3, 6.55, -4)
}
const renderer = new T.WebGPURenderer({ antialias: true })
renderer.setSize(1440, 900, false)
renderer.shadowMap.enabled = true
renderer.shadowMap.type = T.PCFShadowMap
document.body.appendChild(renderer.domElement)
await renderer.init()
if (!(renderer.backend as { isWebGPUBackend?: boolean }).isWebGPUBackend) throw Error('WebGPU required')
const sun = new T.DirectionalLight(dusk ? 0xff835c : 0xfff2d2, dusk ? 2.35 : 3.05)
sun.position.set(dusk ? 9 : 23, dusk ? 13 : 35, dusk ? -29 : 8)
sun.castShadow = true
sun.shadow.mapSize.set(3072, 3072)
Object.assign(sun.shadow.camera, { left: -31, right: 31, top: 31, bottom: -31, near: 0.5, far: 100 })
sun.shadow.normalBias = 0.035
sun.shadow.bias = -0.00019
sun.shadow.radius = 3
scene.add(
  sun,
  new T.HemisphereLight(dusk ? 0x9caaff : 0xdffbff, dusk ? 0xb24b94 : 0xffca95, dusk ? 0.89 : 1.45),
  horizon(dusk),
  lagoon(dusk),
)
const { map, bytes } = paint(seed)
const leaves = botanical(map, dusk, sun.position.clone().normalize())
const solid = new T.MeshStandardNodeMaterial({ vertexColors: true, side: T.DoubleSide })
function place(g: T.BufferGeometry, m: T.Material = solid) {
  const object = new T.Mesh(g, m)
  object.castShadow = object.receiveShadow = true
  scene.add(object)
  return object
}
const coast = (z: number) => 1.25 * sin(0.31 * z) + 1.3 * cos(0.14 * z) - 0.8
const height = (x: number, z: number) => {
  const d = coast(z) - x
  return Math.min(1.2, d * 0.29) + Math.max(0, -x - 10) * 0.15 + 0.09 * sin(z * 0.7 + x) * sin(x * 0.9)
}
const land = new Surface()
land.patch(210, 300, 2, (u, v) => {
  const x = u * 40 - 36,
    z = v * 91 - 65,
    h = height(x, z)
  const green = Math.min(1, Math.max(0, (Math.abs(x + 6 + sin(z * 0.32)) - 2) * 0.85 + 0.25 * sin(x * z)))
  const c = new C(0xffdfa2).lerp(new C(0x79ae39), green * Math.min(1, Math.max(0, h - 0.18)))
  return [new V(x, h, z), c.multiplyScalar(0.79 + 0.14 * rng() + 0.15 * cos(x + z))]
})
place(land.geometry())
const rock = new Surface()
function stack(x: number, z: number, h: number, r: number) {
  const phase = rng() * 6
  rock.patch(40, 23, 2, (u, t) => {
    const a = u * 2 * PI,
      crag = sin(7 * a + phase + 1.2 * t) + 0.6 * cos(17 * a + 0.3 * t) + 0.4 * sin(4 * a + t * 5)
    const radius = r * (1 + crag * 0.155 + 0.09 * sin(5 * a + 7 * t + phase)) * (1 - t ** 3) ** 0.59
    const p = radial(a, radius, h * t * (0.94 + 0.06 * sin(9 * a + phase) * (1 - t)) - 0.48).add(
      new V(x + t * r * 0.27, 0, z),
    )
    const c = new C(0x504854).lerp(new C(0x809a45), Math.max(0, t ** 7 + crag * 0.08))
    return [p, c.multiplyScalar(0.55 + 0.22 * crag + 0.45 * t + 0.14 * rng())]
  })
}
for (let i = 0; i < 32; i++) stack(-70 + 150 * rng(), -57 - 38 * rng(), 5 + 24 * rng(), 4 + 9 * rng())
for (let i = 0; i < 16; i++) stack(19 + 9 * rng(), -31 + 31 * rng(), 1 + 7 * rng(), 2 + 3 * rng())
for (let i = 0; i < 38; i++) {
  const z = -31 + 46 * rng()
  stack(coast(z) - 0.45 + rng() * 0.48, z, 0.47 + 0.77 * rng(), 0.15 + 0.85 * rng())
}
place(rock.geometry())

type Plant = { p: T.Vector3; scale: number; a: number; tint: T.Color }
const beds = species.map(() => [[], [], []] as Plant[][])
function plant(kind: number, x: number, y: number, z: number, scale: number, a = rng() * 6.28) {
  const p = new V(x, y, z),
    d = camera.position.distanceTo(p) / scale
  const lod = d < (kind < 2 ? 38 : 16) ? 0 : d < (kind < 2 ? 72 : 33) ? 1 : 2
  beds[kind][lod].push({ p, scale, a, tint: new C(0.74 + 0.35 * rng(), 0.8 + 0.23 * rng(), 0.78 + 0.31 * rng()) })
}
for (const [kind, x, z, k] of [
  [0, -2, 3, 1],
  [1, -12, 1, 1],
  [0, -13, 11, 1.17],
  [0, -3, -12, 0.89],
  [1, -5, -22, 0.94],
  [0, -1, -6, 0.5],
]) {
  plant(kind, x, height(x, z), z, k)
}
for (let i = 0; i < 94; i++) {
  const x = -12 - rng() * 19,
    z = -57 + rng() * 72
  plant(i % 3 ? 0 : 1, x, height(x, z), z, 0.6 + 0.91 * rng())
}
for (let i = 0; i < 36; i++) plant(i % 4 ? 0 : 1, 18 + rng() * 8, -0.2, -32 + rng() * 30, 0.44 + rng() * 0.66)
for (let i = 0; i < 400; i++) {
  const x = -14 + rng() * 13,
    z = -32 + rng() * 48
  if (Math.abs(x + 6 + sin(z * 0.32)) > 3 && height(x, z) > 0.48)
    plant(0, x, height(x, z) - 0.91, z, 0.078 + 0.057 * rng())
}
// Alternating half metre bands, with the foot seated on the sand.
const rod = new Surface(),
  foot = new V(-4.45, height(-4.45, 4), 4)
for (let i = 0; i < 4; i++)
  rod.tube(
    12,
    1,
    (t) => foot.clone().add(new V(0, 0.5 * (t + i), 0)),
    () => 0.057,
    i % 2 ? 0xff4317 : 0xffffff,
    0.18,
    3,
  )
place(rod.geometry(), leaves)

const blooms: T.Vector3[] = []
function flower(x: number, z: number, k: number) {
  plant(3, x, 0, z, k)
  blooms.push(new V(x, k * 0.88, z))
}
flower(5, 4, 1)
flower(2, 1, 0.65)
flower(7, 8, 0.79)
flower(10, -1, 0.73)
plant(2, 3.25, 4e-3, 5.6, 0.83, 0.57)
plant(2, 6.95, 0, 3.2, 0.76, 4.9)
const occupied = [
  [5, 4, 1.4],
  [3.25, 5.6, 1.34],
  [6.95, 3.2, 1.32],
  [2, 1, 1],
  [7, 8, 1],
  [10, -1, 1],
]
for (let i = 0; i < 121; i++) {
  const x = 1 + rng() * 17,
    z = -22 + rng() * 33,
    k = 0.33 + rng() * 0.6
  if (x < coast(z) + 1 || occupied.some(([a, b, r]) => Math.hypot(a - x, b - z) < r + 1.8 * k)) continue
  occupied.push([x, z, k * 1.63])
  if (i % 3 === 0) flower(x, z, k)
  else plant(2, x, 0, z, k)
}
const triangles = species.map((name, kind) => ({
  name,
  tiers: beds[kind].map((bed, lod) => {
    const g = grow(kind, lod, seed + kind),
      count = g.index!.count / 3
    if (count > [14000, 3500, 550][lod]) throw Error(name + ' over budget ' + count)
    if (bed.length) {
      const batch = new T.InstancedMesh(g, leaves, bed.length)
      bed.forEach(({ p, scale, a, tint }, i) => {
        batch.setMatrixAt(
          i,
          new T.Matrix4()
            .makeRotationY(a)
            .scale(new V(scale, scale, scale))
            .setPosition(p),
        )
        batch.setColorAt(i, tint)
      })
      batch.receiveShadow = batch.castShadow = true
      scene.add(batch)
    }
    return { count, instances: bed.length }
  }),
}))
// Local contact darkening under each floating rosette, above the reflection.
const contact = new T.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, color: 0x001536 })
contact.opacityNode = float(1).sub(uv().sub(0.5).length().mul(2)).max(0).pow(1.5).mul(0.92)
const floats = beds.slice(2).flat(2)
const shade = new T.InstancedMesh(new T.PlaneGeometry(1, 1).rotateX(-PI / 2), contact, floats.length)
floats.forEach(({ p, scale }, i) =>
  shade.setMatrixAt(i, new T.Matrix4().makeScale(scale * 5, 1, scale * 5).setPosition(p.x, 0.006, p.z)),
)
scene.add(shade)
if (dusk) {
  // Small points of light in the mist over the lagoon.
  const pollen = new T.MeshBasicNodeMaterial({ transparent: true, blending: T.AdditiveBlending, depthWrite: false })
  pollen.colorNode = vec3(0.31, 1, 0.92)
  pollen.opacityNode = float(1).sub(uv().sub(0.5).length().mul(2)).max(0).pow(2)
  const motes = new T.InstancedMesh(new T.PlaneGeometry(), pollen, 420)
  for (let i = 0; i < motes.count; i++) {
    const p = new V(rng() * 22 - 6, 0.12 + 4 * rng() ** 3, 9 - rng() * 30)
    const r = 0.032 + 0.14 * rng() ** 2
    motes.setMatrixAt(i, new T.Matrix4().compose(p, camera.quaternion, new V(r, r, r)))
  }
  scene.add(motes)
  const glow = new T.MeshBasicNodeMaterial({ transparent: true, blending: T.AdditiveBlending, depthWrite: false })
  glow.colorNode = vec3(1, 0.18, 0.29)
  glow.opacityNode = float(1).sub(uv().sub(0.5).length().mul(2)).max(0).pow(3).mul(0.63)
  const halos = new T.InstancedMesh(new T.PlaneGeometry(1, 1), glow, blooms.length)
  blooms.forEach((p, i) =>
    halos.setMatrixAt(i, new T.Matrix4().compose(p, camera.quaternion, new V(5, 5, 1).multiplyScalar(p.y))),
  )
  scene.add(halos)
}
renderer.info.autoReset = false
for (let i = 0; i < 3; i++) {
  renderer.info.reset()
  renderer.render(scene, camera)
  await new Promise(requestAnimationFrame)
}
Object.assign(window, { study: { backend: 'WebGPU', bytes, triangles, drawCalls: renderer.info.render.drawCalls } })
