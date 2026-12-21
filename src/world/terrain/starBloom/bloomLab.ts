/** Open astra-bloom.html?view=day|closeup|dusk|motion&level=hero|mid|impostor&seed=802.
 * With &capture the caller steps time in seconds using window.astra.draw(t).
 */
import * as T from 'three/webgpu'
import { pass } from 'three/tsl'
import { bloom } from 'three/addons/tsl/display/BloomNode.js'
import { bloomGeometry } from './bloomGeometry'
import { paintVeins, bloomSurface, atlasSize } from './bloomSurface'
import { mire } from './mire'
import { rng } from '../noise'

const query = new URLSearchParams(location.search)
const view = query.get('view') ?? 'day'
const dusk = view === 'dusk' || view === 'motion'
const day = view === 'day'
const seed = Number(query.get('seed') ?? 802)
const level = query.get('level') ?? 'hero'
const random = rng(seed)
const renderer = new T.WebGPURenderer({ antialias: true })
renderer.setSize(innerWidth, innerHeight)
renderer.toneMapping = T.ACESFilmicToneMapping
renderer.toneMappingExposure = dusk ? .95 : .84
renderer.info.autoReset = false
renderer.shadowMap.enabled = true
document.body.appendChild(renderer.domElement)
await renderer.init()
if (!('isWebGPUBackend' in renderer.backend)) throw Error('The star-bloom lab requires WebGPU')

const scene = new T.Scene(), bank = new T.Group()
const camera = new T.PerspectiveCamera(day ? 31 : 39, innerWidth / innerHeight, .05, 180)
scene.background = new T.Color(dusk ? 0x514574 : 0xfdeac8)
scene.fog = new T.Fog(dusk ? 0x403960 : 0x95bfcb, dusk ? 7 : 12, dusk ? 34 : 48)
scene.add(bank)
const hemi = new T.HemisphereLight(dusk ? 0x99b6ff : 0xc6e5ff, 0x579592, dusk ? .55 : 1.52)
const sun = new T.DirectionalLight(dusk ? 0x71a9ff : 0xffdfb3, dusk ? 1.21 : 3.4)
sun.position.set(-6, 9, 3)
sun.castShadow = true
sun.shadow.mapSize.set(2048, 2048)
Object.assign(sun.shadow.camera, { left: -8, right: 8, top: 7, bottom: -7, near: .1, far: 32 })
sun.shadow.normalBias = .016
const rim = new T.DirectionalLight(dusk ? 0xfd71ca : 0xffb676, dusk ? 1.8 : 2.5)
rim.position.set(3, 4, -6)
scene.add(sun, hemi, rim)

const pond = mire(scene, bank, dusk, seed)
const atlas = paintVeins(seed)
const hero = bloomGeometry('hero', seed), mid = bloomGeometry('mid', seed)
const phases = [0, .377, 1]
const surfaces = phases.map(() => bloomSurface(atlas, dusk))

// A distant plant holds a single pose. Bake the same shader into a transparent
// side view per phase, then reuse that sprite for distant copies of that phase.
function bake(index: number, phase: number) {
  const rt = new T.RenderTarget(256, 256)
  const isolated = new T.Scene(), ortho = new T.OrthographicCamera(-2.6, 2.6, 2.6, -2.6, .01, 20)
  ortho.position.set(0, 2.15, 8)
  surfaces[index].opening.value = phase
  const key = sun.clone()
  key.castShadow = false
  isolated.add(key, hemi.clone(), rim.clone(), new T.Mesh(hero, surfaces[index].material))
  renderer.setRenderTarget(rt)
  renderer.setClearColor(0, 0)
  renderer.render(isolated, ortho)
  renderer.setRenderTarget(null)
  // The render target's vertical axis runs opposite the sprite's UVs.
  rt.texture.repeat.y = -1
  rt.texture.offset.y = 1
  const sprite = new T.Sprite(new T.SpriteMaterial({ map: rt.texture, alphaTest: .25 }))
  sprite.scale.setScalar(5.2)
  sprite.position.y = 2.15
  return sprite
}
for (const i of day ? [0, 1, 2] : [2]) {
  const p = new T.Vector3(day ? [-4, -.61, 3.49][i] : 0, 0, day ? [.22, -.64, 0][i] : 0)
  const plant = level === 'impostor' ? bake(i, phases[i]) :
    new T.Mesh(level === 'mid' ? mid : hero, surfaces[i].material)
  plant.position.add(p)
  plant.position.y += .17
  if (plant instanceof T.Mesh) {
    plant.rotation.y = .19 - i * .31
    plant.castShadow = plant.receiveShadow = true
  }
  bank.add(plant)
  pond.mound(p, 1.58, .31)
  const spill = new T.PointLight(0x20fddf, dusk ? 5 : 1, 3)
  spill.position.copy(p).y = 1.72
  bank.add(spill)
}
pond.finish()
if (day) {
  // Survey staff with alternating ten centimetre bands and a flag every metre.
  for (let i = 0; i < 20; i++) {
    const staff = new T.Mesh(new T.CylinderGeometry(.039, .039, .1, 10),
      new T.MeshStandardMaterial({ color: i % 2 ? 0xff5826 : 0xfff4e2 }))
    staff.position.set(-5.23, .05 + i * .1, .85)
    bank.add(staff)
    if (i % 10 === 9) {
      const flag = new T.Mesh(new T.BoxGeometry(.22, .083, .04), staff.material)
      flag.position.copy(staff.position).x -= .09
      bank.add(flag)
    }
  }
}
// Floating pollen catches the light at different depths.
const dust = new T.InstancedMesh(new T.IcosahedronGeometry(1, 0),
  new T.MeshBasicMaterial({ color: new T.Color(0xffcc60).multiplyScalar(dusk ? 4 : 1.3) }), 480)
for (let i = 0; i < dust.count; i++) {
  const r = .003 + .018 * random() ** 3
  dust.setMatrixAt(i, new T.Matrix4().makeScale(r, r, r).setPosition(
    (random() - .5) * 21, random() ** 1.8 * 6, random() * 15 - 12))
}
bank.add(dust)
const pipeline = new T.RenderPipeline(renderer)
const main = pass(scene, camera).getTextureNode()
pipeline.outputNode = main.add(bloom(main, dusk ? .42 : .19, .37, dusk ? .57 : 1.3))
function draw(t: number) {
  renderer.info.reset()
  surfaces.forEach((s, i) => {
    s.seconds.value = t
    s.opening.value = view === 'motion' ? T.MathUtils.smoothstep(t, .05, 3.95) : phases[i]
  })
  dust.position.set(.12 * Math.sin(t), .06 * t % 3, .13 * Math.cos(t * .7))
  if (day) camera.position.set(.25, 5.22, 14.53)
  else if (view === 'closeup') camera.position.set(1.64, 7.26, 3.75)
  else if (view === 'motion') camera.position.set(2.4 - .85 * t, 3.72 + .54 * t, 7.51 - .47 * t)
  else camera.position.set(-2.16, 4.34, 7.98)
  camera.lookAt(day ? .26 : 0, day ? 2.03 : view === 'closeup' ? 2.67 : view === 'motion' ? 2.42 + .11 * t : 2.07, 0)
  pond.reflect(renderer, camera, t)
  pipeline.render()
}
draw(0)
const stats = {
  hero: hero.index!.count / 3, mid: mid.index!.count / 3, impostor: 2,
  atlasSize, backend: renderer.backend.constructor.name,
  frameCalls: renderer.info.render.drawCalls, frameTriangles: renderer.info.render.triangles,
}
Object.assign(window, { astra: { stats, draw } })
if (!query.has('capture')) {
  const start = performance.now()
  renderer.setAnimationLoop(ms => {
    const t = (ms - start) / 1000
    draw(view === 'motion' ? 5 - Math.abs(5 - t % 10) : t)
  })
}
