/**
 * Plasma Thunder's charge as a funnel of plasma along the aim (the owner, 4 December 2026, #294:
 * charging was "a profoundly disappointing experience"; make it electric and escalating, show the
 * driver where the bolt is aimed, and let everyone else read that aim from the charge itself).
 *
 * What is drawn, for every charging vehicle in the world at once:
 *
 *   streamers   ribbons of plasma that leave the cockpit, wind round the aim and converge ahead
 *               of it. More of them, faster, longer and brighter as the charge builds;
 *   embers      small round motes swirling on a wider orbit;
 *   arcs        jagged threads that jump between streamers, redrawn many times a second, rare at
 *               first and constant at full charge;
 *   the focus   a pinpoint with a soft halo where the streamers meet, ahead of the vehicle on the
 *               aim: the line from the vehicle to it is where the bolt will go;
 *   the lance   a faint needle of light through the focus along the aim;
 *   the glow    a soft glow at the cockpit, where the bolt leaves.
 *
 * From the charging driver's own seat the camera sits at the cockpit, on the funnel's axis. There
 * the streamers converge on a ring round the reticle, never nearer the line of sight than
 * thunder.chargeFocus, and the focus, the lance and the glow are not drawn: the view down the
 * aim stays clear, and the motion runs toward the reticle. The shader makes that choice from how
 * near the camera is to the cockpit, so it follows a change of view with no switch.
 *
 * Cost: one instanced draw for all chargers (two with the half beyond the water's surface),
 * one material, nothing written per particle. The CPU writes two vectors per charger per frame
 * (where, which way, how charged); every position is worked out in the vertex shader from
 * those and a fixed seed. Detail by graphics level is thunder.chargeDetail (quality.ts), read
 * as a uniform: a level change builds nothing.
 */
import * as T from 'three/webgpu'
import { Fn, If, attribute, cameraPosition, cos, cross, exp, float, floor, fract, mix, normalize, positionGeometry, positionWorld, sin, smoothstep, uniform, uniformArray, vec3, vec4 } from 'three/tsl'
import { defineParam } from '../../shared/params'
import type { Game } from '../core/Game'
import { hotExposureNode } from '../vehicles/skins/hotExposure'
import { vehicleNightAmount } from '../vehicles/skins/nightReadability'
import { attachWaterHalf, waterHalfWeight } from '../world/water/sideOfSurface'
import { thunderChargeFocus, thunderChargeGlow, thunderChargeLength, thunderChargeRush } from './thunderParams'
import { sharedLook, warmGear } from './warm'

type N = any // TSL's arithmetic nodes are dynamically typed.

/** Vehicles that can charge in view at once; one more finds no slot and draws nothing. */
export const CHARGE_SLOTS = 12
const STREAMERS = 36, EMBERS = 15, ARCS = 10
/** Instances to a slot: the ribbons above, then the focus, the lance and the glow. */
export const PER_SLOT = STREAMERS + EMBERS + ARCS + 3
/** Segments along a ribbon: enough for a streamer to bend smoothly round the funnel. An arc is jagged at every other one. */
const SEGMENTS = 12
const KIND = { streamer: 0, ember: 1, arc: 2, focus: 3, lance: 4, glow: 5 } as const

/** The funnel starts this far ahead of the cockpit, m, and this wide. */
export const FUNNEL_NEAR = 0.8, FUNNEL_NEAR_RADIUS = 0.62
/** Where the streamers meet, seen from outside: this close to the aim, m. */
const FUNNEL_TIP_RADIUS = 0.05
/** The camera counts as the charging driver's own within the first of these distances of the cockpit, m, and not at all beyond the second. */
const EYE_NEAR = 0.6, EYE_FAR = 1.8

/**
 * How much of the funnel a graphics level draws, 0 to 1 (quality.ts sets it per level). Streamers,
 * embers and arcs thin out with it; the focus, lance and glow stay.
 */
export const thunderChargeDetail = defineParam({ id: 'thunder.chargeDetail', label: 'Charge funnel detail', group: 'Graphics', scope: 'client', default: 1, min: 0.2, max: 1, step: 0.05 })

/** The funnel's reach for a charge, m: it grows as the charge builds. */
export function funnelLength(charge: number, full = thunderChargeLength.value): number {
  return full * (0.72 + 0.28 * Math.max(0, Math.min(1, charge)))
}

/**
 * The funnel's radius `u` of the way along (0 at the cockpit end, 1 at the tip), m, as the
 * shader draws it. `eye` is 1 for the charging driver's own camera and 0 for anyone else's.
 * For the driver the tip stays `focusDegrees` off the line of sight; for others it closes.
 */
export function funnelRadius(u: number, length: number, eye: number, focusDegrees = thunderChargeFocus.value): number {
  const tip = FUNNEL_TIP_RADIUS + (length * Math.tan(focusDegrees * Math.PI / 180) - FUNNEL_TIP_RADIUS) * eye
  return FUNNEL_NEAR_RADIUS + (tip - FUNNEL_NEAR_RADIUS) * Math.pow(Math.max(0, Math.min(1, u)), 0.85)
}

/** Distance ahead of the cockpit `u` of the way along the funnel, m. */
export function funnelAhead(u: number, length: number): number {
  return FUNNEL_NEAR + (length - FUNNEL_NEAR) * u
}

const hash = (n: N): N => fract(sin(n).mul(43758.5453))
/** A square by multiplying: pow of a negative number is undefined in a shader. */
const sq = (n: N): N => { const v = n.toVar(); return v.mul(v) }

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

  constructor(private readonly field: ChargeField, readonly index: number) {}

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
    // Kept here and not as time times a rate, so a rising rate never makes the streamers jump.
    this.flow = (this.flow + dt * thunderChargeRush.value * (0.3 + 0.7 * c)) % 4096
    const invLen = 1 / length
    this.field.write(this.index, origin, aim.x * invLen, aim.y * invLen, aim.z * invLen, c, this.flow)
    this.active = true
    this.field.touch(time)
  }

  clear(): void {
    const was = this.active
    if (was) this.field.write(this.index, ZERO_ORIGIN, 0, 0, -1, -1, 0)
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
  private readonly reach = uniform(5)
  private readonly focusTan = uniform(0.1)
  private lastFocusDeg = Number.NaN
  private readonly slots: (ChargeSlot | null)[] = Array(CHARGE_SLOTS).fill(null)
  private readonly detachHalf: () => void
  private readonly unwarm: () => void
  private warming = 0

  private readonly scene: T.Scene

  constructor(game: Game) {
    this.scene = game.scene
    const strip = new T.PlaneGeometry(1, 1, 1, SEGMENTS)
    const g = new T.InstancedBufferGeometry().copy(strip as unknown as T.InstancedBufferGeometry)
    strip.dispose()
    g.deleteAttribute('normal'); g.deleteAttribute('uv')
    const count = CHARGE_SLOTS * PER_SLOT
    const seeds = new Float32Array(count * 4), owners = new Float32Array(count)
    // A fixed scatter, the same in every slot: nothing here is random per run or per client.
    let state = 0x2f6b1d3
    const next = () => { state = (Math.imul(state ^ (state >>> 15), 0x2c1b3c6d) + 0x9e3779b9) >>> 0; return state / 4294967296 }
    for (let slot = 0; slot < CHARGE_SLOTS; slot++) {
      for (let i = 0; i < PER_SLOT; i++) {
        const at = slot * PER_SLOT + i
        const kind = i < STREAMERS ? KIND.streamer : i < STREAMERS + EMBERS ? KIND.ember : i < STREAMERS + EMBERS + ARCS ? KIND.arc
          : i === PER_SLOT - 3 ? KIND.focus : i === PER_SLOT - 2 ? KIND.lance : KIND.glow
        const of = kind === KIND.streamer ? STREAMERS : kind === KIND.ember ? EMBERS : ARCS
        const first = kind === KIND.streamer ? 0 : kind === KIND.ember ? STREAMERS : STREAMERS + EMBERS
        // Its rank among its own kind, 0 to just under 1: low ranks draw first as the charge
        // and the detail rise. Evenly spread, so any share of them stands evenly round the aim.
        const rank = kind <= KIND.arc ? ((i - first) * 0.618034 % 1) * 0.98 : 0
        seeds.set([next(), kind <= KIND.arc ? (i - first) / of + next() * 0.04 : 0, next(), kind + rank * 0.9], at * 4)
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
    /** Along the ribbon, 0 at its tail to 1 at its head, and which vertex of it this is. */
    const s: N = corner.y.add(0.5).toVar(), step: N = floor(s.mul(SEGMENTS).add(0.5)).toVar()
    const kind: N = floor(seed.w.add(0.001)).toVar(), rank: N = fract(seed.w).mul(1 / 0.9)
    const is = (k: number): N => kind.sub(k).abs().lessThan(0.5)
    const isEmber = is(KIND.ember).toVar(), isArc = is(KIND.arc).toVar(), isFocus = is(KIND.focus).toVar(), isLance = is(KIND.lance).toVar(), isGlow = is(KIND.glow).toVar()
    const charge: N = where.w.clamp(0, 1).toVar(), on: N = where.w.greaterThanEqual(0).select(float(1), float(0))
    const full: N = smoothstep(0.985, 1, where.w).toVar()
    const O: N = where.xyz, flow: N = way.w

    // Streamers and embers: each runs the length of the funnel and starts again, winding as it goes.
    const pace: N = isEmber.select(seed.z.mul(0.2).add(0.28), seed.z.mul(0.6).add(0.7))
    const run: N = fract(seed.x.add(flow.mul(pace))).toVar()

    // Arcs: a new thread several times a second, between two points on the funnel a part turn apart.
    // Guard arc hash and charge.pow(1.4) behind active arc instances so streamers/embers/inactive slots skip them.
    const tick: N = floor(this.clock.mul(17).add(seed.x.mul(9))).toVar()
    const drawn: N = rank.lessThan(this.detail.mul(charge.mul(0.45).add(0.55))).select(float(1), float(0))
    const isRound: N = isFocus.or(isGlow).toVar()
    const shown: N = Fn(() => {
      const out = on.mul(isRound.or(isLance).select(float(1), drawn)).toVar()
      If(out.greaterThan(0.5).and(isArc), () => {
        const strike: N = hash(tick.mul(0.731).add(seed.y.mul(57.1)))
        out.assign(strike.lessThan(charge.pow(1.4).mul(0.8)).select(float(1), float(0)))
      })
      return out
    })().toVar()

    // Branch vertex position by shown and instance kind so inactive instances skip axis/basis/eye/funnel ALU,
    // and each active kind only computes its own geometry (instead of evaluating stream + 3x arc + disc per vertex).
    const positionNode: N = Fn(() => {
      const out = vec3(O).toVar()
      If(shown.greaterThan(0.5), () => {
        const axis: N = normalize(way.xyz).toVar()
        const length: N = this.reach.mul(charge.mul(0.28).add(0.72)).toVar()
        If(isRound, () => {
          const round: N = isGlow.select(O.add(axis.mul(0.1)), O.add(axis.mul(length))).toVar()
          const face: N = normalize(cameraPosition.sub(round)).toVar()
          const right: N = normalize(cross(vec3(0.13, 1, 0.07), face)).toVar(), up: N = cross(face, right)
          const throb: N = mix(sin(this.clock.mul(40)).mul(0.04).add(1), sin(this.clock.mul(22)).mul(0.14).add(1), full)
          const size: N = isGlow.select(charge.mul(0.9).add(0.5), charge.mul(1.5).add(0.5)).mul(throb).toVar()
          out.assign(round.add(right.mul(corner.x.mul(size))).add(up.mul(corner.y.mul(size))))
        }).Else(() => {
          const ref: N = axis.y.abs().greaterThan(0.95).select(vec3(1, 0, 0), vec3(0, 1, 0))
          const U: N = normalize(cross(ref, axis)).toVar(), V: N = cross(axis, U).toVar()
          /** 1 from the charging driver's own seat, 0 from anywhere else. */
          const eye: N = float(1).sub(smoothstep(EYE_NEAR, EYE_FAR, cameraPosition.sub(O).length())).toVar()
          const tip: N = mix(float(FUNNEL_TIP_RADIUS), length.mul(this.focusTan), eye).toVar()
          /** A point on the funnel: `u` along it, `turn` radians round it, `wide` metres outside it. */
          const wall = (u: N, turn: N, wide: N): N => {
            const uv = u.toVar(), tv = turn.toVar()
            const ahead: N = mix(float(FUNNEL_NEAR), length, uv)
            const radius: N = mix(float(FUNNEL_NEAR_RADIUS), tip, uv.clamp(0, 1).pow(0.85)).add(wide)
            return O.add(axis.mul(ahead)).add(U.mul(cos(tv)).add(V.mul(sin(tv))).mul(radius))
          }
          const centre = vec3(O).toVar()
          const rawHeading = vec3(axis).toVar()
          If(isArc, () => {
            const from: N = hash(tick.mul(1.931).add(seed.y.mul(23.7))).mul(0.7).toVar()
            const start: N = hash(tick.mul(0.377).add(seed.y.mul(91.3))).mul(Math.PI * 2).toVar()
            const sweep: N = hash(tick.mul(2.417).add(seed.y.mul(13.9))).sub(0.5).mul(2.6).toVar()
            const arc = (k: N): N => {
              const t: N = k.mul(1 / SEGMENTS).clamp(0, 1).toVar(), knot: N = floor(k.mul(0.5).add(0.25))
              const jag: N = sin(t.mul(Math.PI)).mul(0.11).toVar()
              const n: N = tick.mul(3.1).add(knot.mul(7.31)).add(seed.y.mul(29)).toVar()
              return wall(from.add(t.mul(0.26)), start.add(sweep.mul(t)), hash(n).sub(0.5).mul(jag))
                .add(axis.mul(hash(n.add(4.7)).sub(0.5).mul(jag)))
            }
            centre.assign(arc(step))
            rawHeading.assign(arc(step.add(2)).sub(arc(step.sub(2))))
          }).ElseIf(isLance, () => {
            centre.assign(O.add(axis.mul(mix(float(FUNNEL_NEAR * 0.5), length.mul(charge.mul(0.25).add(1.05)), s))))
            rawHeading.assign(axis)
          }).Else(() => {
            const tail: N = isEmber.select(float(0.012), charge.mul(0.16).add(0.15))
            const spin: N = flow.mul(0.9).add(seed.y).mul(Math.PI * 2).toVar()
            const outside: N = isEmber.select(seed.z.mul(0.5).add(0.16), seed.z.mul(0.05)).toVar()
            const stream = (u: N): N => wall(u, spin.add(u.mul(Math.PI * 2 * 0.85)), outside.mul(float(1).sub(u.mul(0.6))))
            const along: N = run.sub(float(1).sub(s).mul(tail)).max(0).toVar()
            const sAt: N = stream(along).toVar()
            centre.assign(sAt)
            rawHeading.assign(stream(along.add(0.015)).sub(sAt))
          })
          const heading: N = normalize(rawHeading.add(vec3(0, 1e-5, 0)))
          const toCamera: N = cameraPosition.sub(centre).toVar(), away: N = toCamera.length()
          const side: N = normalize(cross(heading, toCamera))
          const base: N = isArc.select(float(0.07), isLance.select(charge.mul(0.5).add(0.4), isEmber.select(float(0.08), charge.mul(0.08).add(0.16))))
          // Never narrower than a few pixels, so a far charge is still a line of light and not a shimmer.
          // From the driver's own seat the ribbons pass within a metre or two of the eye: drawn finer
          // there, as threads of light round the view and not bars across it.
          const width: N = base.mul(mix(float(1), float(0.4), eye)).max(away.mul(0.006))
          out.assign(centre.add(side.mul(corner.x.mul(width))))
        })
      })
      return out
    })()

    // Brightness and flicker, worked out per vertex only when the instance is shown.
    const vMeta: N = Fn(() => {
      const res = vec4(0, kind, 0, 0).toVar()
      If(shown.greaterThan(0.5), () => {
        const ends: N = smoothstep(0, 0.1, run).mul(float(1).sub(smoothstep(0.86, 1, run)))
        const lens: N = smoothstep(0.6, 1.7, cameraPosition.sub(positionWorld).length())
        const eye: N = float(1).sub(smoothstep(EYE_NEAR, EYE_FAR, cameraPosition.sub(O).length()))
        const outsideOnly: N = float(1).sub(eye)
        const build: N = charge.mul(charge).mul(0.48).add(0.52)
        const vPower: N = build.mul(mix(float(1), sin(this.clock.mul(22)).mul(0.18).add(1), full)).mul(
          isRound.or(isLance).select(outsideOnly.mul(isLance.select(charge.mul(0.6).add(0.25), float(1))), isArc.select(lens.mul(1.5), ends.mul(lens))))
        /** A streamer's own flicker, so no two burn alike. */
        const vFlicker: N = sin(this.clock.mul(31).add(seed.x.mul(40))).mul(sin(this.clock.mul(19.3).add(seed.z.mul(70)))).mul(0.2).add(0.85)
        res.assign(vec4(vPower, kind, vFlicker, hotExposureNode().mul(this.glow)))
      })
      return res
    })().toVarying('vChargeMeta')
    const power: N = vMeta.x, vKind: N = vMeta.y, flicker: N = vMeta.z, scaleGlow: N = vMeta.w

    // The fragment's place on its quad: across (-1 to 1) and along (0 at the tail to 1 at the head).
    // Guard behind power*waterHalfWeight and branch on fRound/kind so inactive water-half passes,
    // faded quads, and round corners skip all exp()/pow()/sin() ALU.
    const x: N = corner.x.mul(2), h: N = corner.y.add(0.5)
    const evalCharge: N = Fn(([xv, hv, kv, flk, sg, pw, hw]: [N, N, N, N, N, N, N]) => {
      const res = vec4(0, 0, 0, 0).toVar()
      const op: N = pw.mul(hw).toVar()
      If(op.greaterThan(0.001), () => {
        const out = vec3(0, 0, 0).toVar()
        const white = vec3(6.5, 5.2, 4.2), plasma = vec3(2.9, 0.2, 0.09), ember = vec3(1.5, 0.09, 0.02), spark = vec3(5.6, 3.3, 3.9)
        const fRound: N = kv.greaterThan(4.5).or(kv.sub(KIND.focus).abs().lessThan(0.5))
        If(fRound, () => {
          const hm: N = hv.mul(2).sub(1).toVar()
          const r2: N = xv.mul(xv).add(hm.mul(hm)).toVar()
          If(r2.lessThan(1.0), () => {
            const fFocus: N = kv.sub(KIND.focus).abs().lessThan(0.5).toVar()
            const edge: N = sq(float(1).sub(r2))
            const pin = float(0).toVar(), heart = float(0).toVar()
            // exp(-12.5) < 4e-6: skip pin exp() on ~95% of disc area and heart exp() on ~58%.
            If(r2.lessThan(0.05), () => { pin.assign(exp(r2.mul(-250))) })
            If(r2.lessThan(0.42), () => { heart.assign(exp(r2.mul(-1 / 0.035))) })
            const bloom: N = exp(r2.mul(-5)).mul(edge)
            out.assign(white.mul(pin.mul(fFocus.select(float(1.6), float(0.5)))).add(mix(plasma.mul(1.8), white, 0.25).mul(heart.mul(fFocus.select(float(0.9), float(0.55))))).add(plasma.mul(bloom.mul(0.55))))
          })
        }).Else(() => {
          const fEmber: N = kv.sub(KIND.ember).abs().lessThan(0.5).toVar(), fArc: N = kv.sub(KIND.arc).abs().lessThan(0.5).toVar()
          const fLance: N = kv.sub(KIND.lance).abs().lessThan(0.5).toVar()
          const x2: N = xv.mul(xv).toVar()
          const taper = float(0).toVar()
          const thin = float(1).toVar()
          const d2 = float(x2).toVar()
          If(fArc.or(fLance), () => {
            taper.assign(sin(hv.mul(Math.PI)).max(0).pow(0.6))
          }).ElseIf(fEmber, () => {
            const hm: N = hv.mul(2).sub(1).toVar(), hm2: N = hm.mul(hm).toVar()
            taper.assign(float(1).sub(hm2).max(0))
            d2.assign(x2.add(hm2))
          }).Else(() => {
            taper.assign(hv.pow(1.7).mul(float(1).sub(smoothstep(0.93, 1, hv))))
            thin.assign(mix(float(0.45), float(1), hv))
          })
          const negD2InvThin2: N = d2.negate().mul(float(1).div(thin.mul(thin))).toVar()
          const threadArg: N = negD2InvThin2.mul(fArc.select(float(20), float(1 / 0.03))).toVar()
          const haloArg: N = negD2InvThin2.mul(1 / 0.22).toVar()
          const thread = float(0).toVar(), halo = float(0).toVar()
          If(threadArg.greaterThan(-12.0), () => { thread.assign(exp(threadArg)) })
          If(haloArg.greaterThan(-12.0), () => { halo.assign(exp(haloArg).mul(sq(float(1).sub(d2.min(1))))) })
          const ribbonLight: N = fArc.select(spark.mul(thread).add(plasma.mul(halo.mul(0.5))),
            fLance.select(plasma.mul(halo.mul(0.5)).add(mix(plasma, white, 0.5).mul(thread.mul(0.5))),
              mix(ember, plasma, hv).mul(halo.mul(fEmber.select(float(0.9), float(0.85)))).add(mix(plasma.mul(1.6), white, hv.mul(hv)).mul(thread)))).mul(taper)
          out.assign(ribbonLight.mul(flk))
        })
        res.assign(vec4(out.mul(sg), op))
      })
      return res
    })

    const material = (half: 'near' | 'far') => {
      const m = new T.MeshBasicNodeMaterial({ name: half === 'far' ? 'thunder charge beyond water' : 'thunder charge', transparent: true, depthWrite: false, blending: T.AdditiveBlending })
      m.positionNode = positionNode
      const evaluated: N = evalCharge(x, h, vKind, flicker, scaleGlow, power, waterHalfWeight(positionWorld, half)).toVar()
      m.colorNode = evaluated.xyz
      m.opacityNode = evaluated.w
      m.fog = false
      return m
    }
    this.mesh = new T.Mesh(g, material('near'))
    this.mesh.frustumCulled = false
    this.mesh.visible = false
    this.beyond = new T.Mesh(g, material('far'))
    this.detachHalf = attachWaterHalf(this.mesh, this.beyond, 4)
    game.scene.add(this.mesh)
    this.unwarm = warmGear(game, [], () => { this.warming = 2 }, () => [this.mesh])
    // Unit tests build gear on a bare object with no systems.
    if (typeof game.add === 'function') { game.add(this, 'Thunder charge'); this.leave = () => game.remove(this, false) }
  }
  private leave: () => void = () => {}

  /** Once per drawn frame: a warm-up draw ends, and the draw covers the slots charging now. */
  update(): void {
    if (this.warming > 0) this.warming--
    this.sync()
  }

  /** A slot for one vehicle's charge, or null when every slot is taken. */
  claim(): ChargeSlot | null {
    const index = this.slots.indexOf(null)
    if (index < 0) return null
    return this.slots[index] = new ChargeSlot(this, index)
  }

  free(slot: ChargeSlot): void {
    if (this.slots[slot.index] === slot) this.slots[slot.index] = null
    this.sync()
  }

  write(index: number, origin: { x: number; y: number; z: number }, ax: number, ay: number, az: number, charge: number, flow: number): void {
    this.origins[index].set(origin.x, origin.y, origin.z, charge)
    this.aims[index].set(ax, ay, az, flow)
  }

  /** Once per frame from any slot's owner: the clock, the tuning, and whether there is anything to draw. */
  touch(time: number): void {
    this.clock.value = time % 4096
    this.detail.value = thunderChargeDetail.value
    // Additive light is weak against a bright sky: by day the funnel burns harder to hold its red.
    this.glow.value = thunderChargeGlow.value * (1 + 1.6 * (1 - vehicleNightAmount(this.scene)))
    this.reach.value = thunderChargeLength.value
    const focusDeg = thunderChargeFocus.value
    if (focusDeg !== this.lastFocusDeg) {
      this.lastFocusDeg = focusDeg
      this.focusTan.value = Math.tan(focusDeg * Math.PI / 180)
    }
    this.sync()
  }

  /** Size the draw to the slots charging now, and hide it when there are none. */
  sync(): void {
    let last = -1
    for (let i = 0; i < CHARGE_SLOTS; i++) if (this.slots[i]?.active) last = i
    this.mesh.geometry.instanceCount = (Math.max(0, last) + 1) * PER_SLOT
    this.mesh.visible = last >= 0 || this.warming > 0
  }

  /** How many vehicles' charges are drawn now. */
  get active(): number {
    let n = 0
    for (let i = 0; i < CHARGE_SLOTS; i++) if (this.slots[i]?.active) n++
    return n
  }

  private disposed = false
  /** Safe to call twice: the game disposes its systems, and so does the last gear to let go of the field. */
  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.leave()
    this.unwarm()
    this.detachHalf()
    this.beyond.dispose(); (this.beyond.material as T.Material).dispose()
    this.mesh.removeFromParent()
    this.mesh.geometry.dispose(); (this.mesh.material as T.Material).dispose()
  }
}
