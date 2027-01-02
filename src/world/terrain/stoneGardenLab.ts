/** Standalone lake specimen viewer. No terrain, physics registration or live planting. */
import * as T from 'three/webgpu'
import {
  abs, attribute, cos, float, Fn, fract, fwidth, max, mix, normalViewGeometry, positionGeometry, positionLocal, positionView, positionWorld,
  sin, smoothstep, time, uv, vec2, vec3, vec4,
} from 'three/tsl'
import { fastNoise3 } from '../../core/shaderF16'
import { batchCurvePivot } from '../curve'
import { keelBowNode } from '../seabed/keelBend'
import { solidGeometry } from './BenthicReef'
import { rng } from './noise'
import { seaWake, wakeCoverNode, wakeNode } from './seaWake'
import { gardenScale, ribbonWeed, stoneDome, type GardenDetail, type LakeBed } from './stoneGardens'

const query = new URLSearchParams(location.search)
const view = query.get('view') ?? 'group'
const detail: GardenDetail = query.get('detail') === 'middle' ? 'middle' : query.get('detail') === 'far' ? 'far' : 'near'
const bed: LakeBed = { depth: 3, bedHeight: 0, slope: 0, clearRadius: 2.4, shoreDistance: 8 }
const scene = new T.Scene()

// Fixed underwater daylight in the studio. The pale lines modulate albedo only.
const light = Fn(() => {
  const x = positionWorld.x.add(positionWorld.y.mul(0.34)), z = positionWorld.z.sub(positionWorld.y.mul(0.62))
  const a = x.mul(10).add(z.mul(4)).add(sin(z.mul(8).add(x.mul(2))).mul(1.75))
  const b = z.mul(11).sub(x.mul(3)).add(sin(x.mul(6).add(z.mul(5))).mul(1.51))
  const line = smoothstep(0, 0.21, abs(sin(a).add(cos(b)))).oneMinus()
  return vec3(1).add(vec3(1.4, 1, 0.56).mul(line))
})

function stoneMaterial() {
  const m = new T.MeshStandardNodeMaterial({ roughness: 0.84 })
  m.colorNode = Fn(() => {
    const lip = attribute('surf', 'vec2').y
    const u = attribute('bio', 'vec4').x
    const rock = attribute('color', 'vec3')
    const coarse = fastNoise3(positionGeometry.mul(9))
    const grain = fastNoise3(positionGeometry.mul(114))
    const fleck = fastNoise3(positionGeometry.mul(38))
    const f = u.mul(6).sub(0.5).add(coarse.mul(0.09)).add(fleck.mul(0.042)).add(grain.mul(0.024))
    const step = f.mul(2.64).add(coarse.mul(0.31)).add(fleck.mul(0.17)).add(grain.mul(0.1))
    const rim = fract(f.add(0.5)).sub(0.5)
    const fine = fract(step.add(0.5)).sub(0.5)
    const ledge = smoothstep(0.01, 0.19, abs(rim)).oneMinus()
    const split = smoothstep(0.025, 0.22, abs(fine)).oneMinus().mul(fleck.mul(0.31).add(0.53))
    const layer = smoothstep(0.58, 0.83, u).mul(smoothstep(0.04, 0.47, lip).oneMinus()).oneMinus()
    const cream = max(ledge, split).mul(layer).mul(lip.mul(0.7).add(0.3)).mul(grain.mul(0.21).add(0.67))
    const film = smoothstep(0.48, 0.68, u.add(coarse.mul(0.24))).mul(mix(float(1), smoothstep(-0.65, 0.12, sin(f.mul(6.283))), layer))
      .mul(smoothstep(-0.56, 0.15, grain))
    const layers = mix(mix(rock, vec3(0.115, 0.188, 0.019), film), vec3(0.81, 0.62, 0.38), cream)
    const under = smoothstep(0.045, 0.21, abs(rim.add(0.19))).oneMinus().mul(0.48)
      .add(smoothstep(0.01, 0.225, abs(fine.add(0.22))).oneMinus().mul(0.37))
    const shade = under.mul(layer).oneMinus().mul(grain.mul(0.15).add(1))
    return mix(rock, layers.mul(shade), smoothstep(0, 0.075, positionGeometry.y)).mul(light())
  })()
  return m
}

function ribbonMaterial() {
  const m = new T.MeshStandardNodeMaterial({ side: T.DoubleSide, roughness: 0.55 })
  // A single strip carries the fold. Let both edge and rib disappear
  // before either becomes a row of isolated bright pixels.
  const w = abs(uv().x), t = uv().y
  const resolved = smoothstep(0.09, 0.42, fwidth(uv().x)).oneMinus()
  const vein = smoothstep(0, 0.22, w).oneMinus()
  m.colorNode = Fn(() => {
    const edge = smoothstep(0.77, 1, w).mul(0.52).add(vein.mul(0.45)).mul(resolved)
    const c = mix(attribute('color', 'vec3'), vec3(0.66, 0.78, 0.15), edge.mul(smoothstep(0, 0.32, t)))
    return c.mul(t.mul(0.68).add(0.42).add(sin(w.mul(29).add(t.mul(8))).mul(0.03).mul(resolved))).mul(light())
  })()
  // Tangent along the signed width of the strip, in view space.
  const across = positionView.dFdx().mul(uv().x.dFdx()).add(positionView.dFdy().mul(uv().x.dFdy()))
  const fold = uv().x.mul(5).clamp(-1, 1).mul(0.25).mul(resolved)
  m.normalNode = normalViewGeometry.add(across.mul(fold.div(max(across.length(), 1e-7)))).normalize()
  const foot = batchCurvePivot('instance')
  m.positionNode = Fn(() => {
    const p = positionLocal.toVar()
    const h = max(p.y.sub(foot.y), 0)
    const share = positionGeometry.y.clamp(0, 1)
    const wake = wakeNode(foot.xz)
    const gap = max(wake.z.sub(wake.w).sub(p.y), foot.y.sub(wake.z.add(wake.w)))
    const push = wake.xy.mul(smoothstep(0.3, 1.5, gap).oneMinus())
    const phase = time.add(foot.x.mul(2.3)).sub(share.mul(1.4))
    const drift = vec2(sin(phase), cos(phase.mul(0.7))).mul(0.065)
    const lean = push.mul(0.78).add(drift).mul(share)
    const len = lean.length().max(1e-5)
    const angle = len.min(1.35)
    const bow = keelBowNode(vec4(push, wake.zw), foot.y, h, h.mul(sin(angle)), h.mul(cos(angle)), wakeCoverNode(foot.xz))
    const off = lean.div(len).mul(bow.x)
    return p.add(vec3(off.x, bow.y.sub(h), off.y))
  })()
  return m
}

function blades(fan: boolean) {
  const shape = ribbonWeed(fan ? 36 : 896, fan ? 'fan' : 'upright', detail)
  const g = new T.BufferGeometry()
  g.setAttribute('position', new T.BufferAttribute(shape.position, 3))
  g.setAttribute('color', new T.BufferAttribute(shape.color, 3))
  g.setAttribute('uv', new T.BufferAttribute(shape.uv, 2))
  g.setIndex(new T.BufferAttribute(shape.index, 1))
  g.computeVertexNormals()
  return g
}

type Pose = [x: number, z: number, size: number, yaw: number]
function specimens() {
  const leaf = ribbonMaterial(), stone = stoneMaterial()
  const shapes = [blades(true), blades(false), solidGeometry(stoneDome(539, false, detail), true), solidGeometry(stoneDome(812, true, detail), true)]
  const groups: Pose[][] = [[], [], [], []]
  const [fan, upright, dome, pair] = groups
  if (view === 'forms') {
    fan.push([-1.55, 0, 0.78, -1.8])
    upright.push([-0.58, 0, 1.04, -0.3])
    dome.push([0.46, 0, 0.93, 0.4])
    pair.push([1.59, 0, 1.18, 0.12])
  } else if (view === 'dome') {
    dome.push([0, 0, 1.34, 0.38])
    fan.push([-0.89, 0.13, 0.72, -0.1], [0.85, -0.15, 0.55, 0.11], [0.93, 0.04, 0.58, 0.13])
    upright.push([-0.81, -0.12, 0.81, 0.12], [-0.67, -0.42, 0.64, 0.13], [0.75, -0.32, 0.78, -0.18])
  } else {
    pair.push([0.54, -0.1, 1.86, 0.11])
    dome.push([-1.23, -0.38, 1.04, 0.17])
    fan.push([-0.61, 0.29, 0.86, 0.04], [-0.88, 0.23, 0.59, -0.17], [-1.34, 0.47, 0.62, 0.04],
      [1.63, 0.25, 0.56, 0.32], [1.4, 0.33, 0.59, 0.05], [0.14, -1.33, 0.88, -0.19], [-0.23, -1.39, 0.68, -0.13])
    upright.push([-0.77, -0.06, 1.05, 0.12], [-1.11, 0.38, 0.70, 0.13], [-1.57, 0.41, 0.54, -0.17],
      [-0.29, 0.27, 0.59, 0.08], [1.55, -0.36, 0.99, -0.33], [1.43, -0.02, 0.82, -0.1], [-0.03, -1.28, 0.93, 0.15])
    dome.push([-2.6, -3, 2.3, 0], [2.7, -4, 3, 0.4])
    upright.push([0.82, -2.95, 1.2, 1.3], [-1.1, -2.8, 1.43, 0])
  }
  shapes.forEach((shape, i) => {
    const mesh = new T.InstancedMesh(shape, i < 2 ? leaf : stone, groups[i].length)
    const p = shape.getAttribute('position')
    let radius = 0, height = 0
    for (let j = 0; j < p.count; j++) {
      height = Math.max(height, p.getY(j))
      radius = Math.max(radius, Math.hypot(p.getX(j), p.getZ(j)))
    }
    mesh.count = 0
    for (const [x, z, size, yaw] of groups[i]) {
      const scale = gardenScale(bed, height, radius, size, i < 2 ? 0.5 : 0.6)
      if (scale > 0) mesh.setMatrixAt(mesh.count++, new T.Matrix4().makeRotationY(-yaw).scale(new T.Vector3(scale, scale, scale)).setPosition(x, bed.bedHeight, z))
    }
    mesh.castShadow = mesh.receiveShadow = true
    if (mesh.count) scene.add(mesh)
    else mesh.dispose()
  })
  document.querySelector('output')!.textContent = shapes[0].index!.count / 3 + ' triangles per tuft · ' + shapes[2].index!.count / 3 + ' per dome'
}

function pebbles() {
  const rand = rng(2051)
  const floor = new T.Mesh(new T.PlaneGeometry(60, 60), new T.MeshStandardMaterial({ color: 0x35312d }))
  floor.rotation.x = -Math.PI / 2
  floor.receiveShadow = true
  scene.add(floor)
  const g = new T.IcosahedronGeometry(1, 1)
  const pebbles = new T.InstancedMesh(g, new T.MeshStandardMaterial({ roughness: 0.63 }), 4300)
  for (let i = 0; i < pebbles.count; i++) {
    const size = 0.019 + rand() ** 3 * 0.094
    const m = new T.Matrix4().makeRotationY(rand() * 6.28).scale(new T.Vector3(size, size * (0.32 + 0.34 * rand()), size * 0.74))
    pebbles.setMatrixAt(i, m.setPosition(rand() * 6 - 3, -0.006, rand() * 6 - 3.7))
    pebbles.setColorAt(i, new T.Color(0x393536).multiplyScalar(0.4 + 1.7 * rand() ** 3))
  }
  pebbles.receiveShadow = true
  scene.add(pebbles)
}

async function main() {
  const renderer = new T.WebGPURenderer({ antialias: true, forceWebGL: query.has('webgl') })
  await renderer.init()
  renderer.shadowMap.enabled = true
  document.body.appendChild(renderer.domElement)
  const close = view === 'dome'
  const camera = new T.PerspectiveCamera(close ? 44 : 45, 1, 0.03, 80)
  camera.position.set(0, close ? 0.94 : 1.12, close ? 1.5 : 3)
  camera.lookAt(0, close ? 0.18 : 0.5, 0)
  function resize() {
    camera.aspect = innerWidth / innerHeight
    camera.zoom = Math.min(1, camera.aspect / 1.58)
    camera.updateProjectionMatrix()
    renderer.setSize(innerWidth, innerHeight)
  }
  resize()
  window.addEventListener('resize', resize)
  scene.background = new T.Color(0x19688a)
  scene.fog = new T.FogExp2(0x19688a, 0.15)
  const sun = new T.DirectionalLight(0xfff2ce, 3.6)
  sun.position.set(-2.8, 5, 1.2)
  sun.castShadow = true
  sun.shadow.mapSize.set(2048, 2048)
  sun.shadow.normalBias = 0.005
  scene.add(sun, new T.HemisphereLight(0xccf3ff, 0x69747d, 1.45))
  pebbles()
  specimens()
  const form = document.querySelector('form')!
  if (query.has('clean')) form.style.display = 'none'
  for (const select of form.querySelectorAll('select')) {
    select.value = query.get(select.name) ?? select.value
    select.onchange = () => { query.set(select.name, select.value); location.search = query.toString() }
  }
  const hull = { x: -5, y: 0.88, z: 0.44, vx: 3, vy: 0, vz: 0, fx: 1, fz: 0, halfLength: 1.1, halfWidth: 0.78, halfHeight: 0.34, w: 1 }
  const movers = [hull]
  let active = false, last = performance.now()
  document.querySelector('button')!.onclick = () => { hull.x = -5; active = true }
  renderer.setAnimationLoop(() => {
    const now = performance.now(), dt = Math.min(0.05, (now - last) / 1000)
    last = now
    if (active) { hull.x += dt * hull.vx; active = hull.x < 5 }
    seaWake.update(dt, 0, 0, movers, active ? 1 : 0)
    renderer.render(scene, camera)
    document.body.dataset.ready = 'true'
  })
}

void main()
