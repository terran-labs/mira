/** Plasma Thunder's preview charge. Round packets spiral into a growing plasma orb.
 * All chargers share one instanced field and its refracted water half. The driver
 * sees a translucent centre, while an observer sees a short tip along the aim.
 */
import { softenParticle } from '../fx/softDepth'
import * as T from 'three/webgpu'
import { Fn, If, attribute, cameraPosition, cameraViewMatrix, cameraWorldMatrix, cos, cross, dot, exp, float, floor, fract, inverseSqrt, max, mix, normalize, positionGeometry, positionWorld, sin, uniform, uniformArray, vec2, vec3, vec4 } from 'three/tsl'
import { defineParam } from '../../shared/params'
import type { Game } from '../core/Game'
import { hotExposureNode } from '../vehicles/skins/hotExposure'
import { vehicleNightAmount } from '../vehicles/skins/nightReadability'
import { attachWaterHalf, waterHalfWeight } from '../world/water/sideOfSurface'
import { gasLight } from './plasma/heat'
import { thunderChargeFocus, thunderChargeGlow, thunderChargeLength, thunderChargeRush } from './thunderParams'
import { sharedLook, warmGear } from './warm'

type N = any // TSL's arithmetic nodes are dynamically typed.

const hermite = (x: N, e0: number, invSpan: number): T.Node<'float'> => {
  const scaled = e0 === 0 ? x.mul(invSpan) : x.sub(e0).mul(invSpan)
  const t = scaled.clamp(0, 1).toVar()
  return t.mul(t).mul(float(3).sub(t.mul(2)))
}
const invHermite = (x: N, e1: number, invSpan: number): T.Node<'float'> => {
  const diff = float(e1).sub(x)
  const t = (invSpan === 1 ? diff : diff.mul(invSpan)).clamp(0, 1).toVar()
  return t.mul(t).mul(float(3).sub(t.mul(2)))
}

/** Vehicles that can charge in view at once; one more finds no slot and draws nothing. */
export const CHARGE_SLOTS = 12
const MOTES = 32
/** Each charger has a set of motes, a central orb and a short aim tip. */
export const PER_SLOT = MOTES + 2
const ORB = 1, TIP = 2
/** A mote's wake: the share of its path it reaches back over, and the longest it is drawn, in the mote's own radii. */
const WAKE = 0.05, WAKE_MOST = 1.4

/** The funnel starts this far ahead of the cockpit, m, and this wide. */
export const FUNNEL_NEAR = 0.8, FUNNEL_NEAR_RADIUS = 0.62
/** Distance from the aim where the motes converge, in metres, as seen by an observer. */
const FUNNEL_TIP_RADIUS = 0.05
/** The camera counts as the charging driver's own within the first of these distances of the cockpit, m, and not at all beyond the second. */
const EYE_NEAR = 0.6, EYE_FAR = 1.8

/**
 * How much of the funnel a graphics level draws, 0 to 1 (quality.ts sets it per level). Fewer motes orbit at
 * lower levels. The orb and its tip remain visible.
 */
export const thunderChargeDetail = defineParam({ id: 'thunder.chargeDetail', label: 'Charge funnel detail', group: 'Graphics', scope: 'client', default: 1, min: 0.2, max: 1, step: 0.05 })

/** The funnel's reach for a charge, m: it grows as the charge builds. */
export function funnelLength(charge: number, full = thunderChargeLength.value): number {
  const safeFull = Number.isFinite(full) ? Math.max(0, full) : thunderChargeLength.value
  const safeCharge = Number.isFinite(charge) ? Math.max(0, Math.min(1, charge)) : 0
  return safeFull * (0.72 + 0.28 * safeCharge)
}

/** The funnel's radius `u` of the way along (0 at the cockpit end, 1 at the tip), m, as the
 * shader draws it. `eye` is 1 for the charging driver's own camera and 0 for anyone else's.
 * For the driver the tip stays `focusDegrees` off the line of sight; for others it closes.
 */
export function funnelRadius(u: number, length: number, eye: number, focusDegrees = thunderChargeFocus.value): number {
  const safeU = Number.isFinite(u) ? Math.max(0, Math.min(1, u)) : 0
  const safeLen = Number.isFinite(length) ? Math.max(0, length) : 0
  const safeEye = Number.isFinite(eye) ? Math.max(0, Math.min(1, eye)) : 0
  const safeDeg = Number.isFinite(focusDegrees) ? Math.max(0, Math.min(85, focusDegrees)) : thunderChargeFocus.value
  const tip = FUNNEL_TIP_RADIUS + (safeLen * Math.tan(safeDeg * Math.PI / 180) - FUNNEL_TIP_RADIUS) * safeEye
  return FUNNEL_NEAR_RADIUS + (tip - FUNNEL_NEAR_RADIUS) * Math.pow(safeU, 0.85)
}

/** Inner and outer squared-radius edges of the local driver's clear aiming aperture (#512). */
export const APERTURE_INNER_R2 = 0.18
export const APERTURE_OUTER_R2 = 0.46

/**
 * Fragment attenuation for the plasma orb at squared quad radius `r2` (0 at crosshair centre, 1 at edge).
 * For the local charger (`driverView = 1`, both 1st- and 3rd-person), the central core drops to 0 and a
 * hollow aperture opens smoothly across `[0.18, 0.46]` so the aiming reticle stays unobstructed while the
 * outer ring and filaments glow around it. Observers (`driverView = 0`) see the full glowing orb.
 */
export function chargeAperture(r2: number, driverView: number): { aperture: number; coreScale: number } {
  const dv = Number.isFinite(driverView) ? Math.max(0, Math.min(1, driverView)) : 0
  const coreScale = 1 - dv
  if (dv <= 0.001) return { aperture: 1, coreScale }
  const safeR2 = Number.isFinite(r2) ? Math.max(0, r2) : 0
  let ring = 0
  if (safeR2 > APERTURE_INNER_R2) {
    if (safeR2 < APERTURE_OUTER_R2) {
      const t = (safeR2 - APERTURE_INNER_R2) / (APERTURE_OUTER_R2 - APERTURE_INNER_R2)
      ring = t * t * (3 - 2 * t)
    } else ring = 1
  }
  return { aperture: 1 + (ring - 1) * dv, coreScale }
}

/** Distance ahead of the cockpit `u` of the way along the funnel, m. */
export function funnelAhead(u: number, length: number): number {
  const safeU = Number.isFinite(u) ? Math.max(0, Math.min(1, u)) : 0
  const safeLen = Number.isFinite(length) ? Math.max(0, length) : 0
  return FUNNEL_NEAR + (safeLen - FUNNEL_NEAR) * safeU
}

/**
 * The game's one charge field, built by its first user and disposed with its last. Every user
 * (the player's gear, each bot's, the drawer of other players' charges) calls `release` once.
 */
export function chargeFieldOf(game: Game): { look: ChargeField; release(): void } {
  return sharedLook(game, 'thunder charge field', () => new ChargeField(game))
}

/** One charging vehicle's place in the field. Set it every frame while charging; clear it when not. */
const ZERO_ORIGIN = { x: 0, y: 0, z: 0 }

export class ChargeSlot {
  private flow = 0
  private last = -1
  active = false

  constructor(private readonly field: ChargeField, readonly index: number, readonly local = false) {}

  /**
   * Draw the charge leaving `origin` (the cockpit) along `aim` at `charge` (0 to 1) at game
   * time `time`. A direction with no length, or anything not a number, draws nothing.
   */
  set(origin: { x: number; y: number; z: number }, aim: { x: number; y: number; z: number }, charge: number, time: number): void {
    const length = Math.sqrt(aim.x * aim.x + aim.y * aim.y + aim.z * aim.z)
    if (!(charge >= 0) || !(length > 1e-6) || !Number.isFinite(length) || !Number.isFinite(origin.x + origin.y + origin.z) || !Number.isFinite(time)) { this.clear(); return }
    const c = Math.min(1, charge)
    const dt = this.last < 0 ? 0 : Math.min(0.1, Math.max(0, time - this.last))
    this.last = time
    // How far the plasma has run: slow as the charge starts, the full rush when it is ready.
    // Integrate the rate so the motes stay on their paths as the charge accelerates.
    this.flow = (this.flow + dt * thunderChargeRush.value * (0.3 + 0.7 * c)) % 4096
    const invLen = 1 / length
    this.field.write(this.index, origin, aim.x * invLen, aim.y * invLen, aim.z * invLen, c, this.flow)
    if (this.local) this.field.setLocalSlot(this.index)
    const wasActive = this.active
    this.active = true
    this.field.touch(time, !wasActive)
  }

  clear(): void {
    const was = this.active
    if (was) this.field.write(this.index, ZERO_ORIGIN, 0, 0, -1, -1, 0)
    if (this.local) this.field.clearLocalSlot(this.index)
    this.active = false
    this.last = -1
    if (was) this.field.sync()
  }

  /** Give the slot back for another vehicle. */
  release(): void {
    this.clear()
    this.field.free(this)
  }
}

export class ChargeField {
  readonly mesh: T.Mesh<T.InstancedBufferGeometry>
  /** The half beyond the water's surface, drawn before the water so it is refracted and tinted. */
  readonly beyond: T.Mesh<T.InstancedBufferGeometry>
  /** Per slot: where (xyz) and how charged (w, below 0 for none). */
  readonly origins = Array.from({ length: CHARGE_SLOTS }, () => new T.Vector4(0, 0, 0, -1))
  /** Per slot: which way, a unit vector (xyz), and how far the plasma has run (w). */
  readonly aims = Array.from({ length: CHARGE_SLOTS }, () => new T.Vector4(0, 0, -1, 0))
  private readonly clock = uniform(0)
  private readonly detail = uniform(1)
  private readonly glow = uniform(1)
  private readonly reach = uniform(thunderChargeLength.value)
  private readonly focusTan = uniform(0.1)
  /** Active slot index belonging to the local player (-1 when none), so 3rd-person gets the clear aperture too (#512). */
  readonly localSlot = uniform(-1)
  private lastFocusDeg = Number.NaN
  private lastTouchTime = Number.NaN
  private readonly slots: (ChargeSlot | null)[] = Array(CHARGE_SLOTS).fill(null)
  private readonly detachHalf: () => void
  private readonly unwarm: () => void
  private warming = 0

  private capturing = false

  constructor(private readonly game: Game) {
    const quad = new T.PlaneGeometry(1, 1)
    const g = new T.InstancedBufferGeometry().copy(quad as unknown as T.InstancedBufferGeometry)
    quad.dispose()
    g.deleteAttribute('normal'); g.deleteAttribute('uv')
    const count = CHARGE_SLOTS * PER_SLOT
    const seeds = new Float32Array(count * 4), owners = new Float32Array(count)
    // A fixed scatter, the same in every slot: nothing here is random per run or per client.
    let state = 0x2f6b1d3
    const next = () => { state = (Math.imul(state ^ (state >>> 15), 0x2c1b3c6d) + 0x9e3779b9) >>> 0; return state / 4294967296 }
    for (let slot = 0; slot < CHARGE_SLOTS; slot++) {
      for (let i = 0; i < PER_SLOT; i++) {
        const at = slot * PER_SLOT + i
        const kind = i === MOTES ? ORB : i === MOTES + 1 ? TIP : 0
        // Three winding arms. Interleave ranks so even the sparsest level draws all three.
        const arm = i % 3, rank = i * 0.618034 % 1
        seeds.set([(Math.floor(i / 3) + next() * 0.4) / Math.ceil(MOTES / 3), arm + rank, next(), kind], at * 4)
        owners[at] = slot
      }
    }
    g.setAttribute('chargeSeed', new T.InstancedBufferAttribute(seeds, 4))
    g.setAttribute('chargeSlot', new T.InstancedBufferAttribute(owners, 1))
    g.instanceCount = PER_SLOT

    const origins = uniformArray(this.origins, 'vec4'), aims = uniformArray(this.aims, 'vec4')
    const seed: N = attribute('chargeSeed', 'vec4'), slot: N = attribute('chargeSlot', 'float').toInt()
    const where: N = origins.element(slot), way: N = aims.element(slot)
    const corner: N = positionGeometry
    const isOrb: N = seed.w.equal(ORB), isTip: N = seed.w.equal(TIP)
    const charge: N = where.w.clamp(0, 1).toVar(), origin: N = where.xyz
    const reach: N = this.reach.mul(charge.mul(0.28).add(0.72)).toVar()
    const run: N = fract(seed.x.add(way.w.mul(0.46))).toVar()
    const rank: N = fract(seed.y)
    const moteLimit = this.detail.mul(charge.mul(0.48).add(0.52))
    const shown: N = where.w.greaterThanEqual(0).and(isOrb.or(isTip).or(rank.lessThan(moteLimit))).toVar()
    // Guard camera distance sqrt + invHermite behind active slots and squared EYE_FAR bound.
    // The local player's own charging slot always gets driverView = 1 (1st- and 3rd-person, #512).
    const isLocalSlot: N = slot.equal(this.localSlot.toInt())
    const eye: N = Fn(() => {
      const e = float(0).toVar()
      If(shown, () => {
        If(isLocalSlot, () => {
          e.assign(1)
        }).Else(() => {
          const d = cameraPosition.sub(origin).toVar()
          const d2 = d.dot(d).toVar()
          If(d2.lessThan(EYE_FAR * EYE_FAR), () => {
            If(d2.greaterThan(EYE_NEAR * EYE_NEAR), () => {
              e.assign(invHermite(d2.sqrt(), EYE_FAR, 1 / (EYE_FAR - EYE_NEAR)))
            }).Else(() => {
              e.assign(1)
            })
          })
        })
      })
      return e
    })().toVar()
    const billboardOffset = cameraWorldMatrix.mul(vec4(corner.xy, 0, 0)).xyz
    const tipRadius: N = mix(float(FUNNEL_TIP_RADIUS), reach.mul(this.focusTan), eye)
    const moteSize: N = seed.z.mul(0.10).add(0.075).mul(charge.mul(0.4).add(0.8)).mul(mix(float(1), float(0.72), eye))
    /** Where on its spiral a mote is, `u` of the way along it. */
    const spiral = (u: N): N => {
      const axis = way.xyz
      const ref = axis.y.abs().greaterThan(0.95).select(vec3(1, 0, 0), vec3(0, 1, 0))
      const radial = normalize(cross(ref, axis)).toVar(), tangent = cross(axis, radial)
      const angle = floor(seed.y).mul(2 * Math.PI / 3).add(u.mul(6.4)).add(way.w.mul(0.7)).add(seed.z.mul(0.22)).toVar()
      const radius = mix(float(FUNNEL_NEAR_RADIUS), tipRadius, u.pow(0.85)).add(seed.z.mul(0.14).mul(float(1).sub(u)))
      return origin.add(axis.mul(mix(float(FUNNEL_NEAR), reach, u))).add(radial.mul(cos(angle)).add(tangent.mul(sin(angle))).mul(radius))
    }
    // Which way a mote crosses the view (xy, a unit vector) and how long its wake is, in its own radii (z).
    const travel: N = Fn(() => {
      const out = vec3(0, 1, 0).toVar()
      If(shown.and(isOrb.or(isTip).not()), () => {
        const gone = cameraViewMatrix.mul(vec4(spiral(run).sub(spiral(max(run.sub(WAKE), 0))), 0)).xy.toVar()
        const length = gone.length().toVar()
        If(length.greaterThan(1e-4), () => { out.assign(vec3(gone.div(length), length.div(moteSize.mul(0.5)).min(WAKE_MOST))) })
      })
      return out
    })().toVar()
    // Across and along the quad in the ball's own radii: its centre at 0, a mote's wake below it.
    const ball: N = vec3(corner.x.mul(2), corner.y.greaterThan(0).select(float(1), travel.z.add(1).negate()), travel.z).toVar()

    const positionNode: N = Fn(() => {
      const out = vec3(origin).toVar()
      If(shown, () => {
        const axis = way.xyz
        const focus = origin.add(axis.mul(reach)).toVar()
        If(isTip, () => {
          // Only the short section beyond the body of the orb emits a directional glow;
          // collapse to zero area for the driver's own camera (eye >= 0.999) where tip alpha is 0.
          If(eye.lessThan(0.999), () => {
            const s = corner.y.add(0.5).toVar()
            const centre = focus.add(axis.mul(s.mul(charge.mul(0.15).add(0.18))))
            const side = cross(axis, cameraPosition.sub(focus)).toVar()
            out.assign(centre.add(side.mul(inverseSqrt(max(dot(side, side), 1e-8))).mul(corner.x.mul(float(1).sub(s.mul(0.85))).mul(0.17))))
          })
        }).Else(() => {
          const centre = vec3(focus).toVar()
          const diameter = float(0).toVar()
          If(isOrb, () => {
            diameter.assign(charge.mul(0.98).add(0.55).mul(mix(float(1), float(0.58), eye)))
          }).Else(() => {
            centre.assign(spiral(run))
            diameter.assign(moteSize)
          })
          // Turned to the way it crosses the view. The orb has no wake and does not turn.
          const x = ball.x.mul(0.5), y = ball.y.mul(0.5)
          const flat = vec4(travel.y.mul(x).add(travel.x.mul(y)), travel.y.mul(y).sub(travel.x.mul(x)), 0, 0)
          out.assign(centre.add(isOrb.select(billboardOffset, cameraWorldMatrix.mul(flat).xyz).mul(diameter)))
        })
      })
      return out
    })()

    // Cross-fade each mote at the ends of its orbit so its return never flashes.
    const meta: N = Fn(() => {
      const m = vec4(0, seed.w, 0, seed.z).toVar()
      If(shown, () => {
        const power = float(1).toVar()
        If(isOrb.not(), () => {
          If(isTip, () => {
            power.assign(float(1).sub(eye))
          }).Else(() => {
            // Rise [0, 0.13] and fall [0.8, 1.0] never overlap: evaluate only the active Hermite.
            If(run.lessThan(0.13), () => { power.assign(hermite(run, 0, 1 / 0.13)) })
              .ElseIf(run.greaterThan(0.8), () => { power.assign(invHermite(run, 1, 5)) })
          })
        })
        power.mulAssign(charge.mul(0.57).add(0.43).mul(hotExposureNode()).mul(this.glow))
        m.assign(vec4(power, seed.w, eye, seed.z))
      })
      return m
    })().toVarying('vChargeMeta')
    const drawn: N = ball.toVarying('vChargeBall'), xy: N = drawn.xy, wake: N = drawn.z

    const evalChargeFor = (half: 'near' | 'far' | 'auto') => Fn(() => {
      const out = vec4(0, 0, 0, 0).toVar()
      If(meta.x.greaterThan(0.001), () => {
        If(meta.y.greaterThan(1.5), () => {
          const weight = meta.x.mul(waterHalfWeight(positionWorld, half)).toVar()
          If(weight.greaterThan(0.001), () => {
            const ax = xy.x.abs().toVar()
            If(ax.lessThan(1.0).and(xy.y.lessThan(1.0)), () => {
              const end = float(1).toVar()
              If(xy.y.greaterThan(-0.65), () => { end.assign(invHermite(xy.y, 1, 1 / 1.65)) })
              const width = invHermite(ax, 1, 1).toVar()
              out.assign(vec4(vec3(2.1, 0.37, 0.16).mul(width.mul(width)).mul(end), weight))
            })
          })
        }).Else(() => {
          const r2 = xy.dot(xy).toVar()
          // Reject outer quad corners before evaluating 10-wave-sine waterHalfWeight.
          If(r2.lessThan(1).or(wake.greaterThan(0.001).and(xy.y.lessThan(0))), () => {
            const weight = meta.x.mul(waterHalfWeight(positionWorld, half)).toVar()
            If(weight.greaterThan(0.001), () => {
              // Project soft gas lobes through the sphere. Their emission falls continuously
              // with radius, so even the bright body has no solid silhouette.
              const fade = float(1).toVar()
              If(r2.greaterThan(0.6), () => { fade.assign(invHermite(r2, 1, 2.5)) })
              const halo = exp(r2.mul(-3.9)).mul(fade).toVar()
              const body = exp(r2.mul(-9)).toVar()
              const red = vec3(1.55, 0.052, 0.018), warm = vec3(2.6, 0.82, 0.39)
              If(meta.y.greaterThan(0.5), () => {
                const t = this.clock.mul(0.83)
                const depth = max(float(1).sub(r2), 0).sqrt()
                const fold = sin(xy.y.mul(5.4).add(depth.mul(2.8)).sub(t)).toVar()
                const filament = xy.x.mul(1.35).add(xy.y.mul(0.55)).add(fold.mul(0.39)).toVar()
                const eddy = xy.y.sub(sin(xy.x.mul(5.2).add(fold).add(t)).mul(0.38)).toVar()
                const filArg = filament.mul(filament).mul(-33).toVar()
                const eddyArg = eddy.mul(eddy).mul(-42).toVar()
                const wisps = float(0).toVar()
                If(filArg.greaterThan(-12), () => { wisps.addAssign(exp(filArg)) })
                If(eddyArg.greaterThan(-12), () => { wisps.addAssign(exp(eddyArg).mul(0.6)) })
                const shell = r2.mul(10).mul(exp(r2.mul(-6.4)))
                const gas = red.mul(halo.mul(0.48)).add(vec3(1.38, 0.14, 0.075).mul(shell))
                const driverView = meta.z
                const core = warm.mul(body.mul(body).mul(1.3).mul(float(1).sub(driverView)))
                // For the local charger (1st- or 3rd-person), carve a true hollow centre aperture over
                // the aiming reticle while keeping the outer plasma ring and filaments glowing (#512).
                const aperture = float(1).toVar()
                If(driverView.greaterThan(0.001), () => {
                  const ring = float(0).toVar()
                  If(r2.greaterThan(APERTURE_INNER_R2), () => {
                    If(r2.lessThan(APERTURE_OUTER_R2), () => {
                      ring.assign(hermite(r2, APERTURE_INNER_R2, 1 / (APERTURE_OUTER_R2 - APERTURE_INNER_R2)))
                    }).Else(() => {
                      ring.assign(1)
                    })
                  })
                  aperture.assign(mix(float(1), ring, driverView))
                })
                out.assign(vec4(gas.add(warm.mul(wisps).mul(halo)).add(core).mul(aperture), weight))
              }).Else(() => {
                // A small ball of the same gas: a thread folds slowly through it, no two alike, over a
                // thin red glow, and a short wake lies back along its spiral (#825).
                const t = this.clock.mul(1.4).add(meta.w.mul(43))
                const fold = sin(xy.y.mul(3.7).add(max(float(1).sub(r2), 0).sqrt().mul(2.2)).sub(t))
                const strand = xy.x.mul(1.5).add(fold.mul(0.45)).toVar()
                const thread = exp(strand.mul(strand).mul(-4)).toVar()
                const trail = float(0).toVar()
                If(xy.y.lessThan(0).and(wake.greaterThan(0.001)), () => {
                  const s = xy.y.negate().div(wake.add(1)).clamp(0, 1).toVar(), left = float(1).sub(s)
                  const side = xy.x.div(float(1).sub(s.mul(0.65))).toVar()
                  trail.assign(exp(side.mul(side).mul(-5)).mul(max(float(1).sub(xy.x.mul(xy.x)), 0)).mul(left).mul(left).mul(hermite(xy.y.negate(), 0, 1 / 0.6)))
                })
                const dense = halo.mul(0.55).add(body.mul(thread.mul(0.6).add(0.9))).add(trail.mul(0.24)).toVar()
                out.assign(vec4(gasLight(vec3(1.55, 0.06, 0.02), dense).add(vec3(2.2, 1, 0.3).mul(body.mul(body).mul(thread.mul(0.6).add(0.4)).mul(0.7))), weight))
              })
            })
          })
        })
      })
      return out
    })()

    const material = (half: 'near' | 'far' | 'auto') => {
      const m = new T.MeshBasicNodeMaterial({ name: half === 'far' ? 'thunder charge beyond water' : 'thunder charge', transparent: true, depthWrite: false, blending: T.AdditiveBlending })
      m.positionNode = positionNode
      const res = evalChargeFor(half).toVar()
      m.colorNode = res.xyz
      m.opacityNode = res.w
      softenParticle(m, .24)
      return m
    }
    const mat = material('auto')
    this.mesh = new T.Mesh(g, mat)
    this.mesh.frustumCulled = false
    this.mesh.visible = false
    this.beyond = new T.Mesh(g, mat)
    this.detachHalf = attachWaterHalf(this.mesh, this.beyond, 4)
    game.scene.add(this.mesh)
    // A gameplay marker for filming (Game.hideInCapture, issue 535): the charge with its aiming
    // ring. Every Thunder charge's glow is one mesh, so a capture leaves all of them out.
    // Unit tests build gear on a bare object without it.
    if (typeof game.hideInCapture === 'function') this.unhide.push(game.hideInCapture(this.mesh), game.hideInCapture(this.beyond))
    this.unwarm = warmGear(game, [], () => { this.warming = 2; this.sync() }, () => [this.mesh])
    // Unit tests build gear on a bare object with no systems.
    if (typeof game.add === 'function') { game.add(this, 'Thunder charge'); this.leave = () => game.remove(this, false) }
  }
  private leave: () => void = () => {}

  /** Once per drawn frame: a warm-up draw ends, and the draw covers the slots charging now. */
  update(): void {
    // Gear clips can leave world markers enabled. Hide the aiming preview
    // even if capture starts halfway through an uninterrupted charge.
    if (this.capturing !== !!this.game.capturing) this.sync()
    if (this.warming > 0) {
      this.warming--
      if (this.warming === 0) this.sync()
    }
  }

  /** A slot for one vehicle's charge, or null when every slot is taken. */
  claim(local = false): ChargeSlot | null {
    const index = this.slots.indexOf(null)
    if (index < 0) return null
    const slot = this.slots[index] = new ChargeSlot(this, index, local)
    if (local) this.localSlot.value = index
    return slot
  }

  setLocalSlot(index: number): void {
    this.localSlot.value = index
  }

  clearLocalSlot(index: number): void {
    if (this.localSlot.value === index) this.localSlot.value = -1
  }

  free(slot: ChargeSlot): void {
    if (slot.local) this.clearLocalSlot(slot.index)
    if (this.slots[slot.index] === slot) this.slots[slot.index] = null
    this.sync()
  }

  write(index: number, origin: { x: number; y: number; z: number }, ax: number, ay: number, az: number, charge: number, flow: number): void {
    this.origins[index].set(origin.x, origin.y, origin.z, charge)
    this.aims[index].set(ax, ay, az, flow)
  }

  /** Once per frame from any slot's owner: the clock, the tuning, and whether there is anything to draw. */
  touch(time: number, activated = true): void {
    if (time !== this.lastTouchTime) {
      this.lastTouchTime = time
      this.clock.value = time % 4096
      this.detail.value = thunderChargeDetail.value
      // Additive light is weak against a bright sky: by day the funnel burns harder to hold its red.
      this.glow.value = thunderChargeGlow.value * (1 + 1.6 * (1 - vehicleNightAmount(this.game.scene)))
      this.reach.value = thunderChargeLength.value
      const focusDeg = thunderChargeFocus.value
      if (focusDeg !== this.lastFocusDeg) {
        this.lastFocusDeg = focusDeg
        this.focusTan.value = Math.tan(focusDeg * Math.PI / 180)
      }
    }
    if (activated) this.sync()
  }

  /** Size the draw to the slots charging now, and hide it when there are none. */
  sync(): void {
    let last = -1
    for (let i = 0; i < CHARGE_SLOTS; i++) if (this.slots[i]?.active) last = i
    this.mesh.geometry.instanceCount = (Math.max(0, last) + 1) * PER_SLOT
    this.capturing = !!this.game.capturing
    this.mesh.visible = !this.capturing && (last >= 0 || this.warming > 0)
  }

  /** How many vehicles' charges are drawn now. */
  get active(): number {
    let n = 0
    for (let i = 0; i < CHARGE_SLOTS; i++) if (this.slots[i]?.active) n++
    return n
  }

  private disposed = false
  /** Unregisters from Game.hideInCapture, called in dispose: the field is rebuilt as Thunder users come and go. */
  private readonly unhide: (() => void)[] = []
  /** Safe to call twice: the game disposes its systems, and so does the last gear to let go of the field. */
  dispose(): void {
    for (const off of this.unhide.splice(0)) off()
    if (this.disposed) return
    this.disposed = true
    this.leave()
    this.unwarm()
    this.detachHalf()
    this.beyond.dispose(); (this.beyond.material as T.Material).dispose()
    this.mesh.removeFromParent()
    this.mesh.dispose()
    this.mesh.geometry.dispose(); (this.mesh.material as T.Material).dispose()
  }
}
