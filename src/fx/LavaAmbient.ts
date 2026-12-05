/**
 * Life over open lava (issue 160: the owner called the earlier flames, small plain cones in one
 * orange, unacceptably poor). Four layers, all from one set of seeds:
 *
 *  - Fires: upright quads that turn to the camera about the vertical, each one thin layer of
 *    glowing gas (material.ts flameWisp; issue 210 replaced the teardrop tongues, which read as
 *    stickers). They stand close together, so a fire is many soft layers adding up. A few are
 *    great fires, twice the size.
 *  - Fire lines: wide, low curtains of uneven height, the fire that runs along a crack.
 *  - Embers and sparks: pinpoints that cool from yellow white to dull red as they rise and curl
 *    in the heat, and sparks that hop where the lava laps the shore and pop over open lava.
 *  - Veils of smoke along the edge, lit orange from below.
 *
 * The fire look (params.ts FIRE_LOOKS, lava.fireLook) sets the proportions and light of them all.
 *
 * Generated entirely on the GPU, with no per-frame uploads. Every particle has a home in a
 * square of world space that tiles round the camera (wrapped into the square centred on the
 * lens), so the field never runs out and stays put as you drive. Each time a particle's life
 * ends it moves to a new home, so the lake does not show the same flames in the same places.
 * Each frame the vertex shader reads the bed height texture under a particle's home: over open
 * lava it may be a flame or an ember, within a metre of the shore a spark or a wisp, and
 * anywhere else nothing (scaled to zero). Flames only burn where a slow noise field is high, so
 * they gather in patches that wander across the lake.
 *
 * Drawn only on worlds with a lava sea; inland lava has its vents (Emitters). The fire a vehicle
 * raises where it touches lava is the vehicle's own (vehicles/effects/index.ts lavaFire). The
 * count is the ambient share of the lava particle budget (params.ts PARTICLE_SHARES), scaled by
 * lava.fire and lava.embers.
 */
import * as T from 'three/webgpu'
import {
  Fn, If, attribute, cameraPosition, float, floor, fract, mix, renderGroup, select, sin, smoothstep, texture, time, uniform, uv, varying, vec2, vec3, vec4,
} from 'three/tsl'
import type { System } from '../core/Game'
import { qualityBudget } from '../core/quality'
import { NO_BED, type WaterBed } from '../world/water/bed'
import { applyCurve } from '../world/curve'
import type { WaveField } from '../world/water/surface'
import { applyFireBlend, fireNoise, fireRamp, uprightQuad } from '../vehicles/effects/sprites'
import { fireLookNodes, flameWisp, wispOutput } from './material'
import { PARTICLE_SHARES, flameBody, flameHeight, flameTurbulence, lavaEmbers, lavaFire, particleBudget, windX, windZ } from './params'

/** Edge of the square of particles round the camera, metres. */
const BOX = 110
/** Largest batch: the ambient share of the largest budget. */
export const AMBIENT_CAPACITY = Math.floor(4800 * PARTICLE_SHARES.ambient)
/** Fires per side of the square (one to a cell), and how far a flame stands from its fire, metres. */
const FIRES = 10, FIRE_SPREAD = 5
/**
 * Shares of the seeds, as upper bounds on a seed's fourth value: great flames, tongues, fire
 * lines, embers, sparks, and the rest smoke wisps.
 */
const KIND = { great: 0.05, tongue: 0.38, line: 0.5, ember: 0.84, spark: 0.93 } as const

/** Particles to draw for a total lava budget and the two amount sliders, never above the ambient share. */
export function ambientCount(budget: number, fire = 1, embers = 1): number {
  const share = Math.floor(Math.max(0, budget) * PARTICLE_SHARES.ambient)
  const amount = Math.max(0, Math.min(1, (Math.max(0, fire) + Math.max(0, embers)) / 2))
  return Math.min(AMBIENT_CAPACITY, share, Math.floor(share * amount))
}

export class LavaAmbient implements System {
  readonly glow: T.Mesh<T.InstancedBufferGeometry, T.SpriteNodeMaterial>
  readonly smoke: T.Mesh<T.InstancedBufferGeometry, T.SpriteNodeMaterial>
  private readonly level = uniform(0)
  private readonly fire = uniform(1)
  private readonly embers = uniform(1)
  private readonly tall = uniform(1)
  private readonly turbulence = uniform(1)
  private readonly body = uniform(0.85)
  private readonly wind = uniform(new T.Vector2())
  private readonly dim = uniform(1)
  /** Lava swell components (kx, kz, phase, amplitude), so flames ride the surface. */
  private readonly swell = Array.from({ length: 4 }, () => uniform(new T.Vector4()))
  /** Upright flames that turn to the camera about the vertical only. */
  readonly flames: T.Mesh<T.InstancedBufferGeometry, T.MeshBasicNodeMaterial>
  private readonly bedMap = texture(NO_BED)
  private readonly bedFrame = uniform(new T.Vector3(1 / 2048, 0, 0))
  private readonly flamePrefix = new Uint16Array(AMBIENT_CAPACITY + 1)
  private readonly glowPrefix = new Uint16Array(AMBIENT_CAPACITY + 1)
  private readonly smokePrefix = new Uint16Array(AMBIENT_CAPACITY + 1)
  private totalCount = 0
  on = false

  constructor(private readonly scene: T.Scene) {
    const plane = new T.PlaneGeometry(1, 1)
    const g = new T.InstancedBufferGeometry().copy(plane as unknown as T.InstancedBufferGeometry)
    const flamePlane = new T.PlaneGeometry(1, 1)
    flamePlane.translate(0, 0.5, 0)
    const flameGeometry = new T.InstancedBufferGeometry().copy(flamePlane as unknown as T.InstancedBufferGeometry)
    plane.dispose()
    flamePlane.dispose()
    // Partition seeds by particle kind so each of the 3 meshes draws only its own live
    // instances instead of scaling 50-93% of instances to zero in the vertex shader.
    const flameList: number[] = []
    const glowList: number[] = []
    const smokeList: number[] = []
    let s = 4093
    const next = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296)
    for (let i = 0; i < AMBIENT_CAPACITY; i++) {
      const a = next(), b = next(), c = next(), d = next()
      if (d < KIND.line) flameList.push(a, b, c, d)
      else if (d < KIND.spark) glowList.push(a, b, c, d)
      else smokeList.push(a, b, c, d)
      this.flamePrefix[i + 1] = flameList.length >> 2
      this.glowPrefix[i + 1] = glowList.length >> 2
      this.smokePrefix[i + 1] = smokeList.length >> 2
    }
    const smokeGeometry = g.clone()
    flameGeometry.setAttribute('lavaSeed', new T.InstancedBufferAttribute(new Float32Array(flameList), 4))
    flameGeometry.instanceCount = 0
    g.setAttribute('lavaSeed', new T.InstancedBufferAttribute(new Float32Array(glowList), 4))
    g.instanceCount = 0
    smokeGeometry.setAttribute('lavaSeed', new T.InstancedBufferAttribute(new Float32Array(smokeList), 4))
    smokeGeometry.instanceCount = 0
    for (const u of [this.level, this.fire, this.embers, this.tall, this.turbulence, this.body, this.wind, this.dim, ...this.swell]) {
      (u as unknown as { setGroup(g: unknown): { onRenderUpdate(f: () => unknown): void } }).setGroup(renderGroup).onRenderUpdate(() => u.value)
    }

    const seed = attribute('lavaSeed', 'vec4'), L = fireLookNodes()
    const kind = seed.w
    const isGreat = kind.lessThan(KIND.great)
    const isLine = kind.greaterThanEqual(KIND.tongue).and(kind.lessThan(KIND.line))
    const isFlame = kind.lessThan(KIND.line)
    const isEmber = kind.greaterThanEqual(KIND.line).and(kind.lessThan(KIND.ember))
    const isSpark = kind.greaterThanEqual(KIND.ember).and(kind.lessThan(KIND.spark))
    const isWisp = kind.greaterThanEqual(KIND.spark)

    // A life, and which life this is: a flame burns for a few seconds, then lights somewhere else.
    const life = select(isFlame, float(2.4).add(seed.z.mul(2.2)), select(isEmber, float(3).add(seed.z.mul(2.5)), select(isSpark, float(0.9).add(seed.z.mul(0.7)), float(5).add(seed.z.mul(3)))))
    const phase = time.div(life).add(seed.z.mul(7.3))
    const age = fract(phase), cycle = floor(phase)
    const hop = fract(sin(vec2(cycle.mul(12.9898).add(seed.x.mul(78.233)), cycle.mul(39.346).add(seed.y.mul(11.135)))).mul(43758.5453))
    // This life's own random pair, for everything that should differ from the last flame here.
    const own = fract(hop.add(seed.xy))

    // Home in a world anchored square that wraps round the camera. Flames gather into fires: the
    // square is cut into cells, each with one fire somewhere in it, and a flame stands within a
    // few metres of its cell's fire, so tongues overlap into a blaze instead of dotting the lake.
    const box = select(isFlame, float(BOX * 0.9), float(BOX))
    const camXZ = cameraPosition.xz
    const cellOf = floor(own.mul(FIRES)), within = fract(own.mul(FIRES))
    const fireAt = fract(sin(vec2(cellOf.dot(vec2(127.1, 311.7)), cellOf.dot(vec2(269.5, 183.3)))).mul(43758.5453)).mul(0.7).add(0.15)
    const gathered = cellOf.add(fireAt).div(FIRES).add(within.sub(0.5).mul(select(isLine, float(FIRE_SPREAD * 1.6), float(FIRE_SPREAD)).div(box)))
    const home = fract(select(isFlame, gathered, own).sub(camXZ.div(box))).sub(0.5).mul(box).add(camXZ)

    const bed = this.bedMap.sample(home.mul(this.bedFrame.x).add(this.bedFrame.y.add(0.5))).level(float(0)).r.add(this.bedFrame.z)
    const depth = this.level.sub(bed)
    const open = smoothstep(0.35, 0.8, depth)
    const shore = smoothstep(-0.12, 0.12, depth).mul(float(1).sub(smoothstep(0.45, 0.95, depth)))

    // Drifting patches of fire across open lava, and a steadier burn along the shore.
    const patch = smoothstep(0.38, 0.56, fireNoise(home.mul(0.022).sub(this.wind.mul(time.mul(0.02)))).mul(0.7).add(fireNoise(home.mul(0.09).add(time.mul(0.05))).mul(0.3)))

    const drift = this.wind.mul(age).mul(life).mul(0.6)
    const curl = vec2(sin(time.mul(1.7).add(seed.x.mul(40))), sin(time.mul(1.3).add(seed.y.mul(40)))).mul(age.mul(1.1))
      .add(vec2(fireNoise(vec2(seed.x.mul(31), time.mul(0.6))), fireNoise(vec2(seed.y.mul(31), time.mul(0.6).add(9)))).sub(0.5).mul(age.mul(2.4)))
    // Embers leave fast and slow as they cool; sparks are thrown and fall back.
    const emberRise = float(1).sub(float(1).sub(age).pow(1.6)).mul(float(3.5).add(seed.z.mul(8))).mul(this.tall)
    const throwUp = seed.z.mul(2.6).add(1.6)
    const sparkT = age.mul(life)
    const sparkY = sparkT.mul(throwUp).sub(sparkT.mul(sparkT).mul(4.9)).max(0)
    const rise = select(isFlame, float(0), select(isEmber, emberRise, select(isSpark, sparkY, age.mul(3.5))))
    const sideways = select(isFlame, vec2(0, 0), select(isEmber, curl.add(drift), select(isSpark, own.sub(0.5).mul(age.mul(2.6)), drift)))

    let lift: T.Node<'float'> = float(0)
    for (const u of this.swell) lift = lift.add(u.w.mul(sin(u.x.mul(home.x).add(u.y.mul(home.y)).add(u.z))))
    // A tongue's foot sits a little under the surface, so the swell never shows a gap beneath it.
    // A fire line is low, and sunk that far the surface would cut it off square: it barely dips.
    const position = vec3(home.x.add(sideways.x), this.level.add(select(isFlame, select(isLine, float(-0.04), float(-0.2)), float(0.04))).add(lift).add(rise), home.y.add(sideways.y))

    // Ascending smoothstep edges keep GPU culling & wrapping strictly well-defined on WGSL and GLSL ES 3.00.
    const offCentre = home.sub(camXZ).abs()
    const inBox = float(1).sub(smoothstep(box.mul(0.38), box.mul(0.5), offCentre.x.max(offCentre.y)))
    const flameWhere = inBox.mul(open.mul(patch).max(shore.mul(0.85))).mul(this.fire.min(1))
    const emberWhere = open.mul(patch.mul(0.7).add(0.3))
    const sparkWhere = shore.max(open.mul(patch).mul(0.45))
    const moteWhere = inBox.mul(this.embers.min(1)).mul(select(isEmber, emberWhere, sparkWhere))
    const where = select(isFlame, flameWhere, moteWhere)
    const shown = where.greaterThan(0.02).select(1, 0)

    // Flames. A tongue is one teardrop; a great flame the same, larger; a fire line a ragged wall
    // of many small ones across a wide, low quad (sprites.ts flameTongue, `spread`).
    const scale = this.fire.max(0.5).min(1.5)
    const tongueWidth = float(1).add(own.y.mul(own.y).mul(1.7)).mul(select(isGreat, float(1.8), float(1)))
    const width = select(isLine, float(2.2).add(own.y.mul(2.2)), tongueWidth.mul(L.width)).mul(scale)
    const tongueHeight = tongueWidth.mul(float(1.2).add(seed.z.mul(1))).add(shore.mul(0.4))
    // A flame grows from nothing, stands, and sinks back; it also breathes a little while it stands.
    const grow = smoothstep(0, 0.2, age), die = float(1).sub(smoothstep(0.68, 1, age))
    const breathe = sin(time.mul(float(2.1).add(seed.x.mul(1.7))).add(seed.y.mul(40))).mul(0.09).add(0.95)
    const height = select(isLine, float(1.1).add(seed.z.mul(0.9)), tongueHeight).mul(scale).mul(this.tall).mul(L.height).mul(grow.mul(0.75).add(0.25)).mul(die.mul(0.5).add(0.5)).mul(breathe)
    const lean = this.wind.mul(height).mul(0.04).add(vec2(sin(time.mul(1.1).add(seed.x.mul(50))), sin(time.mul(0.9).add(seed.y.mul(50)))).mul(height.mul(0.05)))
    const visible = shown.mul(isFlame.select(1, 0))

    const flame = new T.MeshBasicNodeMaterial({ side: T.DoubleSide })
    applyFireBlend(flame)
    flame.fog = false
    flame.positionNode = uprightQuad(position, width.mul(visible), height.mul(visible), lean)
    // Worked out per vertex and handed down: the bed lookup, flow, and patch noise are not paid per pixel.
    const flow = time.mul(float(1.5).add(seed.x.mul(0.9))).add(own.y.mul(17))
    const flameData = varying(vec4(own.x, own.y, flow, isLine.select(1, 0)))
    const strength = varying(grow.mul(die).mul(where).mul(select(isGreat, float(1.12), float(1))).mul(smoothstep(2.5, 9, position.sub(cameraPosition).length())))
    const shape = flameWisp(vec2(uv().x.mul(2).sub(1), uv().y), flameData.xy, flameData.z, this.turbulence, flameData.w)
    const lit = wispOutput(shape, strength, this.body)
    flame.colorNode = lit.rgb.mul(this.dim)
    flame.opacityNode = lit.alpha
    this.flames = new T.Mesh(flameGeometry, flame)

    // Embers and sparks: the shared spark look, cooling over the particle's life.
    const glow = new T.SpriteNodeMaterial({ transparent: true, depthWrite: false, blending: T.AdditiveBlending })
    glow.fog = false
    glow.positionNode = position
    const moteSize = select(isEmber, float(0.1).add(seed.y.mul(0.14)), float(0.08).add(seed.y.mul(0.08))).mul(L.emberSize)
    glow.scaleNode = vec2(moteSize, moteSize).mul(shown).mul(isEmber.or(isSpark).select(1, 0))
    const fade = smoothstep(0, 0.1, age).mul(float(1).sub(smoothstep(0.6, 1, age)))
    // Hoist per-ember temperature ramp, flicker sin(), exposure dim, and emberLight to the vertex stage.
    const glowFlicker = sin(age.mul(life).mul(27).add(seed.x.mul(60))).mul(0.22).add(0.78)
    const vGlowCol = fireRamp(mix(float(1), float(0.2), age)).mul(glowFlicker).mul(this.dim).mul(L.emberLight).mul(1.5).toVarying('vLavaGlowCol')
    const vGlowFade = varying(fade.mul(where))
    const gp = uv().mul(2).sub(1)
    const glowShape = Fn(() => {
      const out = float(0).toVar()
      const r2 = gp.dot(gp).toVar()
      If(r2.lessThan(1.0), () => {
        const core = float(1).sub(smoothstep(0.08, 0.5, gp.x.abs())).mul(float(1).sub(smoothstep(0.25, 1, gp.y.abs())))
        const haloBase = float(1).sub(smoothstep(0, 1, r2.sqrt()))
        out.assign(core.add(haloBase.mul(haloBase).mul(0.22)))
      })
      return out
    })()
    glow.colorNode = vGlowCol.mul(glowShape)
    glow.opacityNode = vGlowFade
    this.glow = new T.Mesh(g, glow)

    // Smoke: a thin veil, orange underneath where the lava lights it, grey above.
    const smoke = new T.SpriteNodeMaterial({ transparent: true, depthWrite: false })
    smoke.positionNode = position
    const wisp = float(0.9).add(seed.y).mul(age.add(0.4)).mul(isWisp.select(1, 0)).mul(shore.greaterThan(0.02).select(1, 0))
    smoke.scaleNode = vec2(wisp, wisp)
    const q = uv().mul(2).sub(1)
    const vSmoke = varying(vec2(smoothstep(0, 0.5, age), fade.mul(shore).mul(inBox).mul(this.embers.min(1)).mul(0.26).mul(isWisp.select(1, 0))))
    // Since fireNoise >= 0, q.length() >= 0.92 (dot(q,q) >= 0.8464) guarantees puff == 0;
    // skip both noise octaves and pow(1.5) on the 33.5% empty corners of every smoke quad.
    const smokeShade = Fn(() => {
      const out = vec4(0, 0, 0, 0).toVar()
      const r2 = float(q.dot(q)).toVar()
      If(r2.lessThan(0.8464), () => {
        const ragged = float(fireNoise(q.mul(1.9).add(seed.xy.mul(41)).add(vec2(0, time.mul(-0.25)))))
        const veil = float(fireNoise(q.mul(3.7).add(seed.xy.mul(17)).add(vec2(time.mul(0.05), time.mul(-0.2)))))
        const puffBase = float(1).sub(smoothstep(0, 0.92, r2.sqrt().add(ragged.mul(0.35))))
        const puff = puffBase.mul(puffBase.sqrt()).mul(veil.mul(0.75).add(0.3)).mul(L.smoke)
        const col = mix(vec3(0.9, 0.33, 0.08).mul(this.dim), vec3(0.27, 0.25, 0.28), vSmoke.x.max(smoothstep(-0.6, 0.5, q.y).mul(0.6))).mul(ragged.mul(0.4).add(0.8))
        out.assign(vec4(col, puff.mul(vSmoke.y)))
      })
      return out
    })()
    smoke.colorNode = smokeShade.rgb
    smoke.opacityNode = smokeShade.a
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

  /** Per frame. Drawn while `on` and the sea is lava (`seaActive`): every layer lives on the sea. */
  update(_dt: number, level = 0, dim = 1, wind?: { x: number; z: number }, swell?: WaveField | null, seaActive = true): void {
    const active = this.on && seaActive
    if (!active && this.totalCount === 0) return
    const budget = active ? Math.min(particleBudget.value, qualityBudget().particles) : 0
    const count = active ? ambientCount(budget, lavaFire.value, lavaEmbers.value) : 0
    if (count === 0 && this.totalCount === 0) return
    this.totalCount = count
    const flameCount = count > 0 && lavaFire.value > 0 ? this.flamePrefix[count] : 0
    const glowCount = count > 0 && lavaEmbers.value > 0 ? this.glowPrefix[count] : 0
    const smokeCount = count > 0 && lavaEmbers.value > 0 ? this.smokePrefix[count] : 0
    this.flames.geometry.instanceCount = flameCount
    this.flames.visible = flameCount > 0
    this.glow.geometry.instanceCount = glowCount
    this.glow.visible = glowCount > 0
    this.smoke.geometry.instanceCount = smokeCount
    this.smoke.visible = smokeCount > 0
    if (count === 0) return
    for (let i = 0; i < this.swell.length; i++) {
      const c = swell?.components[i]
      this.swell[i].value.set(c?.kx ?? 0, c?.kz ?? 0, c?.phase ?? 0, c && c.active !== false ? c.amplitude : 0)
    }
    this.level.value = level
    this.fire.value = lavaFire.value
    this.embers.value = lavaEmbers.value
    this.tall.value = flameHeight.value
    this.turbulence.value = flameTurbulence.value
    this.body.value = flameBody.value
    this.dim.value = dim
    this.wind.value.set((wind?.x ?? 0) + windX.value, (wind?.z ?? 0) + windZ.value)
  }

  get count(): number { return this.totalCount }

  dispose(): void {
    for (const mesh of [this.flames, this.glow, this.smoke]) { this.scene.remove(mesh); mesh.geometry.dispose(); mesh.material.dispose() }
  }
}
