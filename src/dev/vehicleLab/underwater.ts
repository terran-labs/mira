/**
 * The lab's underwater look: what the studio adds when an exhibit asks to be shown submerged
 * (LabContext.setUnderwater). Everything is generated; no textures are fetched.
 *
 * - `caustic` is the net of light that sunlight draws through a rippled surface. The studio
 *   puts it on the seabed, and an exhibit may add it to its own materials' upward faces.
 * - `WaterAmbience` is the water itself as the eye reads it: a backdrop that is bright toward
 *   the surface and deep below, and silt hanging in the volume, which shows depth and scale.
 */
import { softenParticle } from '../../fx/softDepth'
import * as THREE from 'three/webgpu'
import { abs, attribute, clamp, cos, float, fract, length, mix, positionLocal, pow, sin, time, uv, vec2, vec3 } from 'three/tsl'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

const hermite = (x: N, edge0: number, invSpan: number): THREE.Node<'float'> => {
  const t = clamp(edge0 === 0 ? x.mul(invSpan) : x.sub(edge0).mul(invSpan), 0, 1)
  return t.mul(t).mul(float(3).sub(t.mul(2)))
}

/**
 * A caustic net over the plane position `p` (metres), 0 in the dark cells and 1 on the lines.
 * Four rounds of a warped interference pattern that drifts with time.
 */
export function caustic(p: N): N {
  // Two nets of different size, turned against each other, so no repeat shows across a wide floor.
  const turned = vec2(p.x.mul(.8).sub(p.y.mul(.6)), p.x.mul(.6).add(p.y.mul(.8)))
  return net(p.mul(.85)).mul(.62).add(net(turned.mul(.47).add(3.7)).mul(.38))
}

function net(p: N): N {
  const q = p.mul(1.9).mod(6.28318).sub(250)
  let i: N = q, c: N = float(1)
  for (let n = 0; n < 4; n++) {
    const t = time.mul(.42).mul(1 - 3.5 / (n + 1))
    i = q.add(vec2(cos(t.sub(i.x)).add(sin(t.add(i.y))), sin(t.sub(i.y)).add(cos(t.add(i.x)))))
    c = c.add(float(1).div(length(vec2(q.x.div(sin(i.x.add(t)).mul(200)), q.y.div(cos(i.y.add(t)).mul(200))))))
  }
  const base = abs(float(1.17).sub(pow(c.mul(0.25), 1.4)))
  const b2 = base.mul(base)
  const b4 = b2.mul(b2)
  return b4.mul(b4)
}

/** Colours of the water: far below, level with the eye, and up toward the surface. */
export const WATER = { deep: 0x032a36, level: 0x094a5b, high: 0x49c2ca }
const MOTES = 280

export class WaterAmbience {
  readonly group = new THREE.Group()
  private readonly backdrop: THREE.Mesh
  private readonly motes: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.SpriteNodeMaterial>

  constructor() {
    this.group.name = 'Water ambience'
    this.group.visible = false

    // Backdrop: a shell round the camera, graded by height, with the surface's light dancing overhead.
    const shell = new THREE.MeshBasicNodeMaterial({ side: THREE.BackSide, depthWrite: false })
    shell.fog = false
    const h = positionLocal.y.mul(0.01)
    const c = (hex: number) => { const k = new THREE.Color(hex); return vec3(k.r, k.g, k.b) }
    // Level with the eye it is exactly the fog's colour, so the seabed meets it without a line.
    const body = mix(mix(c(WATER.deep), c(WATER.level), hermite(h, -.45, 1 / .45)), c(WATER.high), hermite(h, 0, 1 / .95).pow(1.6))
    const overhead = caustic(positionLocal.xz.mul(.035)).mul(hermite(h, .45, 1 / .55)).mul(.3)
    shell.colorNode = body.add(vec3(.6, 1, .95).mul(overhead))
    this.backdrop = new THREE.Mesh(new THREE.SphereGeometry(100, 40, 20), shell)
    this.backdrop.frustumCulled = false
    this.backdrop.renderOrder = -20
    // It stays centred on whatever camera draws it, so it is never nearer on one side.
    this.backdrop.onBeforeRender = (_renderer, _scene, camera) => { this.backdrop.position.copy(camera.position); this.backdrop.updateMatrixWorld() }

    // Silt: specks that hang in a box round the stage and drift slowly through it.
    const plane = new THREE.PlaneGeometry(1, 1)
    const g = new THREE.InstancedBufferGeometry().copy(plane as unknown as THREE.InstancedBufferGeometry)
    plane.dispose()
    const seeds = new Float32Array(MOTES * 4)
    let s = 977
    const next = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296)
    for (let i = 0; i < seeds.length; i++) seeds[i] = next()
    g.setAttribute('moteSeed', new THREE.InstancedBufferAttribute(seeds, 4))
    g.instanceCount = MOTES
    const seed = attribute('moteSeed', 'vec4')
    const speck = new THREE.SpriteNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending })
    speck.fog = false
    const drift = vec3(time.mul(.006), time.mul(.004).mul(seed.w.add(.4)), time.mul(.003))
    const cell = fract(seed.xyz.add(drift))
    const sway = vec3(sin(time.mul(.5).add(seed.w.mul(30))), 0, sin(time.mul(.4).add(seed.x.mul(30)))).mul(.12)
    speck.positionNode = cell.sub(vec3(.5, 0, .5)).mul(vec3(20, 7, 20)).add(sway).add(vec3(0, .15, 0))
    const size = float(.018).add(seed.w.mul(.035))
    speck.scaleNode = vec2(size, size)
    const disc = float(1).sub(hermite(uv().sub(.5).length(), .12, 1 / .38))
    // Each speck fades in and out at the box's top and bottom, so none pops as it wraps.
    const wrap = hermite(cell.y, 0, 1 / .08).mul(float(1).sub(hermite(cell.y, .9, 10)))
    const twinkle = sin(time.mul(1.1).add(seed.y.mul(40))).mul(.3).add(.7)
    speck.colorNode = vec3(.62, .95, .92)
    speck.opacityNode = disc.mul(wrap).mul(twinkle).mul(.5)
    softenParticle(speck, .09)
    this.motes = new THREE.Mesh(g, speck)
    this.motes.name = 'Silt'
    this.motes.frustumCulled = false
    this.motes.renderOrder = 3
    this.group.add(this.backdrop, this.motes)
  }

  dispose(): void {
    for (const m of [this.backdrop, this.motes]) { m.geometry.dispose(); (m.material as THREE.Material).dispose() }
    this.group.removeFromParent()
  }
}
