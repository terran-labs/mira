/**
 * Hull mist (#630), in three looks for the owner to choose between (`ufo.mistLook`):
 *
 * 1. Pouring sheet: a thin sheet that clings to the hull, slides slowly outward and downhill
 *    over it and pours off its widest edge in long slow curtains that thin as they fall.
 * 2. Cloud shelf: a layered shelf of low cloud the craft stands in, banked around the hull's
 *    lower part and drifting slowly round it.
 * 3. Faint breath: a barely there veil around the whole hull that shows only when you look
 *    towards the light through it, the way breath shows against a low sun.
 *
 * It reads only `HullEnvelope`, so it works on any craft. Each puff is a soft sprite, wider or
 * taller as its look needs, whose density is a gaussian broken gently by slow broad noise and
 * reaches nothing well inside its quad: no edge, no disc, no outline (ART-STYLE section 7).
 * Puffs are many, large against the hull and faint each, so together they read as one body of
 * mist. They are stepped on the main thread and drawn in one instanced draw; switching look
 * reseeds them and builds nothing.
 */
import { softenParticle } from '../../../fx/softDepth'
import * as THREE from 'three/webgpu'
import {
  Fn, If, attribute, cameraFar, cameraNear, cameraPosition, clamp, color, dot, exp, float, ivec2, mix,
  modelScale, mx_fractal_noise_float, orthographicDepthToViewZ, perspectiveDepthToViewZ,
  positionView, positionWorld, pow, smoothstep, textureLoad, time, uniform, uv, vec2, vec3, viewportCoordinate,
} from 'three/tsl'
import { archRng } from '../../architecture/grammar'
import { ufoParams } from './params'
import type { HullEnvelope } from './types'

const POOL = 760

/** Where the key light comes from in the lab's scenes; `HullMist.setSun` changes it. */
const sun = uniform(new THREE.Vector3(-3, 2.2, 1.4).normalize())

interface Puff {
  x: number; y: number; z: number
  dx: number; dz: number; vy: number; spin: number
  age: number; life: number
  sx: number; sy: number; alpha: number
  alive: boolean; seed: number
}

let material: THREE.SpriteNodeMaterial | undefined
function mistMaterial(opaqueDepth?: THREE.DepthTexture): THREE.SpriteNodeMaterial {
  if (!opaqueDepth && material) return material
  const m = new THREE.SpriteNodeMaterial({ transparent: true, depthWrite: false })
  const a = attribute('aMist', 'vec4')
  const s = attribute('aMistLife', 'vec4')
  m.positionNode = a.xyz
  m.scaleNode = vec2(a.w, s.w)
  m.rotationNode = float(0)
  // How much this mist shows only against the light: 1 for the breath look, read per object.
  const breath = uniform(0).onObjectUpdate(({ object }) => (object?.userData?.mistBreath as number | undefined) ?? 0)
  const q = uv().mul(2).sub(1)
  const life = s.x.toVarying('vMistLife')
  const seed = s.y.toVarying('vMistSeed')
  const lit = s.z.toVarying('vMistLight')
  const density = mx_fractal_noise_float(vec3(q.mul(0.75), seed.mul(17).add(time.mul(0.015))), 2, 2, 0.5).mul(0.5).add(0.6)
  const body = exp(dot(q, q).mul(-3.2)).sub(0.0408).max(0)
  // Forward scattering: brightest looking towards the light through the mist.
  const toward = positionWorld.sub(cameraPosition).normalize()
  const phase = pow(clamp(dot(toward, sun), 0, 1), float(5)).mul(1.6).add(0.06)
  const shade = mix(color(0x9fa8b0), color(0xeef0f1), lit)
  const glow = color(0xfff0dc).mul(phase.mul(breath))
  m.colorNode = shade.add(glow)
  const opacity = clamp(body.mul(density).mul(density), 0, 1).mul(life).mul(ufoParams.mistOpacity.uniform).mul(mix(float(1), phase, breath))
  if (opaqueDepth) {
    const sceneDepth = textureLoad(opaqueDepth, ivec2(viewportCoordinate))
    // Match the sprite's world-space scale. A long curtain feathers by its narrow dimension.
    const width = a.w.mul(modelScale.x.abs()).min(s.w.mul(modelScale.y.abs()))
      .mul(0.5).max(1e-4).toVarying('vMistContactWidth')
    m.opacityNode = Fn(({ camera, renderer }) => {
      const alpha = opacity.toVar()
      If(alpha.greaterThan(0), () => {
        const depth = sceneDepth.r.toVar()
        const hasSurface = renderer.reversedDepthBuffer ? depth.greaterThan(0) : depth.lessThan(1)
        If(hasSurface, () => {
          const sceneZ = camera instanceof THREE.OrthographicCamera
            ? orthographicDepthToViewZ(depth, cameraNear, cameraFar)
            : perspectiveDepthToViewZ(depth, cameraNear, cameraFar)
          alpha.mulAssign(smoothstep(0, width, positionView.z.sub(sceneZ)))
        })
      })
      return alpha
    })()
  } else {
    m.opacityNode = opacity
    softenParticle(m, .45)
    material = m
  }
  m.name = 'ufo-hull-mist'
  return m
}

/** Radius of one envelope section along a horizontal direction (ux, uz unit). */
function sectionRadius(sec: { rx: number; rz: number }, ux: number, uz: number): number {
  return sec.rx > 0 && sec.rz > 0 ? 1 / Math.sqrt((ux / sec.rx) ** 2 + (uz / sec.rz) ** 2) : 0
}

export class HullMist {
  readonly mesh: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.SpriteNodeMaterial>
  private readonly puffs: Puff[] = []
  private readonly a: Float32Array
  private readonly s: Float32Array
  private readonly geometry: THREE.InstancedBufferGeometry
  private readonly rng: () => number
  private readonly height: number
  private readonly maxR: number
  private look = 0
  private spawn = 0

  constructor(private readonly env: HullEnvelope, seed = 1, private readonly opaqueDepth?: THREE.DepthTexture) {
    this.rng = archRng(seed ^ 0x3157)
    this.height = Math.max(1e-3, env.topY - env.bottomY)
    this.maxR = Math.max(...env.sections.map(s => Math.max(s.rx, s.rz)), this.height * 0.2)
    const plane = new THREE.PlaneGeometry(1, 1)
    this.geometry = new THREE.InstancedBufferGeometry().copy(plane as unknown as THREE.InstancedBufferGeometry)
    plane.dispose()
    this.a = new Float32Array(POOL * 4)
    this.s = new Float32Array(POOL * 4)
    this.geometry.setAttribute('aMist', new THREE.InstancedBufferAttribute(this.a, 4).setUsage(THREE.StreamDrawUsage))
    this.geometry.setAttribute('aMistLife', new THREE.InstancedBufferAttribute(this.s, 4).setUsage(THREE.StreamDrawUsage))
    this.geometry.instanceCount = 0
    for (let i = 0; i < POOL; i++) this.puffs.push({ x: 0, y: 0, z: 0, dx: 1, dz: 0, vy: 0, spin: 0, age: 0, life: 1, sx: 1, sy: 1, alpha: 1, alive: false, seed: this.rng() })
    this.mesh = new THREE.Mesh(this.geometry, mistMaterial(opaqueDepth))
    this.mesh.frustumCulled = false
    this.mesh.renderOrder = 5
    this.mesh.name = 'ufo-hull-mist'
    this.reset(this.currentLook())
  }

  /** Point the forward scattering at a scene's key light (a direction towards the light). */
  static setSun(direction: THREE.Vector3): void { sun.value.copy(direction).normalize() }

  private currentLook(): 1 | 2 | 3 {
    const v = Math.round(ufoParams.mistLook.param.value)
    return v === 2 ? 2 : v === 3 ? 3 : 1
  }

  /** Highest point of the hull's upper surface at horizontal distance r, along (ux, uz). */
  private topAt(r: number, ux: number, uz: number): number {
    const sec = this.env.sections
    for (let k = sec.length - 1; k >= 0; k--) if (sectionRadius(sec[k], ux, uz) >= r) return sec[k].y
    return -Infinity
  }

  /** Hull radius at height y along (ux, uz), interpolated between sections. */
  private radiusAt(y: number, ux: number, uz: number): number {
    const sec = this.env.sections
    if (y <= sec[0].y || y >= sec[sec.length - 1].y) return 0
    let i = 1
    while (i < sec.length - 1 && sec[i].y < y) i++
    const f = (y - sec[i - 1].y) / Math.max(1e-9, sec[i].y - sec[i - 1].y)
    return sectionRadius(sec[i - 1], ux, uz) * (1 - f) + sectionRadius(sec[i], ux, uz) * f
  }

  /** Reseed every puff for a look. Shelf and breath start already settled; the sheet pre-rolls. */
  private reset(look: 1 | 2 | 3): void {
    this.look = look
    this.mesh.userData.mistBreath = look === 3 ? 1 : 0
    for (const p of this.puffs) p.alive = false
    this.spawn = 0
    if (look === 1) for (let i = 0; i < 70; i++) this.step(0.9)
    else for (const p of this.puffs.slice(0, look === 2 ? 300 : 170)) this.born(p, true)
    this.write()
  }

  /** Start a puff for the current look. `settled` places it part way through its life. */
  private born(p: Puff, settled = false): void {
    const H = this.height, rng = this.rng, env = this.env
    const a = rng() * Math.PI * 2
    const ux = Math.cos(a), uz = Math.sin(a)
    p.alive = true; p.age = 0; p.vy = 0; p.dx = ux; p.dz = uz
    if (this.look === 1) {
      // From the crest: a thin flat sheet that will follow the hull down.
      const c = env.crest[Math.floor(rng() * env.crest.length)]
      const r0 = Math.hypot(c[0], c[2]) + rng() * H * 0.04
      if (Math.hypot(c[0], c[2]) > H * 0.02) { const b = Math.atan2(c[2], c[0]) + (rng() - 0.5) * 1.4; p.dx = Math.cos(b); p.dz = Math.sin(b) }
      p.x = p.dx * r0; p.y = c[1]; p.z = p.dz * r0
      p.life = 55 + rng() * 35
      p.sx = H * (0.16 + rng() * 0.1); p.sy = H * 0.05
      p.alpha = 0.55
      p.spin = 0
    } else if (this.look === 2) {
      // A shelf: three loose layers round the hull's lower part, standing off its surface.
      const layer = Math.floor(rng() * 3)
      const y = env.bottomY + H * (0.06 + layer * 0.13 + (rng() - 0.5) * 0.08)
      const r = Math.max(this.radiusAt(y, ux, uz), H * 0.05) + H * (0.06 + rng() * 0.5)
      p.x = ux * r; p.y = y; p.z = uz * r
      p.life = 80 + rng() * 60
      p.sx = H * (0.38 + rng() * 0.3); p.sy = H * (0.07 + rng() * 0.05)
      p.alpha = 0.5
      p.spin = (rng() < 0.5 ? -1 : 1) * (0.006 + rng() * 0.008)
    } else {
      // Breath: large faint puffs over the whole hull, just off its surface.
      const y = env.bottomY + H * (rng() * 1.1 - 0.05)
      const r = this.radiusAt(y, ux, uz) + H * (0.04 + rng() * 0.16)
      p.x = ux * r; p.y = y; p.z = uz * r
      p.life = 60 + rng() * 40
      p.sx = H * (0.35 + rng() * 0.25); p.sy = p.sx * 0.8
      p.alpha = 0.7
      p.spin = (rng() - 0.5) * 0.006
    }
    if (settled) p.age = rng() * p.life
  }

  private step(dt: number): void {
    const H = this.height
    const rate = ufoParams.mistRate.param.value
    const fall = ufoParams.mistFall.param.value
    const creep = H * 0.011 * fall, drop = H * 0.022 * fall
    if (this.look === 1) this.spawn += dt * rate * 9
    for (const p of this.puffs) {
      if (!p.alive) {
        if (this.look === 1) { if (this.spawn >= 1) { this.spawn -= 1; this.born(p) } }
        else if (rate > 0 && this.rng() < dt * 0.02 * rate) this.born(p)
        continue
      }
      p.age += dt
      if (this.look === 1) {
        const r = Math.hypot(p.x, p.z)
        const surface = this.topAt(r, p.dx, p.dz)
        const hold = p.sy * 0.35
        let out = creep * (0.6 + p.seed * 0.7)
        if (surface === -Infinity || p.y > surface + hold + 1e-6) {
          // Over the edge: fall slowly as a curtain, stretching downward, barely moving out.
          p.vy = Math.max(-drop, p.vy - drop * 0.35 * dt)
          p.y += p.vy * dt
          if (surface !== -Infinity) p.y = Math.max(p.y, surface + hold)
          out *= p.y < this.env.bottomY ? 0.5 : 0.12
          p.sy = Math.min(H * 0.32, p.sy + H * 0.012 * dt)
          p.sx = Math.max(H * 0.07, p.sx - H * 0.002 * dt)
        } else {
          p.y = surface + hold
          p.vy = 0
        }
        const nr = r + out * dt
        p.x = p.dx * nr; p.z = p.dz * nr
        if (p.age > p.life || p.y < this.env.bottomY - H * 1.1 || nr > this.maxR * 2.5) p.alive = false
      } else {
        // Shelf and breath drift slowly round the hull; breath also rises a little.
        const c = Math.cos(p.spin * dt), sn = Math.sin(p.spin * dt)
        const x = p.x * c - p.z * sn, z = p.x * sn + p.z * c
        p.x = x; p.z = z
        if (this.look === 3) p.y += H * 0.002 * dt
        if (p.age > p.life) this.born(p)
      }
    }
  }

  private write(): void {
    const H = this.height
    let n = 0
    for (const p of this.puffs) {
      if (!p.alive) continue
      const t = p.age / p.life
      const fade = Math.max(0, Math.min(1, t / 0.15) * Math.min(1, (1 - t) / 0.3))
      this.a[n * 4] = p.x; this.a[n * 4 + 1] = p.y; this.a[n * 4 + 2] = p.z; this.a[n * 4 + 3] = p.sx
      this.s[n * 4] = fade * p.alpha
      this.s[n * 4 + 1] = p.seed
      this.s[n * 4 + 2] = Math.min(1, Math.max(0, (p.y - this.env.bottomY) / H * 0.8 + 0.25))
      this.s[n * 4 + 3] = p.sy
      n++
    }
    this.geometry.instanceCount = n
    ;(this.geometry.getAttribute('aMist') as THREE.InstancedBufferAttribute).needsUpdate = true
    ;(this.geometry.getAttribute('aMistLife') as THREE.InstancedBufferAttribute).needsUpdate = true
  }

  update(dt: number): void {
    const look = this.currentLook()
    if (look !== this.look) this.reset(look)
    this.step(dt)
    this.write()
  }

  dispose(): void {
    this.geometry.dispose()
    if (this.opaqueDepth) this.mesh.material.dispose()
    this.mesh.removeFromParent()
  }
}

export function disposeMistMaterial(): void {
  material?.dispose()
  material = undefined
}
