/**
 * Yoink: a gravity gun for vehicles, and nobody gets hurt.
 *
 * With Yoink in hand, press and hold the tag control:
 *   - a vehicle inside the grab cone is grabbed and floats in front of you, weight held up,
 *     while you drive around with it; let go and it is flung where you aim;
 *   - with nothing in the cone, the press is a gust instead: everything close in front gets
 *     a shove and a little lift.
 * Carries end by themselves after `yoink.holdTime` seconds (0 = never), dropping gently.
 *
 * Only the carried vehicle's own client pushes it (see hold.ts), toward a carry point it
 * works out from the holder's vehicle as it sees it, carried forward by the holder's lag.
 * The carry point uses the holder's heading but not its pitch, so a bumpy road does not
 * slam the load into the ground. Nothing is kept in world x and z across steps.
 */
import * as THREE from 'three/webgpu'
import type { YoinkWire } from '../../../shared/protocol'
import { wrapDelta } from '../../../shared/wrap'
import type { Game, System } from '../../core/Game'
import { LiftFieldLook } from './field'
import { hotExposureDim } from '../../vehicles/skins/hotExposure'
import { aimFrom, type GearControl } from '../aim'
import { sharedLook, warmGear } from '../warm'
import { ringEdges, type RingEdges } from '../pulse'
import { registerAcrossWater, unregisterAcrossWater } from '../../world/water/acrossSurface'
import { vehicleNightAmount } from '../../vehicles/skins/nightReadability'
import { gustPush, holdAccel, type V3 } from './hold'
import { HeldFire } from '../heldFire'
import {
  yoinkAllowed, yoinkCone, yoinkCooldown, yoinkFling, yoinkGrip, yoinkHoldDistance, yoinkHoldHeight, yoinkHoldTime,
  yoinkPunt, yoinkPuntRange, yoinkRange,
} from './params'

export type { YoinkWire }

export interface YoinkVehicle {
  body: import('../../core/physics').RAPIER.RigidBody
  object: THREE.Object3D
  /** Monotonic portal transit counter (`Vehicle.teleportSeq`): drops active carries on portal teleport. */
  readonly teleportSeq?: number
}

export interface YoinkHooks {
  control?(): GearControl
  /** Prevent competing local controllers from grabbing the same vehicle. */
  heldElsewhere?(id: number): boolean

  self(): number
  vehicleOf(id: number): YoinkVehicle | undefined
  /** Every vehicle here, by id: ours, remote players and bots. */
  vehicleIds(): number[]
  owns(id: number): boolean
  lagOf(id: number): number
  wrapSize(): number
  inHand(): boolean
  /** False when this client has stopped hearing from player `id`. */
  responding?(id: number): boolean
  send?(y: YoinkWire): void
  cue?(name: 'yoinkGrab' | 'yoinkFling' | 'yoinkGust', at: THREE.Vector3): void
  /** World terrain, for Yoink gusts and local rubbery pulls on springy plants. */
  terrain?(): import('../../world/Terrain').Terrain | undefined
}

interface Carry {
  holder: number
  since: number
  field: THREE.Mesh
  holderVehicle?: YoinkVehicle
  holderTeleportSeq: number
  loadVehicle?: YoinkVehicle
  loadTeleportSeq: number
}

interface FloraCarry {
  handle: number
  since: number
  local: { x: number; y: number; z: number }
  anchor: THREE.Vector3
  field: THREE.Mesh
  dist: number
  holderVehicle?: YoinkVehicle
  holderTeleportSeq: number
}

const EARTH_G = 9.81
/** Carry spring: stiff and well damped. One sided, so lag cannot pump it. */
const OMEGA = 3.2
const ZETA = 0.9
/** Spin damping on a carried vehicle, per second, so it does not tumble in the beam. */
const SPIN_DAMP = 3
/** The gust's cone is wider than the grab's. */
const GUST_CONE_SCALE = 2
const GUST_LIFE = 0.35
/** Seconds past the carry time limit before the carried side ends a carry itself. */
const CARRY_SLACK = 1
/** The longest any carry lasts on the carried side, whatever the sliders say. */
const CARRY_MAX = 30
/** The room's own allowance for a sender's speed in a fling, m/s (server/room.ts YOINK_OWN_SPEED). */
const OWN_SPEED = 60

/** Linear RGB at daytime exposure: a warm amber tractor beam. */
const BEAM_RGB = [3, 1.5, 0.25] as const
/** Gust rings ready to show at once, for the whole game. A gust lasts a third of a second. */
const WAVES = 6
/** A gust ring's edge quad, a tenth larger than the ring so the band lies just outside it. */
const EDGE_GROW = new THREE.Matrix4().makeScale(1.1, 1.1, 1.1)

interface Wave { mesh: THREE.Mesh; mat: THREE.MeshBasicMaterial; age: number; busy: boolean; slot: number }

/** Build a 2-sided RingGeometry by duplicating reversed-winding indices so FrontSide renders both sides (#151). */
function createDoubleSidedRing(innerRadius: number, outerRadius: number, thetaSegments: number): THREE.BufferGeometry {
  const geo = new THREE.RingGeometry(innerRadius, outerRadius, thetaSegments)
  const index = geo.getIndex()
  if (index) {
    const src = index.array
    const dst = new Uint16Array(src.length * 2)
    dst.set(src, 0)
    for (let i = 0; i < src.length; i += 3) {
      dst[src.length + i] = src[i]
      dst[src.length + i + 1] = src[i + 2]
      dst[src.length + i + 2] = src[i + 1]
    }
    geo.setIndex(new THREE.BufferAttribute(dst, 1))
  }
  return geo
}

/**
 * Everything a Yoink draws with. One per game, shared by the player's Yoink and every bot's,
 * and compiled before anyone uses it (see warm.ts). Gust rings fade on their own, so each
 * has its own material; they are made once and reused, never cloned per gust.
 */
class YoinkLook {
  readonly field: LiftFieldLook
  /** The game's ring edges (pulse.ts RingEdges): each gust ring's dark edge by day. */
  readonly edges: { look: RingEdges; release(): void }
  private readonly waveGeo = createDoubleSidedRing(0.6, 1, 40)
  private readonly waves: Wave[] = []
  private readonly unwarm: () => void

  constructor(game: Game) {
    this.field = new LiftFieldLook(game)
    this.edges = ringEdges(game)
    const first = this.edges.look.take(WAVES)
    for (let i = 0; i < WAVES; i++) {
      // FrontSide on a double-indexed ring shares BigRed.mat / Lasers.haloMat's additive pipeline (#151).
      const mat = new THREE.MeshBasicMaterial({
        name: 'gear yoink wave', color: new THREE.Color(...BEAM_RGB), transparent: true, opacity: 0.8,
        blending: THREE.AdditiveBlending, depthWrite: false,
      })
      this.waves.push({ mesh: new THREE.Mesh(this.waveGeo, mat), mat, age: 0, busy: false, slot: first + i })
    }
    this.unwarm = warmGear(game, [
      ...this.waves.map((w) => [this.waveGeo, w.mat] as const),
    ])
  }

  /** A free gust ring, or null when every one is on screen: that gust goes unseen. */
  takeWave(): Wave | null {
    const w = this.waves.find((x) => !x.busy)
    if (!w) return null
    w.busy = true
    w.age = 0
    return w
  }

  dispose(): void {
    this.unwarm()
    this.field.dispose()
    this.edges.release()
    for (const w of this.waves) { unregisterAcrossWater(w.mesh); w.mesh.removeFromParent(); w.mesh.dispose(); w.mat.dispose() }
    this.waveGeo.dispose()
  }
}

export class Yoink implements System {
  /** Every carry in the room, by carried vehicle id. */
  private readonly carries = new Map<number, Carry>()
  /** Local springy plant currently being yanked and wobbled when no vehicle was in the cone. */
  private floraCarry: FloraCarry | null = null
  private readonly floraTargetScratch = new THREE.Vector3()
  private readonly shared: { look: YoinkLook; release(): void }
  private readonly look: YoinkLook
  private readonly waves: Wave[] = []
  private readonly edgeMatrix = new THREE.Matrix4()
  private fireWas = false
  /**
   * The player's press, held (heldFire.ts): one refused while the Yoink recharges goes as soon as
   * it is ready, and a gust that caught nothing goes again each time it is. Once something is
   * grabbed, holding is the carry, and that same hold never grabs again.
   */
  private readonly trigger = new HeldFire()
  private readonly unsubClear?: () => void
  private waiting = false
  private readyAt = 0
  /** Counts for automated checks. */
  stats = { grabs: 0, flings: 0, drops: 0, gusts: 0, gusted: 0, carried: 0 }

  constructor(private readonly game: Game, private readonly hooks: YoinkHooks) {
    this.shared = sharedLook(game, 'yoink', () => new YoinkLook(game))
    this.look = this.shared.look
    this.unsubClear = !hooks.control ? game.input?.onClear?.(() => this.cancel()) : undefined
  }

  /** The vehicle the local player is carrying, or null. */
  get holding(): number | null {
    const me = this.hooks.self()
    for (const [to, c] of this.carries) if (c.holder === me) return to
    return null
  }

  /** Who is carrying vehicle `id`, or null. */
  holderOf(id: number): number | null {
    return this.carries.get(id)?.holder ?? null
  }

  /** True while the local player is pulling a springy plant with Yoink. */
  get holdingFlora(): boolean {
    return this.floraCarry !== null
  }

  /**
   * Press: grab what is in the cone, or gust if nothing is. For the tag control and
   * automated checks. Returns what happened.
   */
  press(): 'grab' | 'gust' | null {
    const me = this.hooks.vehicleOf(this.hooks.self())
    if (!me || !yoinkAllowed.value || this.game.time < this.readyAt || this.holding !== null || this.floraCarry !== null) return null
    const aim = aimFrom(this.game, me.body, yoinkRange.value, 0.4, 2.4, 0, !this.hooks.control)
    const control = this.hooks.control?.()
    if (control) setSafeDirection(aim.d, control.direction)
    const target = this.pick(aim.o, aim.d, yoinkRange.value, yoinkCone.value)
    if (target !== null) {
      this.grab(this.hooks.self(), target)
      this.hooks.send?.({ s: 'grab', to: target })
      this.stats.grabs++
      const v = this.hooks.vehicleOf(target)
      if (v) this.hooks.cue?.('yoinkGrab', v.object.position)
      return 'grab'
    }
    const flora = this.hooks.terrain?.()?.pickFloraInCone?.(
      aim.o, aim.d, yoinkRange.value, Math.cos((yoinkCone.value * Math.PI) / 180),
    )
    if (flora) {
      const anchor = new THREE.Vector3(flora.x, flora.y, flora.z)
      const field = this.look.field.create()
      field.position.copy(anchor)
      this.game.scene.add(field)
      const size = this.hooks.wrapSize()
      const dx = size > 0 ? wrapDelta(aim.o.x, anchor.x, size) : anchor.x - aim.o.x
      const dy = anchor.y - aim.o.y
      const dz = size > 0 ? wrapDelta(aim.o.z, anchor.z, size) : anchor.z - aim.o.z
      const dist = Math.max(4, Math.min(yoinkRange.value * 0.75, Math.hypot(dx, dy, dz)))
      this.floraCarry = {
        handle: flora.handle, since: this.game.time, local: flora.local, anchor, field, dist,
        holderVehicle: me, holderTeleportSeq: me.teleportSeq ?? 0,
      }
      this.stats.grabs++
      this.hooks.cue?.('yoinkGrab', anchor)
      return 'grab'
    }
    this.gust(aim.o, aim.d)
    return 'gust'
  }

  /** Release: fling what the local player carries where they aim. */
  release(): void {
    const fc = this.floraCarry
    if (fc) {
      const me = this.hooks.vehicleOf(this.hooks.self())
      const aim = me ? aimFrom(this.game, me.body, yoinkRange.value, 0.4, 2.4, 0, !this.hooks.control) : null
      if (aim && this.hooks.control) setSafeDirection(aim.d, this.hooks.control().direction)
      const d = aim?.d ?? this.defaultFlingDir.set(0, 0.3, -1).normalize()
      const invD = 1 / (d.length() || 1)
      const spd = yoinkFling.value * 0.9 * invD
      this.hooks.terrain?.()?.impulseFloraByBody?.(fc.handle, d.x * spd, d.y * spd, d.z * spd, fc.anchor.y)
      this.hooks.cue?.('yoinkFling', fc.anchor)
      this.endFloraCarry()
      this.stats.flings++
      this.readyAt = this.game.time + yoinkCooldown.value
      return
    }
    const to = this.holding
    if (to === null) return
    const me = this.hooks.vehicleOf(this.hooks.self())
    const aim = me ? aimFrom(this.game, me.body, yoinkRange.value, 0.4, 2.4, 0, !this.hooks.control) : null
    if (aim && this.hooks.control) setSafeDirection(aim.d, this.hooks.control().direction)
    const d = aim?.d ?? this.defaultFlingDir.set(0, 0.3, -1).normalize()
    const invD = 1 / (d.length() || 1)
    const speed = yoinkFling.value * invD
    const v: V3 = [d.x * speed, d.y * speed, d.z * speed]
    this.endCarry(to)
    this.applyFling(to, v, true)
    this.hooks.send?.({ s: 'fling', to, v })
    this.stats.flings++
    this.readyAt = this.game.time + yoinkCooldown.value
    const tv = this.hooks.vehicleOf(to)
    if (tv) this.hooks.cue?.('yoinkFling', tv.object.position)
  }

  /** Put down what the local player carries, without a fling. */
  drop(): void {
    if (this.floraCarry) {
      this.endFloraCarry()
      this.stats.drops++
      this.readyAt = this.game.time + yoinkCooldown.value
      return
    }
    const to = this.holding
    if (to === null) return
    this.endCarry(to)
    this.hooks.send?.({ s: 'drop', to })
    this.stats.drops++
    this.readyAt = this.game.time + yoinkCooldown.value
  }

  /** Drop gently and clear the input edge when a controller is interrupted. */
  cancel(): void {
    this.drop()
    this.fireWas = false
    this.trigger.clear(); this.waiting = false
  }

  /**
   * Drop every carry, the player's and everyone else's, clear gust rings and held input.
   * For a world change, leaving the world or the room, or the vehicle being replaced. The
   * player's own carry is reported dropped so the room and the others end it too. No
   * cooldown: this is not a drop the player chose. Shared materials are kept (see warm.ts).
   */
  reset(): void {
    const mine = this.holding
    this.clearCarries()
    this.endFloraCarry()
    if (mine !== null) this.hooks.send?.({ s: 'drop', to: mine })
    const hadWaves = this.waves.length > 0
    for (const w of this.waves) {
      unregisterAcrossWater(w.mesh)
      this.game.scene.remove(w.mesh)
      w.busy = false
      this.look.edges.look.set(w.slot, null, 0)
    }
    this.waves.length = 0
    if (hadWaves) this.look.edges.look.commit()
    this.fireWas = false
    this.trigger.clear(); this.waiting = false
    this.readyAt = 0
  }

  /** Live carries and gust rings, for automated checks. */
  get count(): number {
    return this.carries.size + (this.floraCarry ? 1 : 0) + this.waves.length
  }

  /** Another player's Yoink, as relayed. */
  applyRemote(from: number, y: YoinkWire): void {
    if (!Number.isFinite(from) || !Number.isFinite(y.to)) return
    if (from === this.hooks.self()) {
      // The room ended our carry (too long, out of reach, or the load went away): stop
      // drawing the beam and holding on.
      if (y.s === 'drop' && this.carries.get(y.to)?.holder === from) {
        this.endCarry(y.to)
        this.readyAt = this.game.time + yoinkCooldown.value
      }
      return
    }
    if (y.s === 'grab') {
      if (!this.carries.has(y.to) && this.carries.size >= 32) {
        const oldest = this.carries.keys().next().value
        if (oldest !== undefined && oldest !== this.holding) this.endCarry(oldest)
      }
      this.grab(from, y.to)
    } else {
      const carried = this.carries.get(y.to)?.holder === from
      if (carried) this.endCarry(y.to)
      if (y.s === 'fling') this.applyFling(y.to, y.v, carried)
    }
  }

  /** A player left: end carries they made or were in. */
  forget(id: number): void {
    this.endCarry(id)
    for (const [to, c] of [...this.carries]) if (c.holder === id) this.endCarry(to)
  }

  private wasDrawing = true
  private readonly carryKeys: number[] = []
  private readonly offsetScratch = new THREE.Vector3()
  private readonly defaultFlingDir = new THREE.Vector3()
  private readonly lookScratch = new THREE.Vector3()
  private readonly gustDir: V3 = [0, 0, 0]
  private readonly carryPos: V3 = [0, 0, 0]
  private readonly carryVel: V3 = [0, 0, 0]
  private readonly loadPos: V3 = [0, 0, 0]
  private readonly loadVel: V3 = [0, 0, 0]
  private readonly holdOpts = { omega: OMEGA, zeta: ZETA, maxAccel: 0, gravity: 0 }
  private readonly impulseScratch = { x: 0, y: 0, z: 0 }
  private readonly angvelScratch = { x: 0, y: 0, z: 0 }

  private clearCarries(): void {
    if (!this.carries.size) return
    const keys = this.carryKeys
    keys.length = 0
    for (const to of this.carries.keys()) keys.push(to)
    for (let i = 0; i < keys.length; i++) this.endCarry(keys[i])
    keys.length = 0
  }

  fixedUpdate(dt: number): void {
    if (!yoinkAllowed.value) {
      this.clearCarries()
      this.endFloraCarry()
      this.fireWas = false
      return
    }
    this.controls()
    if (this.floraCarry) this.carryFlora(dt)
    if (this.carries.size) {
      const keys = this.carryKeys
      keys.length = 0
      for (const to of this.carries.keys()) keys.push(to)
      for (let i = 0; i < keys.length; i++) {
        const to = keys[i]
        const c = this.carries.get(to)
        if (c) this.carry(to, c, dt)
      }
      keys.length = 0
    }
  }

  update(dt: number): void {
    if (this.carries.size === 0 && !this.floraCarry && this.waves.length === 0) {
      if (this.wasDrawing) {
        this.wasDrawing = false
        this.look.edges.look.commit()
      }
      return
    }
    this.wasDrawing = true
    if (this.carries.size || this.floraCarry) {
      this.look.field.update(this.game.time)
      for (const [to, c] of this.carries) this.drawField(to, c)
      if (this.floraCarry) {
        const fc = this.floraCarry
        if (this.hooks.terrain?.()?.floraAnchorWorld?.(fc.handle, fc.local, fc.anchor)) {
          fc.field.position.copy(fc.anchor)
          fc.field.visible = true
        } else {
          fc.field.visible = false
        }
      }
    }
    if (this.waves.length) {
      const safeDt = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.25) : 0
      const dim = hotExposureDim(this.game.renderer.toneMappingExposure)
      const br = BEAM_RGB[0] * dim, bg = BEAM_RGB[1] * dim, bb = BEAM_RGB[2] * dim
      const puntScale = yoinkPuntRange.value * 0.35
      const invLife = 1 / GUST_LIFE
      const day = 1 - vehicleNightAmount(this.game.scene)
      for (let i = this.waves.length - 1; i >= 0; i--) {
        const w = this.waves[i]
        w.age += safeDt
        const k = w.age * invLife
        w.mesh.scale.setScalar(1 + k * puntScale)
        w.mat.opacity = 0.8 * Math.max(0, 1 - k)
        w.mat.color.setRGB(br, bg, bb)
        // Its dark edge by day, just outside the band (the ring is 0.6 to 1 of its radius; the edge
        // quad is drawn a tenth larger, so the band at 1.035 is 0.94 of it).
        if (k < 1 && day > 0.001) {
          w.mesh.updateMatrix()
          this.edgeMatrix.copy(w.mesh.matrix).multiply(EDGE_GROW)
          // By day only (the gust ring is never in your own headlight: it starts at your nose).
          this.look.edges.look.set(w.slot, this.edgeMatrix, (1 - k) * day, 1.035 / 1.1, 0.035 / 1.1)
        } else {
          this.look.edges.look.set(w.slot, null, 0, 1.035 / 1.1, 0.035 / 1.1)
        }
        if (k >= 1) {
          unregisterAcrossWater(w.mesh)
          this.game.scene.remove(w.mesh)
          w.busy = false
          this.waves.splice(i, 1)
        }
      }
      this.look.edges.look.commit()
    }
  }

  dispose(): void {
    this.unsubClear?.()
    this.clearCarries()
    this.endFloraCarry()
    const hadWaves = this.waves.length > 0
    for (const w of this.waves) {
      unregisterAcrossWater(w.mesh)
      this.game.scene.remove(w.mesh)
      w.busy = false
      this.look.edges.look.set(w.slot, null, 0)
    }
    this.waves.length = 0
    if (hadWaves) this.look.edges.look.commit()
    this.shared.release()
  }

  // ---------------------------------------------------------------------------------------

  private controls(): void {
    const control = this.hooks.control?.()
    if (control) {
      // A bot: press and release, as always.
      const fire = this.hooks.inHand() && control.fire
      const pressed = fire && !this.fireWas
      const released = !fire && this.fireWas
      this.fireWas = fire
      if (pressed) this.press()
      else if (released) this.release()
    } else {
      const inHand = this.hooks.inHand()
      const suspended = Boolean(this.game.input.suspended || this.game.input.typing)
      if (suspended) {
        if (this.holding !== null || this.floraCarry !== null || this.trigger.held || this.waiting) this.cancel()
        else this.trigger.step(false, inHand)
      } else {
        const { pressed, released } = this.trigger.step(this.game.input.state.fire, inHand)
        if (pressed || (this.waiting && this.trigger.held)) this.waiting = this.press() !== 'grab'
        else if (released) {
          this.waiting = false
          if (inHand) this.release()
          else this.drop()
        }
      }
    }
    const to = this.holding
    if (to !== null) {
      const limit = yoinkHoldTime.value
      const c = this.carries.get(to)!
      if (!this.hooks.vehicleOf(to)) this.endCarry(to)
      else if (limit > 0 && this.game.time - c.since > limit) this.drop()
    }
  }

  /** The vehicle best inside the cone: smallest angle, then nearest. */
  private pick(o: THREE.Vector3, d: THREE.Vector3, range: number, coneDeg: number): number | null {
    const self = this.hooks.self()
    const cos = Math.cos((coneDeg * Math.PI) / 180)
    const rangeSq = range * range, invRange = 1 / range
    const size = this.hooks.wrapSize()
    const ids = this.hooks.vehicleIds()
    let best: number | null = null
    let bestScore = Infinity
    for (let i = 0; i < ids.length; i++) {
      const id = ids[i]
      if (id === self || this.hooks.heldElsewhere?.(id)) continue
      const to = this.offset(o, id, size)
      if (!to) continue
      const distSq = to.lengthSq()
      if (distSq < 0.25 || distSq > rangeSq) continue
      const dist = Math.sqrt(distSq)
      const c = to.dot(d) / dist
      if (c < cos) continue
      const score = (1 - c) * 50 + dist * invRange
      if (score < bestScore) { bestScore = score; best = id }
    }
    return best
  }

  /** Vector from `from` to vehicle `id`, the short way round the wrap. */
  private offset(from: THREE.Vector3, id: number, size = this.hooks.wrapSize()): THREE.Vector3 | null {
    const v = this.hooks.vehicleOf(id)
    if (!v || (typeof v.body.isValid === 'function' && !v.body.isValid())) return null
    const p = v.body.translation()
    if (!Number.isFinite(p.x + p.y + p.z)) return null
    return size > 0
      ? this.offsetScratch.set(wrapDelta(from.x, p.x, size), p.y - from.y, wrapDelta(from.z, p.z, size))
      : this.offsetScratch.set(p.x - from.x, p.y - from.y, p.z - from.z)
  }

  private gust(o: THREE.Vector3, d: THREE.Vector3): void {
    this.stats.gusts++
    this.readyAt = this.game.time + yoinkCooldown.value
    this.hooks.cue?.('yoinkGust', o)
    this.addWave(o, d)
    const self = this.hooks.self()
    const cos = Math.cos((Math.min(80, yoinkCone.value * GUST_CONE_SCALE) * Math.PI) / 180)
    const puntRange = yoinkPuntRange.value, puntRangeSq = puntRange * puntRange
    const puntStrength = yoinkPunt.value
    this.hooks.terrain?.()?.gustFlora?.(o, d, puntRange, cos, puntStrength)
    const size = this.hooks.wrapSize()
    const ids = this.hooks.vehicleIds()
    for (let i = 0; i < ids.length; i++) {
      const id = ids[i]
      if (id === self) continue
      const to = this.offset(o, id, size)
      if (!to) continue
      const distSq = to.lengthSq()
      if (distSq < 0.01 || distSq >= puntRangeSq) continue
      const dist = Math.sqrt(distSq), invDist = 1 / dist
      if (to.dot(d) * invDist < cos) continue
      this.gustDir[0] = to.x * invDist; this.gustDir[1] = to.y * invDist; this.gustDir[2] = to.z * invDist
      const push = gustPush(this.gustDir, dist, puntRange, puntStrength)
      if (!push) continue
      this.stats.gusted++
      this.applyFling(id, push)
      this.hooks.send?.({ s: 'fling', to: id, v: round3(push) })
    }
  }

  /**
   * A velocity change for a vehicle, applied only where that vehicle is simulated, and never
   * more than this room's sliders allow: the room bounds it too, but the pushed player's own
   * client is the last line of defence and does not trust the sender.
   */
  private applyFling(id: number, v: readonly number[], carried = false): void {
    if (!this.hooks.owns(id)) return
    const body = this.hooks.vehicleOf(id)?.body
    if (!body) return
    if (typeof body.isValid === 'function' && !body.isValid()) return
    if (typeof body.isKinematic === 'function' && body.isKinematic()) return
    const most = flingLimit()
    const nSq = v[0] * v[0] + v[1] * v[1] + v[2] * v[2]
    if (!Number.isFinite(nSq)) return
    const k = nSq > most * most ? most / Math.sqrt(nSq) : 1
    if (carried) {
      this.impulseScratch.x = v[0] * k; this.impulseScratch.y = v[1] * k; this.impulseScratch.z = v[2] * k
      body.setLinvel(this.impulseScratch, true)
      return
    }
    const rawMass = body.mass()
    if (!Number.isFinite(rawMass) || !(rawMass > 0)) return
    const m = rawMass * k
    this.impulseScratch.x = v[0] * m; this.impulseScratch.y = v[1] * m; this.impulseScratch.z = v[2] * m
    if (Number.isFinite(this.impulseScratch.x + this.impulseScratch.y + this.impulseScratch.z)) {
      body.applyImpulse(this.impulseScratch, true)
    }
  }

  private grab(holder: number, to: number): void {
    if (to === holder) return
    this.endCarry(to)
    const field = this.look.field.create()
    this.game.scene.add(field)
    const holderVehicle = this.hooks.vehicleOf(holder)
    const loadVehicle = this.hooks.vehicleOf(to)
    this.carries.set(to, {
      holder, since: this.game.time, field,
      holderVehicle, holderTeleportSeq: holderVehicle?.teleportSeq ?? 0,
      loadVehicle, loadTeleportSeq: loadVehicle?.teleportSeq ?? 0,
    })
  }

  private carryTeleported(c: Carry, holder: YoinkVehicle, load: YoinkVehicle): boolean {
    if (c.holderVehicle !== holder) {
      c.holderVehicle = holder
      c.holderTeleportSeq = holder.teleportSeq ?? 0
    } else if ((holder.teleportSeq ?? 0) !== c.holderTeleportSeq) {
      return true
    }
    if (c.loadVehicle !== load) {
      c.loadVehicle = load
      c.loadTeleportSeq = load.teleportSeq ?? 0
    } else if ((load.teleportSeq ?? 0) !== c.loadTeleportSeq) {
      return true
    }
    return false
  }

  private endCarry(to: number): void {
    const c = this.carries.get(to)
    if (!c) return
    this.look.field.releaseField(c.field)
    this.carries.delete(to)
  }

  private endFloraCarry(): void {
    const fc = this.floraCarry
    if (!fc) return
    this.look.field.releaseField(fc.field)
    this.floraCarry = null
  }

  /** Pull a grabbed mushroom or shrub toward the player's live aim point so it bends and wobbles. */
  private carryFlora(dt: number): void {
    const fc = this.floraCarry
    if (!fc) return
    const me = this.hooks.vehicleOf(this.hooks.self())
    const terrain = this.hooks.terrain?.()
    if (!me || !terrain || !terrain.floraAnchorWorld?.(fc.handle, fc.local, fc.anchor)) {
      this.endFloraCarry()
      return
    }
    if (fc.holderVehicle !== me) {
      fc.holderVehicle = me
      fc.holderTeleportSeq = me.teleportSeq ?? 0
    } else if ((me.teleportSeq ?? 0) !== fc.holderTeleportSeq) {
      this.drop()
      return
    }
    const limit = yoinkHoldTime.value
    if (limit > 0 && this.game.time - fc.since > limit) {
      this.drop()
      return
    }
    const aim = aimFrom(this.game, me.body, yoinkRange.value, 0.4, 2.4, 0, !this.hooks.control)
    const control = this.hooks.control?.()
    if (control) setSafeDirection(aim.d, control.direction)
    const size = this.hooks.wrapSize()
    const dxMe = size > 0 ? wrapDelta(aim.o.x, fc.anchor.x, size) : fc.anchor.x - aim.o.x
    const dyMe = fc.anchor.y - aim.o.y
    const dzMe = size > 0 ? wrapDelta(aim.o.z, fc.anchor.z, size) : fc.anchor.z - aim.o.z
    const maxDist = yoinkRange.value * 1.45
    if (dxMe * dxMe + dyMe * dyMe + dzMe * dzMe > maxDist * maxDist) {
      this.drop()
      return
    }
    const target = this.floraTargetScratch.copy(aim.o).addScaledVector(aim.d, fc.dist)
    const px = size > 0 ? wrapDelta(fc.anchor.x, target.x, size) : target.x - fc.anchor.x
    const py = target.y - fc.anchor.y
    const pz = size > 0 ? wrapDelta(fc.anchor.z, target.z, size) : target.z - fc.anchor.z
    // Blend pulling toward the live aim point with pulling gently toward the player's carry spot.
    let pullX = px, pullY = py, pullZ = pz
    const pLen = Math.hypot(pullX, pullY, pullZ)
    if (pLen > 18) {
      const k = 18 / pLen
      pullX *= k; pullY *= k; pullZ *= k
    }
    // If aimed straight at the plant's own anchor, still give a live tug toward the player's nose.
    if (pLen < 0.8) {
      const towardLen = Math.max(1, Math.hypot(dxMe, dzMe))
      pullX = (-dxMe / towardLen) * 4.5
      pullZ = (-dzMe / towardLen) * 4.5
    }
    const gain = 16 * dt
    terrain.impulseFloraByBody?.(fc.handle, pullX * gain, pullY * gain, pullZ * gain, fc.anchor.y)
    this.stats.carried++
  }

  /** Where a holder carries things: ahead along its heading, and up. */
  private carryPoint(holder: YoinkVehicle, lag: number): void {
    const t = holder.body.translation()
    const lv = holder.body.linvel()
    const r = holder.body.rotation()
    // Forward (0, 0, -1) rotated by quaternion r, flattened onto XZ.
    let fx = -2 * (r.x * r.z + r.w * r.y)
    let fz = -(1 - 2 * (r.x * r.x + r.y * r.y))
    const fSq = fx * fx + fz * fz
    if (fSq < 1e-6) { fx = 0; fz = -1 }
    else { const invF = 1 / Math.sqrt(fSq); fx *= invF; fz *= invF }
    const k = Math.max(0, Math.min(0.5, lag))
    const ahead = yoinkHoldDistance.value
    this.carryPos[0] = t.x + lv.x * k + fx * ahead
    this.carryPos[1] = t.y + lv.y * k + yoinkHoldHeight.value
    this.carryPos[2] = t.z + lv.z * k + fz * ahead
    this.carryVel[0] = lv.x; this.carryVel[1] = lv.y; this.carryVel[2] = lv.z
  }

  private carry(to: number, c: Carry, dt: number): void {
    const holder = this.hooks.vehicleOf(c.holder)
    const load = this.hooks.vehicleOf(to)
    if (!holder || !load) {
      // A late-joining client can receive active carries on `welcome` before the initial
      // WireState frames spawn remote replicas (#2061). Wait for both replicas to appear while
      // still ending local carries, vanished previously-seen vehicles, or expired carries.
      if (c.holder === this.hooks.self() || (c.holderVehicle && !holder) || (c.loadVehicle && !load)) {
        this.endCarry(to)
      } else {
        const limit = yoinkHoldTime.value > 0 ? yoinkHoldTime.value + CARRY_SLACK : CARRY_MAX
        if (this.game.time - c.since > Math.min(limit, CARRY_MAX)) this.endCarry(to)
      }
      return
    }
    if (this.carryTeleported(c, holder, load)) {
      if (c.holder === this.hooks.self()) this.drop()
      else this.endCarry(to)
      return
    }
    if (!this.hooks.owns(to)) return
    if (typeof holder.body.isValid === 'function' && !holder.body.isValid()) return
    if (typeof load.body.isValid === 'function' && !load.body.isValid()) return
    if (typeof load.body.isKinematic === 'function' && load.body.isKinematic()) return
    if (!Number.isFinite(dt) || !(dt > 0)) return
    // Our own clock, beside the room's: a carry made by someone else ends after the time
    // limit plus a second, at 30 s whatever the limit, and as soon as we stop hearing from
    // the holder.
    if (c.holder !== this.hooks.self()) {
      const limit = yoinkHoldTime.value > 0 ? yoinkHoldTime.value + CARRY_SLACK : CARRY_MAX
      if (this.game.time - c.since > Math.min(limit, CARRY_MAX) || this.hooks.responding?.(c.holder) === false) {
        this.endCarry(to)
        return
      }
    }
    this.stats.carried++
    this.carryPoint(holder, this.hooks.lagOf(c.holder))
    const target = this.carryPos, tv = this.carryVel
    const lp = load.body.translation()
    const lv = load.body.linvel()
    if (!Number.isFinite(lp.x + lp.y + lp.z + lv.x + lv.y + lv.z)) return
    // The carry point, brought to the load's image of the wrapping world.
    const size = this.hooks.wrapSize()
    if (size > 0) { target[0] = lp.x + wrapDelta(lp.x, target[0], size); target[2] = lp.z + wrapDelta(lp.z, target[2], size) }
    this.loadPos[0] = lp.x; this.loadPos[1] = lp.y; this.loadPos[2] = lp.z
    this.loadVel[0] = lv.x; this.loadVel[1] = lv.y; this.loadVel[2] = lv.z
    this.holdOpts.maxAccel = yoinkGrip.value * EARTH_G
    this.holdOpts.gravity = Math.abs(this.game.world.gravity.y)
    const a = holdAccel(this.loadPos, this.loadVel, target, tv, this.holdOpts)
    const rawMass = load.body.mass()
    if (Number.isFinite(rawMass) && rawMass > 0) {
      const mdt = rawMass * dt
      this.impulseScratch.x = a[0] * mdt; this.impulseScratch.y = a[1] * mdt; this.impulseScratch.z = a[2] * mdt
      if (Number.isFinite(this.impulseScratch.x + this.impulseScratch.y + this.impulseScratch.z)) {
        load.body.applyImpulse(this.impulseScratch, true)
      }
    }
    const w = load.body.angvel()
    const k = Math.max(0, 1 - SPIN_DAMP * dt)
    this.angvelScratch.x = (Number.isFinite(w.x) ? w.x : 0) * k
    this.angvelScratch.y = (Number.isFinite(w.y) ? w.y : 0) * k
    this.angvelScratch.z = (Number.isFinite(w.z) ? w.z : 0) * k
    load.body.setAngvel(this.angvelScratch, true)
  }

  private drawField(to: number, c: Carry): void {
    const load = this.hooks.vehicleOf(to)
    if (!load) { c.field.visible = false; return }
    // Use the rendered vehicle's image of the wrapping world, so the field stays on it.
    c.field.position.copy(load.object.position)
    c.field.position.y -= 0.3
    c.field.visible = true
  }

  /** A gust's look (its ring and edge) with no push, for the in-game performance check. */
  showGust(o: THREE.Vector3, d: THREE.Vector3): void { this.addWave(o, d) }

  private addWave(o: THREE.Vector3, d: THREE.Vector3): void {
    const w = this.look.takeWave()
    if (!w) return
    w.mesh.position.copy(o).addScaledVector(d, 2)
    this.lookScratch.copy(w.mesh.position).add(d)
    w.mesh.lookAt(this.lookScratch)
    w.mesh.scale.setScalar(1)
    w.mat.opacity = 0.8
    registerAcrossWater(w.mesh, 'auto')
    this.game.scene.add(w.mesh)
    this.waves.push(w)
  }
}

/**
 * The fastest velocity change a fling or gust may give, m/s: the room's bound
 * (server/room.ts onYoink) with the most generous allowance for the sender's own speed.
 */
export function flingLimit(): number {
  return Math.max(yoinkFling.value, yoinkPunt.value * 1.3) * 1.25 + OWN_SPEED + 5
}

function setSafeDirection(out: THREE.Vector3, dir: readonly [number, number, number]): void {
  const dx = dir[0], dy = dir[1], dz = dir[2]
  const lenSq = dx * dx + dy * dy + dz * dz
  if (Number.isFinite(lenSq) && lenSq > 1e-8) {
    const inv = 1 / Math.sqrt(lenSq)
    out.set(dx * inv, dy * inv, dz * inv)
  }
}

function round3(v: readonly number[]): V3 {
  return [Math.round(v[0] * 100) / 100, Math.round(v[1] * 100) / 100, Math.round(v[2] * 100) / 100]
}
