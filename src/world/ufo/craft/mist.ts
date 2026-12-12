/**
 * Hull mist (#630): cold mist gathering on a craft's crest, creeping over and down its hull
 * and falling from its lower edge as a slow curtain that spreads and thins.
 *
 * It reads only `HullEnvelope`, so it works on any craft (and on anything else that can
 * describe itself as stacked sections). Each puff is a soft sprite whose density is noise
 * shaped and fades to nothing well inside its quad: no edge, no disc, no sticker. Puffs are
 * stepped on the CPU (a few hundred, a few microseconds) and drawn in one instanced draw.
 *
 * The flow: mist is heavier than air, so a puff on the hull slides outward and downhill,
 * held on the surface by the envelope's top at its radius; past the widest point it lets go
 * and falls, slowing to a drift, and spreads out below the craft.
 */
import * as THREE from 'three/webgpu'
import { attribute, clamp, color, dot, exp, float, mx_fractal_noise_float, time, uv, vec2, vec3 } from 'three/tsl'
import { archRng } from '../../architecture/grammar'
import { envelopeRadiusAt } from './build'
import { ufoParams } from './params'
import type { HullEnvelope } from './types'

const POOL = 640

interface Puff { x: number; y: number; z: number; dx: number; dz: number; vy: number; age: number; life: number; size: number; alive: boolean; seed: number }

let material: THREE.SpriteNodeMaterial | undefined
function mistMaterial(): THREE.SpriteNodeMaterial {
  if (material) return material
  const m = new THREE.SpriteNodeMaterial({ transparent: true, depthWrite: false })
  const a = attribute('aMist', 'vec4')
  const s = attribute('aMistLife', 'vec4')
  m.positionNode = a.xyz
  m.scaleNode = vec2(a.w, a.w)
  m.rotationNode = s.y.mul(6.28).add(time.mul(0.02))
  const q = uv().mul(2).sub(1)
  const life = s.x.toVarying('vMistLife')
  const seed = s.y.toVarying('vMistSeed')
  // Wide, low-contrast wisps: a gaussian body broken gently by slow low-frequency noise, so
  // neighbouring puffs melt into one sheet instead of reading as separate balls.
  const density = mx_fractal_noise_float(vec3(q.mul(0.7), seed.mul(17).add(time.mul(0.02))), 2, 2, 0.5).mul(0.5).add(0.55)
  const body = exp(dot(q, q).mul(-3.2)).sub(0.0408).max(0)
  m.colorNode = color(0xe4e9ec).mul(float(0.9).add(s.z.toVarying('vMistLight').mul(0.14)))
  m.opacityNode = clamp(body.mul(density).mul(density), 0, 1).mul(life).mul(ufoParams.mistOpacity.uniform)
  m.name = 'ufo-hull-mist'
  material = m
  return m
}

export class HullMist {
  readonly mesh: THREE.Mesh
  private readonly puffs: Puff[] = []
  private readonly a: Float32Array
  private readonly s: Float32Array
  private readonly geometry: THREE.InstancedBufferGeometry
  private readonly rng: () => number
  private readonly height: number
  private readonly maxR: number
  private spawn = 0

  constructor(private readonly env: HullEnvelope, seed = 1) {
    this.rng = archRng(seed ^ 0x3157)
    this.height = Math.max(1e-3, env.topY - env.bottomY)
    this.maxR = Math.max(...env.sections.map(s => Math.max(s.rx, s.rz)), this.height * 0.2)
    const plane = new THREE.PlaneGeometry(1, 1)
    this.geometry = new THREE.InstancedBufferGeometry().copy(plane as unknown as THREE.InstancedBufferGeometry)
    plane.dispose()
    this.a = new Float32Array(POOL * 4)
    this.s = new Float32Array(POOL * 4)
    this.geometry.setAttribute('aMist', new THREE.InstancedBufferAttribute(this.a, 4).setUsage(THREE.DynamicDrawUsage))
    this.geometry.setAttribute('aMistLife', new THREE.InstancedBufferAttribute(this.s, 4).setUsage(THREE.DynamicDrawUsage))
    this.geometry.instanceCount = 0
    for (let i = 0; i < POOL; i++) this.puffs.push({ x: 0, y: 0, z: 0, dx: 1, dz: 0, vy: 0, age: 0, life: 1, size: 1, alive: false, seed: this.rng() })
    this.mesh = new THREE.Mesh(this.geometry, mistMaterial())
    this.mesh.frustumCulled = false
    this.mesh.renderOrder = 5
    this.mesh.name = 'ufo-hull-mist'
    // Start part way through so the first frame already shows a settled flow.
    for (let i = 0; i < 240; i++) this.update(1 / 4)
  }

  /** Highest point of the hull's upper surface at horizontal distance r in direction (dx, dz). */
  private topAt(r: number, dx: number, dz: number): number {
    const sec = this.env.sections
    for (let k = sec.length - 1; k >= 0; k--) {
      if (envelopeRadiusAt(this.env, sec[k].y - 1e-6, dx, dz) >= r) return sec[k].y
    }
    return -Infinity
  }

  update(dt: number): void {
    const H = this.height, rng = this.rng
    const rate = ufoParams.mistRate.param.value
    const fall = ufoParams.mistFall.param.value
    // Speeds scale with the hull so a two kilometre shell pours as slowly as it should look.
    const creep = H * 0.018 * fall, drop = H * 0.03 * fall
    this.spawn += dt * rate * 30
    for (const p of this.puffs) {
      if (!p.alive) {
        if (this.spawn < 1) continue
        this.spawn -= 1
        const c = this.env.crest[Math.floor(rng() * this.env.crest.length)]
        let dx = c[0], dz = c[2]
        if (Math.hypot(dx, dz) < H * 0.02) { const a = rng() * Math.PI * 2; dx = Math.cos(a); dz = Math.sin(a) }
        else { const a = Math.atan2(dz, dx) + (rng() - 0.5) * 1.6; dx = Math.cos(a); dz = Math.sin(a) }
        const r0 = Math.hypot(c[0], c[2]) + rng() * H * 0.03
        Object.assign(p, { x: dx * r0, y: c[1] + H * 0.01, z: dz * r0, dx, dz, vy: 0, age: 0, life: 22 + rng() * 18, size: H * (0.09 + rng() * 0.07), alive: true })
        continue
      }
      p.age += dt
      const r = Math.hypot(p.x, p.z)
      const surface = this.topAt(r, p.dx, p.dz)
      const lift = p.size * 0.18
      let out = creep * (0.6 + p.seed * 0.8)
      if (p.y > surface + lift + 1e-6 || surface === -Infinity) {
        // Free of the hull: fall, slowing to a drift, and spread once below it.
        p.vy = Math.max(-drop, p.vy - drop * 0.6 * dt)
        if (p.y < this.env.bottomY) { p.vy *= 1 - 0.35 * dt; out *= 1.4 } else out *= 0.25
        p.y += p.vy * dt
        if (surface !== -Infinity) p.y = Math.max(p.y, surface + lift)
      } else {
        p.y = surface + lift
        p.vy = 0
      }
      const nr = r + out * dt
      p.x = p.dx * nr; p.z = p.dz * nr
      p.size += dt * H * 0.004
      if (p.age > p.life || p.y < this.env.bottomY - H * 0.9 || nr > this.maxR * 3) p.alive = false
    }
    let n = 0
    for (const p of this.puffs) {
      if (!p.alive) continue
      const t = p.age / p.life
      const alpha = Math.min(1, t / 0.12) * Math.min(1, (1 - t) / 0.35)
      this.a[n * 4] = p.x; this.a[n * 4 + 1] = p.y; this.a[n * 4 + 2] = p.z; this.a[n * 4 + 3] = p.size
      this.s[n * 4] = Math.max(0, alpha); this.s[n * 4 + 1] = p.seed; this.s[n * 4 + 2] = Math.min(1, Math.max(0, (p.y - this.env.bottomY) / H)); this.s[n * 4 + 3] = 0
      n++
    }
    this.geometry.instanceCount = n
    ;(this.geometry.getAttribute('aMist') as THREE.InstancedBufferAttribute).needsUpdate = true
    ;(this.geometry.getAttribute('aMistLife') as THREE.InstancedBufferAttribute).needsUpdate = true
  }

  dispose(): void {
    this.geometry.dispose()
    this.mesh.removeFromParent()
  }
}

export function disposeMistMaterial(): void {
  material?.dispose()
  material = undefined
}
