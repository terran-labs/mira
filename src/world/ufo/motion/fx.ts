/**
 * The soft effects around a craft in the studies: the seam a fold opens from, motes of light
 * condensing onto a hull, mist and displaced air, the streak of an instant departure, and the
 * tractor beam's column of light with dust or spray drawn up through it.
 *
 * Art style (docs/ART-STYLE.md section 7, .claude/skills/mira-art-style): soft volumetric
 * falloffs and fine particles only. No hard-edged cutouts, no flat solid cones or discs: every
 * shape here fades to nothing at its edges, and the beam's cone is lit by how much light a
 * sightline crosses (strongest through its middle, none at its silhouette).
 *
 * Every effect is one mesh with one material built at construction and driven by uniforms
 * afterwards, so a study builds everything before it plays (build nothing in view).
 */
import { softenParticle } from '../../../fx/softDepth'
import * as THREE from 'three/webgpu'
import { abs, attribute, cameraPosition, color, cos, exp, float, fract, mix, mx_noise_float, normalWorld, positionLocal, positionWorld, pow, sin, smoothstep, time, uniform, uv, vec2, vec3 } from 'three/tsl'
import { stream } from './rng'

const uFloat = (v: number) => uniform(v)
const uVec3 = (v: THREE.Vector3) => uniform(v)
const uColor = (v: THREE.Color) => uniform(v)
export type UFloat = ReturnType<typeof uFloat>
export type UVec3 = ReturnType<typeof uVec3>
export type UColor = ReturnType<typeof uColor>

/**
 * Added light skips fog: fog would pull the quad's zero-light corners towards the fog colour and
 * draw a faint square around every glow (the craft halos had the same fault).
 */
function addedLight<M extends THREE.NodeMaterial>(m: M): M {
  m.fog = false
  return m
}

function instancedQuad(count: number, seed: number): THREE.InstancedBufferGeometry {
  const plane = new THREE.PlaneGeometry(1, 1)
  const g = new THREE.InstancedBufferGeometry().copy(plane as unknown as THREE.InstancedBufferGeometry)
  plane.dispose()
  const r = stream(seed)
  const seeds = new Float32Array(count * 4)
  for (let i = 0; i < seeds.length; i++) seeds[i] = r()
  g.setAttribute('fxSeed', new THREE.InstancedBufferAttribute(seeds, 4))
  g.instanceCount = count
  return g
}

/** The thin vertical seam of light a fold opens from and closes into. */
export class Seam {
  readonly sprite: THREE.Sprite
  readonly level: UFloat = uFloat(0)
  constructor(tint = 0xdff1ff) {
    const m = addedLight(new THREE.SpriteNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }))
    const p = uv().sub(0.5).mul(2)
    // Narrow across, long along, with a bright waist: a crack of light, soft at every edge.
    const across = exp(p.x.mul(p.x).mul(-60))
    const along = exp(p.y.mul(p.y).mul(-2.2))
    const flicker = mx_noise_float(vec2(p.y.mul(6), time.mul(3))).mul(0.25).add(0.85)
    m.colorNode = color(tint).mul(across.mul(along).mul(flicker).mul(this.level).mul(1.6))
    m.opacityNode = float(1)
    softenParticle(m, .16)
    this.sprite = new THREE.Sprite(m)
    this.sprite.renderOrder = 4
  }
  place(x: number, y: number, z: number, height: number, level: number): void {
    this.sprite.position.set(x, y, z)
    this.sprite.scale.set(height * 0.35, height * 1.7, 1)
    this.level.value = level
    this.sprite.visible = level > 0.002
  }
  dispose(): void { (this.sprite.material as THREE.Material).dispose(); this.sprite.geometry.dispose() }
}

/**
 * Motes of light that gather from a wide scatter onto the hull as `gather` goes 0 to 1, and
 * fade as the hull takes their light.
 */
export class Motes {
  readonly mesh: THREE.Mesh
  readonly centre: UVec3 = uVec3(new THREE.Vector3())
  readonly gather: UFloat = uFloat(1)
  readonly radius: UFloat = uFloat(5)
  readonly level: UFloat = uFloat(0)
  constructor(count = 260, tint = 0xfff0d2) {
    const g = instancedQuad(count, 0xc0de)
    const s = attribute('fxSeed', 'vec4')
    const m = addedLight(new THREE.SpriteNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }))
    const theta = s.x.mul(Math.PI * 2), z = s.y.mul(2).sub(1)
    const ring = float(1).sub(z.mul(z)).sqrt()
    const dir = vec3(cos(theta).mul(ring), z, sin(theta).mul(ring))
    const c = this.gather
    const far = this.radius.mul(1.2).add(float(55).mul(s.z.add(0.4)))
    const dist = mix(far, this.radius.mul(s.w.mul(0.5).add(0.6)), pow(c.max(0), 0.7))
    // A slow swirl as they come in, unwinding as they arrive.
    const swirl = float(1).sub(c).mul(2.4).mul(s.w.sub(0.5))
    const d2 = vec3(dir.x.mul(cos(swirl)).sub(dir.z.mul(sin(swirl))), dir.y, dir.x.mul(sin(swirl)).add(dir.z.mul(cos(swirl))))
    m.positionNode = this.centre.add(d2.mul(dist))
    const size = mix(float(2.4), float(0.7), c).mul(this.radius.mul(0.12).add(0.6))
    m.scaleNode = vec2(size, size)
    const p = uv().sub(0.5).mul(2)
    const disc = exp(p.dot(p).mul(-7))
    const twinkle = sin(time.mul(s.z.mul(6).add(3)).add(s.x.mul(40))).mul(0.3).add(0.7)
    m.colorNode = color(tint).mul(disc.mul(twinkle).mul(this.level).mul(float(1).sub(smoothstep(0.86, 1, c))).mul(3))
    m.opacityNode = float(1)
    softenParticle(m, .16)
    this.mesh = new THREE.Mesh(g, m)
    this.mesh.frustumCulled = false
    this.mesh.renderOrder = 4
  }
  set(x: number, y: number, z: number, radius: number, gather: number, level: number): void {
    this.centre.value.set(x, y, z); this.radius.value = radius; this.gather.value = gather; this.level.value = level
    this.mesh.visible = level > 0.002 && gather < 0.999
  }
  dispose(): void { this.mesh.geometry.dispose(); (this.mesh.material as THREE.Material).dispose() }
}

export type WispMode = 'ring' | 'spill' | 'column'

/**
 * Soft wisps of mist, dust or spray, in three arrangements:
 *  - ring: displaced air bursting outward from a point and sinking as it fades (the silent pop)
 *  - spill: mist pouring over a hull's crest and falling down its sides, endlessly
 *  - column: dust or spray drawn up a beam in a slow spiral
 */
export class Wisps {
  readonly mesh: THREE.Mesh
  readonly centre: UVec3 = uVec3(new THREE.Vector3())
  readonly age: UFloat = uFloat(0)
  readonly radius: UFloat = uFloat(6)
  readonly height: UFloat = uFloat(10)
  readonly level: UFloat = uFloat(0)
  readonly tint: UColor
  constructor(readonly mode: WispMode, count: number, tint = 0xeef2f4, additive = false) {
    this.tint = uColor(new THREE.Color(tint))
    const g = instancedQuad(count, mode === 'ring' ? 0x51 : mode === 'spill' ? 0x52 : 0x53)
    const s = attribute('fxSeed', 'vec4')
    const m = new THREE.SpriteNodeMaterial({ transparent: true, depthWrite: false, blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending })
    // Mist fogs like the air around it; added dust and spray do not (see addedLight).
    if (additive) addedLight(m)
    const ang = s.x.mul(Math.PI * 2)
    let pos, size, fade
    if (mode === 'ring') {
      const a = this.age
      const out = this.radius.mul(float(0.4).add(a.mul(2.6).mul(s.y.mul(0.6).add(0.7))))
      pos = this.centre.add(vec3(cos(ang).mul(out), s.z.sub(0.5).mul(this.radius).mul(0.35).sub(a.mul(this.radius).mul(0.35)), sin(ang).mul(out)))
      size = this.radius.mul(float(0.5).add(a.mul(1.6))).mul(s.w.mul(0.6).add(0.7))
      fade = pow(float(1).sub(a).max(0), 1.6).mul(smoothstep(0, 0.05, a))
    } else if (mode === 'spill') {
      // Each wisp has its own cycle: born at the crest, rolling outward and down the hull.
      const life = fract(time.mul(0.035).mul(s.w.mul(0.5).add(0.75)).add(s.y))
      const fall = pow(life, 1.4)
      const rr = this.radius.mul(float(0.25).add(fall.mul(1.05)).add(s.z.mul(0.15)))
      pos = this.centre.add(vec3(cos(ang).mul(rr), this.height.mul(fall).negate(), sin(ang).mul(rr).mul(0.45)))
      size = this.radius.mul(float(0.35).add(fall.mul(0.6))).mul(s.z.mul(0.5).add(0.75))
      fade = smoothstep(0, 0.12, life).mul(float(1).sub(smoothstep(0.6, 1, life)))
    } else {
      const life = fract(time.mul(float(0.18).add(s.w.mul(0.14))).add(s.y))
      const spin = ang.add(life.mul(5).mul(s.z.add(0.5)))
      const rr = this.radius.mul(s.z.sqrt().mul(0.85)).mul(float(1).sub(life.mul(0.55)))
      pos = this.centre.add(vec3(cos(spin).mul(rr), this.height.mul(life), sin(spin).mul(rr)))
      size = mix(float(0.12), float(0.34), s.w).mul(this.radius.mul(0.15).add(0.3))
      fade = smoothstep(0, 0.1, life).mul(float(1).sub(smoothstep(0.75, 1, life)))
    }
    m.positionNode = pos
    m.scaleNode = vec2(size, size)
    const p = uv().sub(0.5).mul(2)
    // A soft lump, its edge broken by noise so it never reads as a disc.
    const n = mx_noise_float(vec3(p.mul(2.2), s.x.mul(20).add(time.mul(0.1)))).mul(0.35)
    const body = exp(p.dot(p).mul(-3.2)).sub(.041).max(0).mul(float(1).add(n)).max(0)
    m.colorNode = this.tint
    m.opacityNode = body.mul(fade).mul(this.level).mul(mode === 'column' ? 1 : 0.55)
    if (additive) {
      m.colorNode = this.tint.mul(body.mul(fade).mul(this.level))
      m.opacityNode = float(1)
    }
    softenParticle(m, .52)
    this.mesh = new THREE.Mesh(g, m)
    this.mesh.frustumCulled = false
    this.mesh.renderOrder = 3
  }
  set(x: number, y: number, z: number, radius: number, height: number, age: number, level: number): void {
    this.centre.value.set(x, y, z); this.radius.value = radius; this.height.value = height; this.age.value = age; this.level.value = level
    this.mesh.visible = level > 0.002
  }
  dispose(): void { this.mesh.geometry.dispose(); (this.mesh.material as THREE.Material).dispose() }
}

/** The streak of an instant departure: a soft ribbon of light from where it was to where it is. */
export class Streak {
  readonly mesh: THREE.Mesh
  readonly level: UFloat = uFloat(0)
  private readonly a = new THREE.Vector3()
  private readonly b = new THREE.Vector3()
  constructor(tint = 0xe8f4ff) {
    const g = new THREE.PlaneGeometry(1, 1)
    g.translate(0, 0.5, 0)
    const m = addedLight(new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide }))
    const p = uv()
    const across = exp(p.x.sub(0.5).mul(p.x.sub(0.5)).mul(-40))
    const along = pow(p.y.max(0), 0.6).mul(smoothstep(1, 0.92, p.y).mul(0.6).add(0.4))
    m.colorNode = color(tint).mul(across.mul(along).mul(this.level))
    m.opacityNode = float(1)
    softenParticle(m, .16)
    this.mesh = new THREE.Mesh(g, m)
    this.mesh.frustumCulled = false
    this.mesh.renderOrder = 5
  }
  /** From tail to head, `width` metres wide, turned to face the camera. */
  place(tail: THREE.Vector3, head: THREE.Vector3, width: number, level: number, camera: THREE.Camera): void {
    this.level.value = level
    const len = tail.distanceTo(head)
    this.mesh.visible = level > 0.002 && len > 0.01
    if (!this.mesh.visible) return
    const up = this.a.subVectors(head, tail).normalize()
    const view = this.b.subVectors(camera.position, tail)
    if (view.lengthSq() > 1e-8) view.normalize()
    else view.set(0, 0, 1)
    const side = new THREE.Vector3().crossVectors(up, view)
    if (side.lengthSq() > 1e-8) side.normalize()
    else side.set(Math.abs(up.y) < 0.9 ? 0 : 1, Math.abs(up.y) < 0.9 ? 1 : 0, 0).cross(up).normalize()
    const normal = new THREE.Vector3().crossVectors(side, up)
    const basis = new THREE.Matrix4().makeBasis(side, up, normal)
    this.mesh.quaternion.setFromRotationMatrix(basis)
    this.mesh.position.copy(tail)
    this.mesh.scale.set(width, len, 1)
  }
  dispose(): void { this.mesh.geometry.dispose(); (this.mesh.material as THREE.Material).dispose() }
}

/**
 * The tractor beam: a widening column of light from the craft's underside emitter to the
 * ground. Lit by how much of the column a sightline crosses, so it glows through its middle and
 * fades to nothing at its silhouette, with slow bands rising through it and a soft pool where
 * it meets the ground. Dust or spray rises in it (a `Wisps` column).
 */
export class BeamLight {
  readonly group = new THREE.Group()
  readonly level: UFloat = uFloat(0)
  readonly lift: UFloat = uFloat(0)
  private readonly cone: THREE.Mesh
  private readonly pool: THREE.Mesh
  constructor(tint = 0xcfe9ff) {
    const geo = new THREE.CylinderGeometry(1, 1, 1, 64, 24, true)
    geo.translate(0, -0.5, 0)
    // Top radius is the emitter's, bottom the ground's: set by scaling the rings per vertex.
    const m = addedLight(new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide }))
    const along = positionLocal.y.negate() // 0 at the emitter, 1 at the ground
    const toEye = cameraPosition.sub(positionWorld)
    const view = toEye.div(toEye.length().max(1e-5))
    const facing = abs(normalWorld.dot(view))
    const depth = pow(facing.max(0), 1.8)
    const bands = sin(along.mul(26).sub(time.mul(2.2).add(this.lift.mul(3)))).mul(0.18).add(0.82)
    const grain = mx_noise_float(vec3(positionLocal.x.mul(3), along.mul(9).sub(time.mul(0.6)), positionLocal.z.mul(3))).mul(0.25).add(0.85)
    const ends = smoothstep(0, 0.06, along).mul(float(0.55).add(along.mul(0.45))).mul(float(1).sub(smoothstep(0.96, 1, along)).mul(0.6).add(0.4))
    m.colorNode = color(tint).mul(depth.mul(bands).mul(grain).mul(ends).mul(this.level).mul(0.55))
    m.opacityNode = float(1)
    softenParticle(m, .16)
    this.cone = new THREE.Mesh(geo, m)
    this.cone.renderOrder = 4
    const poolMat = addedLight(new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }))
    const q = uv().sub(0.5).mul(2)
    const r2 = q.dot(q)
    const ripple = sin(r2.sqrt().mul(18).sub(time.mul(2))).mul(0.12).add(0.88)
    poolMat.colorNode = color(tint).mul(exp(r2.mul(-3.5)).mul(ripple).mul(this.level).mul(0.45))
    poolMat.opacityNode = float(1)
    this.pool = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), poolMat)
    this.pool.rotation.x = -Math.PI / 2
    this.pool.renderOrder = 3
    this.group.add(this.cone, this.pool)
  }
  /** Emitter at (x, top, z), ground at `ground`; radii at both ends. */
  place(x: number, top: number, z: number, ground: number, topRadius: number, groundRadius: number, level: number, lift: number): void {
    const h = Math.max(0.1, top - ground)
    this.level.value = level; this.lift.value = lift
    this.group.visible = level > 0.002
    this.cone.position.set(x, top, z)
    this.cone.scale.set(1, h, 1)
    const pos = this.cone.geometry.getAttribute('position') as THREE.BufferAttribute
    // Rewrite radii only when they change (rarely: a slider), not every frame.
    const key = topRadius * 1000 + groundRadius
    if (this.cone.userData.key !== key) {
      this.cone.userData.key = key
      const base = (this.cone.userData.base ??= Float32Array.from(pos.array as Float32Array)) as Float32Array
      for (let i = 0; i < pos.count; i++) {
        const bx = base[i * 3], by = base[i * 3 + 1], bz = base[i * 3 + 2]
        const t = -by
        const r = topRadius + (groundRadius - topRadius) * t
        pos.setXYZ(i, bx * r, by, bz * r)
      }
      pos.needsUpdate = true
    }
    this.pool.position.set(x, ground + 0.12, z)
    this.pool.scale.setScalar(groundRadius * 3.2)
  }
  dispose(): void {
    this.cone.geometry.dispose(); (this.cone.material as THREE.Material).dispose()
    this.pool.geometry.dispose(); (this.pool.material as THREE.Material).dispose()
  }
}

