/**
 * Life over open lava: flames licking up in patches that drift, embers and sparks rising and
 * curling in the heat, sparks hopping where the lava laps the shore, and wisps of smoke along
 * the edge, lit orange from below.
 *
 * Generated entirely on the GPU, with no per-frame uploads. Every particle has a fixed home in a
 * square of world space that tiles round the camera (wrapped into the square centred on the
 * lens), so the field never runs out and stays put as you drive. Each frame the vertex shader
 * reads the bed height texture under a particle's home: over open lava it may be a flame or an
 * ember, within a metre of the shore a spark or a wisp, and anywhere else nothing (scaled to
 * zero). Flames only burn where a slow noise field is high, so they gather in patches that
 * wander across the lake.
 *
 * Drawn only on worlds with a lava sea; inland lava has its vents (Emitters). The count is the
 * ambient share of the lava particle budget (params.ts PARTICLE_SHARES), scaled by lava.fire
 * and lava.embers.
 */
import * as T from 'three/webgpu'
import {
  Fn, If, attribute, cameraPosition, cos, float, floor, fract, max, mix, positionGeometry, renderGroup, select, sin, smoothstep, texture, time, uniform, uv, vec2, vec3, vec4,
} from 'three/tsl'
import type { System } from '../core/Game'
import { qualityBudget } from '../core/quality'
import { NO_BED, type WaterBed } from '../world/water/bed'
import { applyCurve } from '../world/curve'
import type { WaveField } from '../world/water/surface'
import { LAVA_CONTACTS, getLavaContacts } from './material'
import { PARTICLE_SHARES, contactGlow, lavaEmbers, lavaFire, particleBudget, windX, windZ } from './params'

/** Edge of the square of particles round the camera, metres. */
const BOX = 110
/** Largest batch: the ambient share of the largest budget. */
export const AMBIENT_CAPACITY = Math.floor(4800 * PARTICLE_SHARES.ambient)

/** Particles to draw for a total lava budget and the two amount sliders, never above the ambient share. */
export function ambientCount(budget: number, fire = 1, embers = 1): number {
  const share = Math.floor(Math.max(0, budget) * PARTICLE_SHARES.ambient)
  const amount = Math.max(0, Math.min(1, (Math.max(0, fire) + Math.max(0, embers)) / 2))
  return Math.min(AMBIENT_CAPACITY, share, Math.floor(share * amount))
}

const hash = (v: T.Node<'vec2'>) => fract(sin(v.dot(vec2(127.1, 311.7))).mul(43758.5453))
const noise = (v: T.Node<'vec2'>) => {
  const i = floor(v), f = fract(v), u = f.mul(f).mul(float(3).sub(f.mul(2)))
  return mix(mix(hash(i), hash(i.add(vec2(1, 0))), u.x), mix(hash(i.add(vec2(0, 1))), hash(i.add(vec2(1, 1))), u.x), u.y)
}

export class LavaAmbient implements System {
  readonly glow: T.Mesh<T.InstancedBufferGeometry, T.SpriteNodeMaterial>
  readonly smoke: T.Mesh<T.InstancedBufferGeometry, T.SpriteNodeMaterial>
  private readonly level = uniform(0)
  private readonly fire = uniform(1)
  private readonly embers = uniform(1)
  private readonly contactFire = uniform(1)
  private readonly seaActive = uniform(1)
  private readonly wind = uniform(new T.Vector2())
  private readonly dim = uniform(1)
  private readonly activeContacts = uniform(0)
  private readonly contacts = Array.from({ length: LAVA_CONTACTS }, () => uniform(new T.Vector4(0, -1e6, 0, 0)))
  /** Lava swell components (kx, kz, phase, amplitude), so flames ride the surface. */
  private readonly swell = Array.from({ length: 4 }, () => uniform(new T.Vector4()))
  /** Upright cylindrical-billboard flames anchored vertically in world space. */
  readonly flames: T.Mesh<T.InstancedBufferGeometry, T.MeshBasicNodeMaterial>
  private readonly bedMap = texture(NO_BED)
  private readonly bedFrame = uniform(new T.Vector3(1 / 2048, 0, 0))
  on = false

  constructor(private readonly scene: T.Scene) {
    const plane = new T.PlaneGeometry(1, 1)
    const g = new T.InstancedBufferGeometry().copy(plane as unknown as T.InstancedBufferGeometry)
    const flamePlane = new T.PlaneGeometry(1, 1)
    flamePlane.translate(0, 0.5, 0)
    const flameGeometry = new T.InstancedBufferGeometry().copy(flamePlane as unknown as T.InstancedBufferGeometry)
    plane.dispose()
    flamePlane.dispose()
    const seeds = new Float32Array(AMBIENT_CAPACITY * 4)
    let s = 4093
    const next = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296)
    for (let i = 0; i < seeds.length; i++) seeds[i] = next()
    g.setAttribute('lavaSeed', new T.InstancedBufferAttribute(seeds, 4))
    g.instanceCount = 0
    const smokeGeometry = g.clone()
    flameGeometry.setAttribute('lavaSeed', new T.InstancedBufferAttribute(seeds, 4))
    flameGeometry.instanceCount = 0
    for (const u of [this.level, this.fire, this.embers, this.contactFire, this.seaActive, this.wind, this.dim, this.activeContacts, ...this.contacts, ...this.swell]) {
      (u as unknown as { setGroup(g: unknown): { onRenderUpdate(f: () => unknown): void } }).setGroup(renderGroup).onRenderUpdate(() => u.value)
    }

    const seed = attribute('lavaSeed', 'vec4')
    // Type by seed: 0..0.11 vehicle contact collar flame, 0.11..0.48 open/shore flame, 0.48..0.82 ember, 0.82..0.92 spark, rest smoke wisp.
    const kind = seed.w
    const isContactFlame = kind.lessThan(0.11).and(this.activeContacts.greaterThan(0))
    const isSeaFlame = isContactFlame.not().and(kind.lessThan(0.48))
    const isFlame = isContactFlame.or(isSeaFlame)
    const isEmber = kind.greaterThanEqual(0.48).and(kind.lessThan(0.82))
    const isSpark = kind.greaterThanEqual(0.82).and(kind.lessThan(0.92))

    // Home in a generous world-anchored wrapping square around the camera. Increasing the flame
    // window keeps flames inside ~44 m radius stationary during vehicle camera orbits.
    const box = select(isFlame, float(BOX * 0.9), float(BOX))
    const camXZ = cameraPosition.xz
    const seaHome = fract(seed.xy.sub(camXZ.div(box))).sub(0.5).mul(box).add(camXZ)

    // Pick an active vehicle contact collar for dedicated intersection flames.
    const contactPick = Fn(() => {
      const idx = floor(fract(seed.x.mul(7.13).add(seed.y.mul(3.71))).mul(max(this.activeContacts, float(1))))
      const picked = vec4(0, -1e6, 0, 0).toVar()
      for (let i = 0; i < LAVA_CONTACTS; i++) {
        If(picked.w.lessThanEqual(0).and(idx.lessThan(i + 0.5)).and(this.contacts[i].w.greaterThan(0)), () => {
          picked.assign(this.contacts[i])
        })
      }
      return picked
    })()

    const life = select(isFlame, float(1.4).add(seed.z.mul(0.9)), select(isEmber, float(3).add(seed.z.mul(2)), select(isSpark, float(0.9).add(seed.z.mul(0.6)), float(5).add(seed.z.mul(3)))))
    const age = fract(time.div(life).add(seed.z.mul(7.3)))
    const ringAngle = seed.y.mul(Math.PI * 2).add(time.mul(0.35).mul(seed.x.sub(0.5)))
    const ringRadius = contactPick.w.mul(float(0.68).add(seed.z.mul(0.52)))
    const contactHome = contactPick.xz.add(vec2(cos(ringAngle), sin(ringAngle)).mul(ringRadius))
    const home = select(isContactFlame, contactHome, seaHome)

    const bed = this.bedMap.sample(home.mul(this.bedFrame.x).add(this.bedFrame.y.add(0.5))).level(float(0)).r.add(this.bedFrame.z)
    const depth = this.level.sub(bed)
    const open = smoothstep(0.35, 0.8, depth)
    const shore = smoothstep(-0.12, 0.12, depth).mul(float(1).sub(smoothstep(0.45, 0.95, depth)))

    // Drifting patches across open lava, plus stronger intensity along terrain shorelines and vehicle contacts.
    const patch = smoothstep(0.46, 0.64, noise(home.mul(0.022).sub(this.wind.mul(time.mul(0.02)))).mul(0.7).add(noise(home.mul(0.09).add(time.mul(0.05))).mul(0.3)))
    const nearContactBoost = Fn(() => {
      const boost = float(0).toVar()
      for (let i = 0; i < LAVA_CONTACTS; i++) {
        If(this.contacts[i].w.greaterThan(0), () => {
          const dc = home.sub(this.contacts[i].xz).length()
          const reach = max(this.contacts[i].w.mul(2.5), float(1))
          boost.assign(boost.max(float(1).sub(smoothstep(float(0.4), reach, dc))))
        })
      }
      return boost
    })()

    const drift = this.wind.mul(age).mul(life).mul(0.6)
    const curl = vec2(sin(time.mul(1.7).add(seed.x.mul(40))), sin(time.mul(1.3).add(seed.y.mul(40)))).mul(age.mul(0.9))
    const contactLift = select(isContactFlame, float(0.45), float(0))
    const flameHeightScale = float(1.15).add(seed.z.mul(1.8)).add(shore.mul(0.45)).add(contactLift).mul(this.fire)
    const emberH = float(3).add(seed.z.mul(7))
    const hop = seed.z.mul(2.2).add(1.4)
    const sparkY = age.mul(life).mul(hop).sub(age.mul(life).pow(2).mul(4.9)).max(0)
    // Flames stand rooted on the lava surface and stretch upward via their bottom-anchored height rather than flying detached.
    const rise = select(isFlame, age.mul(0.28).mul(flameHeightScale), select(isEmber, age.mul(emberH), select(isSpark, sparkY, age.mul(3.5))))
    const sideways = select(isFlame, drift.mul(0.28), select(isEmber, curl.add(drift), select(isSpark, vec2(seed.x.sub(0.5), seed.y.sub(0.5)).mul(age.mul(2.2)), drift)))

    let lift: T.Node<'float'> = float(0)
    for (const u of this.swell) lift = lift.add(u.w.mul(sin(u.x.mul(home.x).add(u.y.mul(home.y)).add(u.z))))
    const surfaceBaseY = select(isContactFlame, contactPick.y.sub(0.05), this.level.add(0.05).add(lift))
    const position = vec3(home.x.add(sideways.x), surfaceBaseY.add(rise), home.y.add(sideways.y))

    // Ascending smoothstep edges keep GPU culling & wrapping strictly well-defined on WGSL and GLSL ES 3.00.
    const offCentre = home.sub(camXZ).abs()
    const inBox = float(1).sub(smoothstep(box.mul(0.38), box.mul(0.5), offCentre.x.max(offCentre.y)))
    const seaFireWeight = open.mul(patch).max(shore.mul(0.9)).max(nearContactBoost).mul(this.seaActive).mul(this.fire.min(1))
    const contactFireWeight = contactPick.w.greaterThan(0).select(1, 0).mul(this.fire.min(1)).mul(this.contactFire.min(1.5))
    const flameWhere = inBox.mul(select(isContactFlame, contactFireWeight, seaFireWeight))
    const nonFlameWhere = inBox.mul(this.seaActive).mul(select(isEmber, open.mul(patch.mul(0.7).add(0.3)).mul(this.embers.min(1)), shore.mul(this.embers.min(1))))
    const where = select(isFlame, flameWhere, nonFlameWhere)

    const fade = smoothstep(0, 0.14, age).mul(float(1).sub(smoothstep(0.55, 1, age)))
    const flameWidth = float(0.65).add(seed.y.mul(seed.y).mul(1.85)).mul(float(1).sub(age.mul(0.45))).mul(this.fire.max(0.5).min(1.5)).mul(float(1).add(shore.mul(0.25)).add(nearContactBoost.mul(0.3)))
    const size = select(isFlame, flameWidth, select(isEmber, float(0.14).add(seed.y.mul(0.16)), float(0.09).add(seed.y.mul(0.08)))).mul(where.greaterThan(0.02).select(1, 0))
    const r = uv().sub(0.5).length()
    const disc = float(1).sub(smoothstep(0.08, 0.5, r))

    // Multi-tongue world-anchored procedural flame silhouette on upright bottom-anchored quad.
    const fy = uv().y
    const windLean = drift.mul(0.4)
    const turbulence = noise(vec2(uv().x.mul(3.4).add(seed.x.mul(29)), fy.mul(2.8).sub(time.mul(3.1).add(seed.y.mul(13))))).sub(0.5)
    const sway = sin(fy.mul(5.5).add(time.mul(7.5)).add(seed.x.mul(30))).mul(0.08).add(turbulence.mul(0.18)).mul(fy)
    const half = float(0.48).mul(float(1).sub(fy.mul(0.72))).max(0.03)
    const tongueCut = noise(vec2(uv().x.mul(5.2).add(seed.y.mul(19)), fy.mul(1.9).sub(time.mul(4.2)))).mul(0.32).mul(fy)
    const lickDist = uv().x.sub(0.5).add(sway).abs().add(tongueCut.mul(0.45))
    const lick = float(1).sub(smoothstep(half.mul(0.08), half, lickDist)).mul(smoothstep(0, 0.12, fy)).mul(float(1).sub(smoothstep(0.45, 1, fy)))

    const glow = new T.SpriteNodeMaterial({ transparent: true, depthWrite: false, blending: T.AdditiveBlending })
    glow.fog = false
    glow.positionNode = position
    glow.scaleNode = vec2(size, size).mul(isEmber.or(isSpark).select(1, 0))
    const flicker = sin(time.mul(14).add(seed.y.mul(60))).mul(0.14).add(sin(time.mul(6.7).add(seed.x.mul(20))).mul(0.12)).add(0.86)
    const body = mix(vec3(0.45, 0.06, 0.01), vec3(2.3, 0.78, 0.12), smoothstep(0.05, 0.42, fy))
    const flameColour = mix(mix(body, vec3(2.8, 1.35, 0.3), smoothstep(0.45, 0.82, fy)), vec3(0.75, 0.09, 0.01), age).mul(flicker)
    const emberColour = mix(vec3(5, 2.6, 0.6), vec3(1.4, 0.15, 0.01), age)
    glow.colorNode = emberColour.mul(this.dim)
    glow.opacityNode = disc.mul(disc).mul(fade).mul(where)
    this.glow = new T.Mesh(g, glow)

    // Strictly vertical cylindrical-Y billboard for flames so orbiting/pitching never tilts or pops quads.
    const flame = new T.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, side: T.DoubleSide })
    flame.fog = false
    const toCamXZ = vec2(camXZ.x.sub(position.x), camXZ.y.sub(position.z))
    const dirXZ = toCamXZ.div(toCamXZ.length().max(0.05))
    const rightXZ = vec2(dirXZ.y, dirXZ.x.negate())
    const quadW = size.mul(isFlame.select(1, 0))
    const quadH = size.mul(float(1.75).add(shore.mul(0.35)).add(select(isContactFlame, float(0.4), float(0)))).mul(isFlame.select(1, 0))
    const tipBend = positionGeometry.y.mul(positionGeometry.y)
    const worldXZ = position.xz.add(rightXZ.mul(positionGeometry.x.mul(quadW))).add(windLean.mul(tipBend))
    flame.positionNode = vec3(worldXZ.x, position.y.add(positionGeometry.y.mul(quadH)), worldXZ.y)
    flame.colorNode = flameColour.mul(this.dim)
    flame.opacityNode = lick.mul(fade).mul(where).mul(float(0.88).sub(fy.mul(0.38)))
    this.flames = new T.Mesh(flameGeometry, flame)

    const smoke = new T.SpriteNodeMaterial({ transparent: true, depthWrite: false })
    smoke.positionNode = position
    const wisp = float(0.8).add(seed.y).mul(age.add(0.4)).mul(kind.greaterThanEqual(0.92).select(1, 0)).mul(shore.greaterThan(0.02).select(1, 0)).mul(this.seaActive)
    smoke.scaleNode = vec2(wisp, wisp)
    smoke.colorNode = mix(vec3(0.9, 0.33, 0.08).mul(this.dim), vec3(0.27, 0.25, 0.28), smoothstep(0, 0.5, age))
    smoke.opacityNode = disc.mul(fade).mul(shore).mul(inBox).mul(this.embers.min(1)).mul(this.seaActive).mul(0.22).mul(kind.greaterThanEqual(0.92).select(1, 0))
    this.smoke = new T.Mesh(smokeGeometry, smoke)

    for (const [mesh, name, order] of [[this.flames, 'lava-flames', 1], [this.glow, 'lava-ambient', 2], [this.smoke, 'lava-ambient-smoke', 3]] as const) {
      mesh.name = name
      mesh.frustumCulled = false
      mesh.renderOrder = order
      mesh.visible = false
      applyCurve(mesh.material)
      scene.add(mesh)
    }
  }

  setBed(bed: WaterBed | null): void {
    this.bedMap.value = bed?.texture ?? NO_BED
    this.bedFrame.value.set(1 / (bed?.size ?? 2048), bed ? 0.5 / bed.texture.image.width : 0, bed?.reference ?? 0)
  }

  /** Per frame. `on` when open-sea or vehicle-contact lava fx are needed. */
  update(_dt: number, level = 0, dim = 1, wind?: { x: number; z: number }, swell?: WaveField | null, seaActive = true): void {
    for (let i = 0; i < this.swell.length; i++) {
      const c = swell?.components[i]
      this.swell[i].value.set(c?.kx ?? 0, c?.kz ?? 0, c?.phase ?? 0, c && c.active !== false ? c.amplitude : 0)
    }
    const active = getLavaContacts()
    this.activeContacts.value = active.length
    for (let i = 0; i < LAVA_CONTACTS; i++) {
      const c = active[i]
      if (c) this.contacts[i].value.set(c.x, c.y, c.z, c.radius)
      else this.contacts[i].value.w = 0
    }
    const budget = Math.min(particleBudget.value, qualityBudget().particles)
    const count = this.on ? ambientCount(budget, lavaFire.value, lavaEmbers.value) : 0
    for (const mesh of [this.flames, this.glow, this.smoke]) { mesh.geometry.instanceCount = count; mesh.visible = count > 0 }
    this.level.value = level
    this.fire.value = lavaFire.value
    this.embers.value = lavaEmbers.value
    this.contactFire.value = contactGlow.value
    this.seaActive.value = seaActive ? 1 : 0
    this.dim.value = dim
    this.wind.value.set((wind?.x ?? 0) + windX.value, (wind?.z ?? 0) + windZ.value)
  }

  get count(): number { return this.glow.geometry.instanceCount }

  dispose(): void {
    for (const mesh of [this.flames, this.glow, this.smoke]) { this.scene.remove(mesh); mesh.geometry.dispose(); mesh.material.dispose() }
  }
}
