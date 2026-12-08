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
  Fn, If, attribute, cameraPosition, float, floor, fract, mix, renderGroup, select, sin, texture, time, uniform, uv, varying, vec2, vec3, vec4,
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

const hermite = (x: T.Node<'float'>, lo: number, invSpan: number): T.Node<'float'> => {
  const shifted = lo === 0 ? x : x.sub(lo)
  const u = (invSpan === 1 ? shifted : shifted.mul(invSpan)).clamp(0, 1).toVar()
  return u.mul(u).mul(float(3).sub(u.mul(2)))
}
const invHermite = (x: T.Node<'float'>, lo: number, invSpan: number): T.Node<'float'> =>
  float(1).sub(hermite(x, lo, invSpan))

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
  private lastFlameCount = 0
  private lastGlowCount = 0
  private lastSmokeCount = 0
  private wasEmptySwell = true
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
    const isEmber = kind.greaterThanEqual(KIND.line).and(kind.lessThan(KIND.ember))
    const camXZ = cameraPosition.xz
    const swellLift = (home: T.Node<'vec2'>) => Fn(() => {
      const lift = float(0).toVar()
      for (const u of this.swell) {
        If(u.w.notEqual(0), () => {
          lift.addAssign(u.w.mul(sin(u.x.mul(home.x).add(u.y.mul(home.y)).add(u.z))))
        })
      }
      return lift
    })()
    const bedDepth = (home: T.Node<'vec2'>) => this.level.sub(this.bedMap.sample(home.mul(this.bedFrame.x).add(this.bedFrame.y.add(0.5))).level(float(0)).r.add(this.bedFrame.z))
    const lifeCycle = (life: T.Node<'float'>) => {
      const phase = time.div(life).add(seed.z.mul(7.3)).toVar()
      const age = fract(phase).toVar(), cycle = floor(phase).toVar()
      const hop = fract(sin(vec2(cycle.mul(12.9898).add(seed.x.mul(78.233)), cycle.mul(39.346).add(seed.y.mul(11.135)))).mul(43758.5453))
      return { age, own: fract(hop.add(seed.xy)).toVar() }
    }
    const patchAt = (home: T.Node<'vec2'>) => Fn(() => {
      const pIn = fireNoise(home.mul(0.022).sub(this.wind.mul(time.mul(0.02)))).mul(0.7).add(fireNoise(home.mul(0.09).add(time.mul(0.05))).mul(0.3)).toVar()
      const p = float(0).toVar()
      If(pIn.greaterThan(0.38), () => {
        If(pIn.lessThan(0.56), () => { p.assign(hermite(pIn, 0.38, 1 / 0.18)) }).Else(() => { p.assign(1) })
      })
      return p
    })()

    // Partitioned vertex paths: each of the 3 meshes holds only its own kind, so flames skip
    // ember curl/pow, embers skip fire-cell gathering, and smoke skips patch noise + curl + pow.
    // 1. Flames (great flames, tongues, and fire lines).
    {
      const flameBox = BOX * 0.9, invFlameBox = 1 / flameBox
      const { age, own } = lifeCycle(float(2.4).add(seed.z.mul(2.2)))
      const ownF = own.mul(FIRES).toVar()
      const cellOf = floor(ownF).toVar(), within = fract(ownF)
      const fireAt = fract(sin(vec2(cellOf.dot(vec2(127.1, 311.7)), cellOf.dot(vec2(269.5, 183.3)))).mul(43758.5453)).mul(0.7).add(0.15)
      const gathered = cellOf.add(fireAt).mul(1 / FIRES).add(within.sub(0.5).mul(select(isLine, float((FIRE_SPREAD * 1.6) * invFlameBox), float(FIRE_SPREAD * invFlameBox))))
      const home = fract(gathered.sub(camXZ.mul(invFlameBox))).sub(0.5).mul(flameBox).add(camXZ).toVar()
      const offCentre = home.sub(camXZ).abs().toVar()
      const inBox = Fn(() => {
        const m = offCentre.x.max(offCentre.y).toVar()
        const b = float(1).toVar()
        If(m.greaterThan(flameBox * 0.38), () => {
          If(m.lessThan(flameBox * 0.5), () => { b.assign(invHermite(m, flameBox * 0.38, 1 / (flameBox * 0.12))) })
            .Else(() => { b.assign(0) })
        })
        return b
      })().toVar()
      // Guard bed texture fetch, patch noise, swell sines, age Hermite curves, breathe, and lean so dry-land and
      // box-culled flame instances skip up to 17 ops and collapse to zero cleanly.
      const flameGeom = Fn(() => {
        const outQuad = vec3(home.x, this.level, home.y).toVar()
        const outStr = float(0).toVar()
        const fireCap = this.fire.min(1).toVar()
        If(fireCap.greaterThan(0.02).and(inBox.greaterThan(0.02)), () => {
          const depth = bedDepth(home).toVar()
          If(depth.greaterThan(-0.12), () => {
            const open = float(0).toVar()
            If(depth.greaterThan(0.35), () => {
              If(depth.lessThan(0.8), () => { open.assign(hermite(depth, 0.35, 1 / 0.45)) }).Else(() => { open.assign(1) })
            })
            // Shore band [-0.12, 0.12] and [0.45, 0.95] never overlap; skip on deep lava (depth >= 0.95).
            const shore = float(0).toVar()
            If(depth.lessThan(0.95), () => {
              shore.assign(1)
              If(depth.lessThan(0.12), () => { shore.assign(hermite(depth, -0.12, 1 / 0.24)) })
                .ElseIf(depth.greaterThan(0.45), () => { shore.assign(invHermite(depth, 0.45, 2)) })
            })
            const openWeight = float(0).toVar()
            If(open.greaterThan(0.001), () => {
              openWeight.assign(open.mul(patchAt(home)))
            })
            const where = inBox.mul(openWeight.max(shore.mul(0.85))).mul(fireCap).toVar()
            If(where.greaterThan(0.02), () => {
              const basePos = vec3(home.x, this.level.add(select(isLine, float(-0.04), float(-0.2))).add(swellLift(home)), home.y).toVar()
              const camDelta = basePos.sub(cameraPosition).toVar()
              const camD2 = camDelta.dot(camDelta).toVar()
              // Collapse camera-clipped (<= 2.5 m) and faded-out quads to a zero-area point before breathe/lean/uprightQuad.
              If(camD2.greaterThan(6.25), () => {
                const camClear = float(1).toVar()
                If(camD2.lessThan(81.0), () => { camClear.assign(hermite(camD2.sqrt(), 2.5, 1 / 6.5)) })
                // grow [0, 0.2] and die [0.68, 1.0] are disjoint: middle 48% skips both Hermites.
                const grow = float(1).toVar(), die = float(1).toVar()
                If(age.lessThan(0.2), () => { grow.assign(hermite(age, 0, 5)) })
                  .ElseIf(age.greaterThan(0.68), () => { die.assign(invHermite(age, 0.68, 1 / 0.32)) })
                const str = grow.mul(die).mul(where).mul(select(isGreat, float(1.12), float(1))).mul(camClear).toVar()
                If(str.greaterThan(0.001), () => {
                  const scale = this.fire.max(0.5).min(1.5).toVar()
                  const tongueWidth = float(1).add(own.y.mul(own.y).mul(1.7)).mul(select(isGreat, float(1.8), float(1))).toVar()
                  const w = select(isLine, float(2.2).add(own.y.mul(2.2)), tongueWidth.mul(L.width)).mul(scale)
                  const tongueHeight = tongueWidth.mul(float(1.2).add(seed.z.mul(1))).add(shore.mul(0.4))
                  const breathe = sin(time.mul(float(2.1).add(seed.x.mul(1.7))).add(seed.y.mul(40))).mul(0.09).add(0.95)
                  const h = select(isLine, float(1.1).add(seed.z.mul(0.9)), tongueHeight).mul(scale).mul(this.tall).mul(L.height).mul(grow.mul(0.75).add(0.25)).mul(die.mul(0.5).add(0.5)).mul(breathe).toVar()
                  const lean = this.wind.mul(h).mul(0.04).add(vec2(sin(time.mul(1.1).add(seed.x.mul(50))), sin(time.mul(0.9).add(seed.y.mul(50)))).mul(h.mul(0.05)))
                  outQuad.assign(uprightQuad(basePos, w, h, lean))
                  outStr.assign(str)
                })
              })
            })
          })
        })
        return vec4(outQuad, outStr)
      })().toVar()

      const flame = new T.MeshBasicNodeMaterial({ side: T.DoubleSide, forceSinglePass: true })
      applyFireBlend(flame)
      flame.fog = false
      flame.positionNode = flameGeom.xyz
      const flow = time.mul(float(1.5).add(seed.x.mul(0.9))).add(own.y.mul(17))
      const flameData = varying(vec4(own.x, own.y, flow, isLine.select(1, 0)))
      const strength = varying(flameGeom.w)
      // Skip all 5 flameWisp fireNoise() calls and pow()/exp() when the flame quad has faded to 0 strength.
      const lit = Fn(() => {
        const res = vec4(0, 0, 0, 0).toVar()
        const str = strength.toVar()
        If(str.greaterThan(0.001), () => {
          const shape = flameWisp(vec2(uv().x.mul(2).sub(1), uv().y), flameData.xy, flameData.z, this.turbulence, flameData.w)
          const out = wispOutput(shape, str, this.body)
          res.assign(vec4(out.rgb, out.alpha))
        })
        return res
      })().toVar()
      flame.colorNode = lit.xyz.mul(this.dim)
      flame.opacityNode = lit.w
      this.flames = new T.Mesh(flameGeometry, flame)
    }

    // 2. Embers and sparks: the shared spark look, cooling over the particle's life.
    {
      const invBox = 1 / BOX
      const life = select(isEmber, float(3).add(seed.z.mul(2.5)), float(0.9).add(seed.z.mul(0.7))).toVar()
      const { age, own } = lifeCycle(life)
      const home = fract(own.sub(camXZ.mul(invBox))).sub(0.5).mul(BOX).add(camXZ).toVar()
      const offCentre = home.sub(camXZ).abs().toVar()
      const inBox = Fn(() => {
        const m = offCentre.x.max(offCentre.y).toVar()
        const b = float(1).toVar()
        If(m.greaterThan(BOX * 0.38), () => {
          If(m.lessThan(BOX * 0.5), () => { b.assign(invHermite(m, BOX * 0.38, 1 / (BOX * 0.12))) })
            .Else(() => { b.assign(0) })
        })
        return b
      })().toVar()
      // Guard bed fetch, patch noise, ember curl/pow, and swell sines behind live-box & depth tests,
      // and branch ember vs spark trajectories so sparks skip curl noise + pow(1.6).
      // Returns vec4(worldPos, where) so size and glow skip dead instances with one shared Fn evaluation.
      const emberVert = Fn(() => {
        const outPos = vec3(home.x, this.level, home.y).toVar()
        const outWhere = float(0).toVar()
        const emberCap = this.embers.min(1).toVar()
        If(emberCap.greaterThan(0.02).and(inBox.greaterThan(0.02)), () => {
          const depth = bedDepth(home).toVar()
          If(depth.greaterThan(-0.12), () => {
            const open = float(0).toVar()
            If(depth.greaterThan(0.35), () => {
              If(depth.lessThan(0.8), () => { open.assign(hermite(depth, 0.35, 1 / 0.45)) }).Else(() => { open.assign(1) })
            })
            const whereRaw = float(0).toVar()
            If(isEmber, () => {
              const patch = float(0).toVar()
              If(open.greaterThan(0.001), () => { patch.assign(patchAt(home)) })
              whereRaw.assign(open.mul(patch.mul(0.7).add(0.3)))
            }).Else(() => {
              const shore = float(0).toVar()
              If(depth.lessThan(0.95), () => {
                shore.assign(1)
                If(depth.lessThan(0.12), () => { shore.assign(hermite(depth, -0.12, 1 / 0.24)) })
                  .ElseIf(depth.greaterThan(0.45), () => { shore.assign(invHermite(depth, 0.45, 2)) })
              })
              whereRaw.assign(shore)
              // open * patch * 0.45 <= 0.45, so shoreline sparks with shore >= 0.45 skip patchAt noise.
              If(open.greaterThan(0.001).and(shore.lessThan(0.45)), () => {
                whereRaw.assign(shore.max(open.mul(patchAt(home)).mul(0.45)))
              })
            })
            const where = inBox.mul(emberCap).mul(whereRaw).toVar()
            If(where.greaterThan(0.02), () => {
              const rise = float(0).toVar()
              const sideways = vec2(0, 0).toVar()
              If(isEmber, () => {
                const drift = this.wind.mul(age).mul(life).mul(0.6)
                const curl = vec2(sin(time.mul(1.7).add(seed.x.mul(40))), sin(time.mul(1.3).add(seed.y.mul(40)))).mul(age.mul(1.1))
                  .add(vec2(fireNoise(vec2(seed.x.mul(31), time.mul(0.6))), fireNoise(vec2(seed.y.mul(31), time.mul(0.6).add(9)))).sub(0.5).mul(age.mul(2.4)))
                rise.assign(float(1).sub(float(1).sub(age).pow(1.6)).mul(float(3.5).add(seed.z.mul(8))).mul(this.tall))
                sideways.assign(curl.add(drift))
              }).Else(() => {
                const throwUp = seed.z.mul(2.6).add(1.6)
                const sparkT = age.mul(life).toVar()
                rise.assign(sparkT.mul(throwUp).sub(sparkT.mul(sparkT).mul(4.9)).max(0))
                sideways.assign(own.sub(0.5).mul(age.mul(2.6)))
              })
              outPos.assign(vec3(home.x.add(sideways.x), this.level.add(0.04).add(swellLift(home)).add(rise), home.y.add(sideways.y)))
              outWhere.assign(where)
            })
          })
        })
        return vec4(outPos, outWhere)
      })().toVar()

      const glow = new T.SpriteNodeMaterial({ transparent: true, depthWrite: false, blending: T.AdditiveBlending })
      glow.fog = false
      glow.positionNode = emberVert.xyz
      const moteSize = select(isEmber, float(0.1).add(seed.y.mul(0.14)), float(0.08).add(seed.y.mul(0.08))).mul(L.emberSize)
      const shown = emberVert.w.greaterThan(0.02).select(1, 0)
      glow.scaleNode = vec2(moteSize, moteSize).mul(shown)
      const vGlow = Fn(() => {
        const out = vec4(0, 0, 0, 0).toVar()
        const w = emberVert.w.toVar()
        If(w.greaterThan(0.02), () => {
          const fade = float(1).toVar()
          If(age.lessThan(0.1), () => { fade.assign(hermite(age, 0, 10)) })
            .ElseIf(age.greaterThan(0.6), () => { fade.assign(invHermite(age, 0.6, 2.5)) })
          const glowFlicker = sin(age.mul(life).mul(27).add(seed.x.mul(60))).mul(0.22).add(0.78)
          const glowCol = fireRamp(mix(float(1), float(0.2), age)).mul(glowFlicker).mul(this.dim).mul(L.emberLight).mul(1.5)
          out.assign(vec4(glowCol, fade.mul(w)))
        })
        return out
      })().toVarying('vLavaGlow')
      const gp = uv().mul(2).sub(1).toVar()
      const glowShape = Fn(() => {
        const out = float(0).toVar()
        const r2 = gp.dot(gp).toVar()
        If(vGlow.w.greaterThan(0.001).and(r2.lessThan(1.0)), () => {
          const core = float(0).toVar()
          const ax = gp.x.abs().toVar()
          If(ax.lessThan(0.5), () => {
            const axW = float(1).toVar()
            If(ax.greaterThan(0.08), () => { axW.assign(invHermite(ax, 0.08, 1 / 0.42)) })
            const ay = gp.y.abs().toVar()
            const ayW = float(1).toVar()
            If(ay.greaterThan(0.25), () => { ayW.assign(invHermite(ay, 0.25, 1 / 0.75)) })
            core.assign(axW.mul(ayW))
          })
          const haloBase = invHermite(r2.sqrt(), 0, 1).toVar()
          out.assign(core.add(haloBase.mul(haloBase).mul(0.22)))
        })
        return out
      })()
      glow.colorNode = vGlow.xyz.mul(glowShape)
      glow.opacityNode = vGlow.w
      this.glow = new T.Mesh(g, glow)
    }

    // 3. Smoke: a thin veil, orange underneath where the lava lights it, grey above.
    {
      const invBox = 1 / BOX
      const life = float(5).add(seed.z.mul(3)).toVar()
      const { age, own } = lifeCycle(life)
      const home = fract(own.sub(camXZ.mul(invBox))).sub(0.5).mul(BOX).add(camXZ).toVar()
      const offCentre = home.sub(camXZ).abs().toVar()
      const inBox = Fn(() => {
        const m = offCentre.x.max(offCentre.y).toVar()
        const b = float(1).toVar()
        If(m.greaterThan(BOX * 0.38), () => {
          If(m.lessThan(BOX * 0.5), () => { b.assign(invHermite(m, BOX * 0.38, 1 / (BOX * 0.12))) })
            .Else(() => { b.assign(0) })
        })
        return b
      })().toVar()
      // Only shoreline instances (shore > 0.02, ~10% of the box) draw smoke; guard bed fetch, fade, and swell sines.
      const smokeVert = Fn(() => {
        const outPos = vec3(home.x, this.level, home.y).toVar()
        const outAlpha = float(0).toVar()
        const emberCap = this.embers.min(1).toVar()
        If(emberCap.greaterThan(0.02).and(inBox.greaterThan(0.02)), () => {
          const depth = bedDepth(home).toVar()
          If(depth.greaterThan(-0.12).and(depth.lessThan(0.95)), () => {
            const shore = float(1).toVar()
            If(depth.lessThan(0.12), () => { shore.assign(hermite(depth, -0.12, 1 / 0.24)) })
              .ElseIf(depth.greaterThan(0.45), () => { shore.assign(invHermite(depth, 0.45, 2)) })
            If(shore.greaterThan(0.02), () => {
              const fade = float(1).toVar()
              If(age.lessThan(0.1), () => { fade.assign(hermite(age, 0, 10)) })
                .ElseIf(age.greaterThan(0.6), () => { fade.assign(invHermite(age, 0.6, 2.5)) })
              const drift = this.wind.mul(age).mul(life).mul(0.6).toVar()
              outPos.assign(vec3(home.x.add(drift.x), this.level.add(0.04).add(swellLift(home)).add(age.mul(3.5)), home.y.add(drift.y)))
              outAlpha.assign(fade.mul(shore).mul(inBox).mul(emberCap).mul(0.26).mul(L.smoke))
            })
          })
        })
        return vec4(outPos, outAlpha)
      })().toVar()

      const smoke = new T.SpriteNodeMaterial({ transparent: true, depthWrite: false })
      smoke.positionNode = smokeVert.xyz
      const wisp = float(0.9).add(seed.y).mul(age.add(0.4)).mul(smokeVert.w.greaterThan(0).select(1, 0))
      smoke.scaleNode = vec2(wisp, wisp)
      const q = uv().mul(2).sub(1).toVar()
      const vSmoke = Fn(() => {
        const cool = float(1).toVar()
        const a = smokeVert.w.toVar()
        If(a.greaterThan(0.001).and(age.lessThan(0.5)), () => { cool.assign(hermite(age, 0, 2)) })
        return vec2(cool, a)
      })().toVarying('vLavaSmoke')
      const vSmokeOff = vec4(
        seed.xy.mul(41).add(vec2(0, time.mul(-0.25))),
        seed.xy.mul(17).add(vec2(time.mul(0.05), time.mul(-0.2))),
      ).toVarying('vLavaSmokeOff')
      // Warm tint is uniform per draw: evaluate directly instead of spending a vec3 varying slot.
      const warmCol = vec3(0.9, 0.33, 0.08).mul(this.dim)
      // Since fireNoise >= 0, q.length() >= 0.92 (dot(q,q) >= 0.8464) guarantees puff == 0;
      // skip both noise octaves and pow(1.5) on the 33.5% empty corners of every smoke quad.
      const smokeShade = Fn(() => {
        const out = vec4(0, 0, 0, 0).toVar()
        const r2 = float(q.dot(q)).toVar()
        If(vSmoke.y.greaterThan(0.001).and(r2.lessThan(0.8464)), () => {
          const ragged = float(fireNoise(q.mul(1.9).add(vSmokeOff.xy))).toVar()
          const pIn = r2.sqrt().add(ragged.mul(0.35)).toVar()
          If(pIn.lessThan(0.92), () => {
            const puffBase = invHermite(pIn, 0, 1 / 0.92).toVar()
            const veil = float(fireNoise(q.mul(3.7).add(vSmokeOff.zw)))
            const puff = puffBase.mul(puffBase.sqrt()).mul(veil.mul(0.75).add(0.3))
            const qyMix = float(0).toVar()
            If(q.y.greaterThan(-0.6), () => {
              If(q.y.lessThan(0.5), () => { qyMix.assign(hermite(q.y, -0.6, 1 / 1.1).mul(0.6)) }).Else(() => { qyMix.assign(0.6) })
            })
            const col = mix(warmCol, vec3(0.27, 0.25, 0.28), vSmoke.x.max(qyMix)).mul(ragged.mul(0.4).add(0.8))
            out.assign(vec4(col, puff.mul(vSmoke.y)))
          })
        })
        return out
      })().toVar()
      smoke.colorNode = smokeShade.rgb
      smoke.opacityNode = smokeShade.a
      this.smoke = new T.Mesh(smokeGeometry, smoke)
    }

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

  prepareBatches(active: boolean): void {
    if (!active && this.totalCount === 0) return
    const budget = active ? Math.min(particleBudget.value, qualityBudget().particles) : 0
    const count = active ? ambientCount(budget, lavaFire.value, lavaEmbers.value) : 0
    if (count === 0 && this.totalCount === 0) return
    this.totalCount = count
    const flameCount = count > 0 && lavaFire.value > 0 ? this.flamePrefix[count] : 0
    const glowCount = count > 0 && lavaEmbers.value > 0 ? this.glowPrefix[count] : 0
    const smokeCount = count > 0 && lavaEmbers.value > 0 ? this.smokePrefix[count] : 0
    if (flameCount !== this.lastFlameCount) {
      this.lastFlameCount = flameCount
      this.flames.geometry.instanceCount = flameCount
      this.flames.visible = flameCount > 0
    }
    if (glowCount !== this.lastGlowCount) {
      this.lastGlowCount = glowCount
      this.glow.geometry.instanceCount = glowCount
      this.glow.visible = glowCount > 0
    }
    if (smokeCount !== this.lastSmokeCount) {
      this.lastSmokeCount = smokeCount
      this.smoke.geometry.instanceCount = smokeCount
      this.smoke.visible = smokeCount > 0
    }
  }

  /** Per frame. Drawn while `on` and the sea is lava (`seaActive`): every layer lives on the sea. */
  update(_dt: number, level = 0, dim = 1, wind?: { x: number; z: number }, swell?: WaveField | null, seaActive = true): void {
    this.prepareBatches(this.on && seaActive)
    if (this.totalCount === 0) return
    if (swell) {
      this.wasEmptySwell = false
      const comps = swell.components
      for (let i = 0; i < this.swell.length; i++) {
        const c = comps[i]
        this.swell[i].value.set(c?.kx ?? 0, c?.kz ?? 0, c?.phase ?? 0, c && c.active !== false ? c.amplitude : 0)
      }
    } else if (!this.wasEmptySwell) {
      this.wasEmptySwell = true
      for (let i = 0; i < this.swell.length; i++) this.swell[i].value.set(0, 0, 0, 0)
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
