/**
 * Rey's Yeti face-to-face greeting (#1672) and warm Yeti campfire circle participation (#1673).
 *
 * Strictly self-contained inside `src/vehicles/rey/`: reads nearby Yetis through the neutral
 * `wildlifeRegistry` and discovers the outdoor Yeti hearth read-only from the live scene graph
 * (`name === 'Yeti camp'`). Zero per-frame heap allocations.
 */
import * as T from 'three/webgpu'
import { wrapDelta } from '../../../shared/wrap'
import { forEachWildlifeNear } from '../../world/wildlifeRegistry'
import { camps, deliveries, greeter, NpcContact, partnerAt, type ContactPartner, type HearthDelivery } from '../../world/npcContact'
import type { WaterWheel } from '../Vehicle'
import { wildlifeFaceY } from './attention'

const YETI_ID = 'glacial-yeti'
const MAX_YETIS = 16
const HEARTH_RING_INNER = 2.25
const HEARTH_SEAT_RADIUS = 2.95
const HEARTH_AUTO_MAX_DIST = 6.2
const YETI_GREET_RANGE = 9.5
const YETI_GREET_STANDOFF = 2.35
const YETI_MIN_CLEARANCE = 1.75
const YETI_AVOID_RADIUS = 1.15
const GREET_WALK_SPEED = 1.65
const HEARTH_WALK_SPEED = 1.72
const YAW_GAIN = 4.2
const MAX_YAW_RATE = 3.4

export type ReySocialMode = 'none' | 'greet-walk' | 'greet-face' | 'hearth-walk' | 'hearth-sit'

export type ReyGreetingCue = (ReyHearthSpec | { hearth?: never }) & { skipHighFive?: boolean; partner?: ContactPartner }

export interface ReyHearthSpec {
  readonly hearth: Readonly<{ x: number; y: number; z: number }>
  readonly approach: Readonly<{ x: number; z: number }>
  /** Optional reserved place in radians from the camp approach, toward camp right. */
  readonly seatAngle?: number
}

export interface ReySocialControl {
  /** True when ReySocial is actively steering Rey's on-foot walk or facing. */
  active: boolean
  /** True when ReySocial is translating Rey on foot (should bypass standHold). */
  moving: boolean
  /** Desired world-space horizontal velocity (m/s). */
  velX: number
  velZ: number
  /** Desired yaw angular velocity (rad/s). */
  yawRate: number
  /** Smooth 0..1 warm campfire hand-warming pose blend (#1673). */
  hearthBlend: number
  /** Smooth 0..1 face-to-face Yeti greeting gesture blend (#1672). */
  greetWeight: number
  /** Monotonic clock for hearth warming sway & greeting wave rhythm. */
  socialClock: number
  /** Rider-frame look bearing when social mode overrides eye/head target. */
  useLook: boolean
  readonly look: { right: number; up: number }
}

export interface ReySocialSnapshot {
  readonly mode: ReySocialMode
  readonly hearthBlend: number
  readonly greetWeight: number
  readonly cushion: HearthDelivery['stage'] | 'none'
  readonly contactSeconds: number
  readonly clapped: boolean
  readonly hug: number
  readonly lift: number
  readonly hasHearth: boolean
  readonly hasTargetYeti: boolean
  readonly targetYetiDist: number
  readonly facingErrorRad: number
  readonly hearthPoint: Readonly<{ x: number; y: number; z: number }> | null
  readonly seatPoint: Readonly<{ x: number; y: number; z: number }> | null
}

interface YetiSlot {
  x: number
  y: number
  z: number
  faceY: number
  radius: number
  dist2: number
}

function wrapAngle(a: number): number {
  return Math.atan2(Math.sin(a), Math.cos(a))
}

function deltaAxis(from: number, to: number, wrap: number): number {
  return wrap > 0 ? wrapDelta(from, to, wrap) : to - from
}

// Intersect the open interior, allowing travel along the padded edges.
function crosses(x: number, z: number, u: number, v: number, w: number, l: number) {
  const dx = u - x, dz = v - z
  if (!dx && Math.abs(x) >= w || !dz && Math.abs(z) >= l) return false
  const ax = dx ? (-w - x) / dx : -Infinity, bx = dx ? (w - x) / dx : Infinity
  const az = dz ? (-l - z) / dz : -Infinity, bz = dz ? (l - z) / dz : Infinity
  return Math.max(0, Math.min(ax, bx), Math.min(az, bz)) < Math.min(1, Math.max(ax, bx), Math.max(az, bz))
}

/** Route via the shortest visible corner or pair of adjacent corners. The
 * extra margin absorbs the walk controller's lag when rounding a tire. */
export function aroundOmega(truck: T.Object3D, wheels: readonly WaterWheel[], rx: number, rz: number,
  tx: number, tz: number, wrap: number, out: T.Vector2): boolean {
  let w = 1, l = 2.73
  for (const wheel of wheels) {
    w = Math.max(w, Math.abs(wheel.x) + wheel.width / 2)
    l = Math.max(l, Math.abs(wheel.z) + (wheel.length ? wheel.length / 2 : wheel.radius))
  }
  w += .5
  l += .68
  const q = truck.quaternion
  const yaw = Math.atan2(2 * (q.x * q.z + q.w * q.y), 1 - 2 * (q.x * q.x + q.y * q.y))
  const c = Math.cos(yaw), s = Math.sin(yaw)
  const dx = deltaAxis(truck.position.x, rx, wrap), dz = deltaAxis(truck.position.z, rz, wrap)
  const x = dx * c - dz * s, z = dx * s + dz * c
  const u = x + (tx - rx) * c - (tz - rz) * s, v = z + (tx - rx) * s + (tz - rz) * c
  if (!crosses(x, z, u, v, w, l)) return false
  let best = Infinity, mx = 0, mz = 0
  if (Math.abs(x) < w && Math.abs(z) < l) {
    // A wide build can leave the authored door step inside the margin.
    if (w - Math.abs(x) < l - Math.abs(z)) mx = Math.sign(x) || -1
    else mz = Math.sign(z) || 1
  } else {
    for (let i = 0; i < 4; ++i) {
      const a = (i & 1 ? 1 : -1) * (w + .27), b = (i & 2 ? 1 : -1) * (l + .27)
      if (crosses(x, z, a, b, w, l)) continue
      const first = Math.hypot(a - x, b - z)
      let cost = first + Math.hypot(u - a, v - b)
      if (crosses(a, b, u, v, w, l)) {
        const across = crosses(-a, b, u, v, w, l) ? Infinity : 2 * Math.abs(a) + Math.hypot(u + a, v - b)
        const along = crosses(a, -b, u, v, w, l) ? Infinity : 2 * Math.abs(b) + Math.hypot(u - a, v + b)
        cost = first + Math.min(across, along)
      }
      if (cost < best) { best = cost; mx = a - x; mz = b - z }
    }
  }
  out.set(mx * c + mz * s, -mx * s + mz * c).normalize()
  return true
}

/**
 * Coordinates smooth walk-up Yeti greeting and warm campfire circle integration without teleports.
 * Player input always cancels social autonomy immediately on the same tick.
 */
export class ReySocial {
  mode: ReySocialMode = 'none'
  private readonly yetis: YetiSlot[] = Array.from({ length: MAX_YETIS }, () => ({
    x: 0, y: 0, z: 0, faceY: 0, radius: 0.6, dist2: Infinity,
  }))
  private yetiCount = 0
  private scanWait = 0
  private idleSeconds = 0
  private readonly contact = new NpcContact()
  private readonly detour = new T.Vector2()
  private truck?: T.Object3D
  private greetedPalm = false
  private skipHighFive = false
  private invited?: ContactPartner
  private greetClock = 0
  private greetFaceClock = 0
  private hearthClock = 0
  private greetedThisIdle = false
  private postTransferGrace = 0
  private explicitCommand = false
  private explicitHearth: ReyHearthSpec | null = null
  private cachedCamp: T.Object3D | null = null
  private campSearchWait = 0
  private hasHearth = false
  private readonly hearthPos = new T.Vector3()
  private readonly hearthApproach = new T.Vector2(0, 1)
  private readonly seatPos = new T.Vector3()
  private readonly delivery: HearthDelivery = { seat: this.seatPos, stage: 'requested' }
  private deliveryScene?: T.Object3D
  private wait = 0

  get cushion() {
    return this.deliveryScene && camps.has(this.deliveryScene) &&
      (this.delivery.stage === 'clear' || this.delivery.stage === 'unavailable') ? this.seatPos : undefined
  }

  private releaseSeat() {
    if (this.deliveryScene) deliveries.delete(this.deliveryScene)
    this.deliveryScene = undefined
    this.wait = 0
  }
  private hasSeat = false
  private readonly targetYetiPos = new T.Vector3()
  private readonly targetYetiFace = new T.Vector3()
  private hasTargetYeti = false
  private targetYetiDist = Infinity
  private facingErrorRad = 0
  private readonly secondaryYetiFace = new T.Vector3()
  private hasSecondaryYeti = false

  // Scratch vectors (zero per-frame allocations)
  private readonly scratchDir = new T.Vector3()
  private readonly invQuat = new T.Quaternion()
  private scanRefX = 0
  private scanRefZ = 0
  private scanWrap = 0

  readonly control: ReySocialControl = {
    active: false,
    moving: false,
    velX: 0,
    velZ: 0,
    yawRate: 0,
    hearthBlend: 0,
    greetWeight: 0,
    socialClock: 0,
    useLook: false,
    look: { right: 0, up: 0 },
  }

  private readonly visitYeti = (
    x: number, y: number, z: number, radius: number,
    _buffer?: number, id?: string,
  ): void => {
    if (id !== YETI_ID || !Number.isFinite(x + y + z)) return
    const dx = deltaAxis(this.scanRefX, x, this.scanWrap)
    const dz = deltaAxis(this.scanRefZ, z, this.scanWrap)
    const d2 = dx * dx + dz * dz
    const faceY = wildlifeFaceY(y, radius, id)
    if (this.yetiCount < MAX_YETIS) {
      const slot = this.yetis[this.yetiCount++]
      slot.x = this.scanRefX + dx
      slot.y = y
      slot.z = this.scanRefZ + dz
      slot.faceY = faceY
      slot.radius = radius > 0 ? radius : 0.6
      slot.dist2 = d2
      return
    }
    // Replace farthest slot if closer.
    let worstIdx = 0
    let worstD2 = this.yetis[0].dist2
    for (let i = 1; i < MAX_YETIS; i++) {
      if (this.yetis[i].dist2 > worstD2) {
        worstD2 = this.yetis[i].dist2
        worstIdx = i
      }
    }
    if (d2 < worstD2) {
      const slot = this.yetis[worstIdx]
      slot.x = this.scanRefX + dx
      slot.y = y
      slot.z = this.scanRefZ + dz
      slot.faceY = faceY
      slot.radius = radius > 0 ? radius : 0.6
      slot.dist2 = d2
    }
  }

  /** Notify that Rey just finished stepping out of Omega so greeting responds promptly if Yetis are near. */
  noteExitTransfer(): void {
    this.postTransferGrace = 1.6
    this.greetedThisIdle = false
    this.scanWait = 0
  }

  /** Explicitly start a smooth walk-up face-to-face greeting toward nearby Yeti(s) (#1672). */
  startGreeting(cue?: ReyGreetingCue): void {
    this.releaseSeat()
    this.contact.end()
    this.greetedPalm = false
    this.skipHighFive = !!cue?.skipHighFive
    this.invited = cue?.partner
    if (cue?.hearth) this.explicitHearth = cue
    this.explicitCommand = true
    this.mode = 'greet-walk'
    this.greetClock = 0
    this.greetFaceClock = 0
    this.scanWait = 0
  }

  /** Explicitly walk Rey smoothly into an open seat inside the Yeti campfire circle (#1673). */
  startHearth(hearthOverride?: ReyHearthSpec): void {
    this.invited = undefined
    this.releaseSeat()
    this.contact.end()
    if (hearthOverride) this.explicitHearth = hearthOverride
    this.explicitCommand = true
    this.mode = 'hearth-walk'
    this.hasSeat = false
    this.hearthClock = 0
    this.scanWait = 0
  }

  /** Smoothly leave greeting or hearth mode and return to normal idle/walking. */
  leave(): void {
    this.invited = undefined
    this.releaseSeat()
    this.contact.end()
    this.greetedPalm = false
    this.truck = undefined
    this.mode = 'none'
    this.explicitCommand = false
    this.hasSeat = false
    this.control.active = false
    this.control.moving = false
    this.control.velX = 0
    this.control.velZ = 0
    this.control.yawRate = 0
    this.control.useLook = false
  }

  /** Shift cached world-space targets when the terrain wraps across a tile seam. */
  shiftBy(dx: number, dz: number): void {
    if (this.hasHearth) {
      this.hearthPos.x += dx
      this.hearthPos.z += dz
    }
    if (this.hasSeat) {
      this.seatPos.x += dx
      this.seatPos.z += dz
    }
    if (this.hasTargetYeti) {
      this.targetYetiPos.x += dx
      this.targetYetiPos.z += dz
      this.targetYetiFace.x += dx
      this.targetYetiFace.z += dz
    }
    if (this.hasSecondaryYeti) {
      this.secondaryYetiFace.x += dx
      this.secondaryYetiFace.z += dz
    }
  }

  /** Reset on teleport/world rebuild. */
  reset(): void {
    this.leave()
    this.control.hearthBlend = 0
    this.control.greetWeight = 0
    this.idleSeconds = 0
    this.greetClock = 0
    this.greetFaceClock = 0
    this.hearthClock = 0
    this.greetedThisIdle = false
    this.postTransferGrace = 0
    this.cachedCamp = null
    this.hasHearth = false
    this.hasTargetYeti = false
    this.targetYetiDist = Infinity
    this.facingErrorRad = 0
    this.yetiCount = 0
    this.scanWait = 0
  }

  get snapshot(): ReySocialSnapshot {
    return {
      mode: this.mode,
      hearthBlend: this.control.hearthBlend,
      greetWeight: this.control.greetWeight,
      cushion: this.deliveryScene ? this.delivery.stage : 'none',
      contactSeconds: this.greetedPalm ? this.contact.contactSeconds : 0,
      clapped: this.greetedPalm && this.contact.clapped,
      hug: this.contact.hug,
      lift: this.contact.lift,
      hasHearth: this.hasHearth,
      hasTargetYeti: this.hasTargetYeti,
      targetYetiDist: this.targetYetiDist,
      facingErrorRad: this.facingErrorRad,
      hearthPoint: this.hasHearth ? { x: this.hearthPos.x, y: this.hearthPos.y, z: this.hearthPos.z } : null,
      seatPoint: this.hasSeat ? { x: this.seatPos.x, y: this.seatPos.y, z: this.seatPos.z } : null,
    }
  }

  /** Locate the outdoor Yeti hearth strictly read-only from the scene graph or test override. */
  private resolveHearth(
    dt: number,
    scene: T.Object3D | null,
    rx: number,
    rz: number,
    wrap: number,
  ): void {
    if (this.explicitHearth) {
      const { hearth, approach } = this.explicitHearth
      this.hearthPos.set(
        rx + deltaAxis(rx, hearth.x, wrap),
        hearth.y,
        rz + deltaAxis(rz, hearth.z, wrap),
      )
      const len = Math.hypot(approach.x, approach.z) || 1
      this.hearthApproach.set(approach.x / len, approach.z / len)
      this.hasHearth = true
      return
    }
    if (this.cachedCamp && (!scene || this.cachedCamp.parent !== scene || !this.cachedCamp.visible)) {
      this.cachedCamp = null
    }
    if (!this.cachedCamp && scene) {
      this.campSearchWait -= dt
      if (this.campSearchWait <= 0) {
        this.campSearchWait = 0.5
        for (let i = 0; i < scene.children.length; i++) {
          const child = scene.children[i]
          if (child.name === 'Yeti camp' && child.visible) {
            this.cachedCamp = child
            break
          }
        }
      }
    }
    if (!this.cachedCamp) {
      this.hasHearth = false
      return
    }
    const cp = this.cachedCamp.position
    if (!Number.isFinite(cp.x + cp.y + cp.z)) {
      this.hasHearth = false
      return
    }
    const dx = deltaAxis(rx, cp.x, wrap)
    const dz = deltaAxis(rz, cp.z, wrap)
    if (dx * dx + dz * dz > 36 * 36) {
      this.hasHearth = false
      return
    }
    this.hearthPos.set(rx + dx, cp.y, rz + dz)
    const rotY = this.cachedCamp.rotation.y
    this.hearthApproach.set(Math.sin(rotY), Math.cos(rotY))
    this.hasHearth = true
  }

  private scanNearbyYetis(rx: number, rz: number, wrap: number): void {
    this.yetiCount = 0
    this.scanRefX = rx
    this.scanRefZ = rz
    this.scanWrap = wrap
    forEachWildlifeNear(rx, rz, 18, this.visitYeti, wrap)
    // Pick nearest Yeti (and optional second Yeti for warm dual eye contact).
    let bestIdx = -1, bestD2 = Infinity
    let secondIdx = -1, secondD2 = Infinity
    for (let i = 0; i < this.yetiCount; i++) {
      const d2 = this.yetis[i].dist2
      if (d2 < bestD2) {
        secondIdx = bestIdx; secondD2 = bestD2
        bestIdx = i; bestD2 = d2
      } else if (d2 < secondD2) {
        secondIdx = i; secondD2 = d2
      }
    }
    if (bestIdx >= 0) {
      const y0 = this.yetis[bestIdx]
      this.targetYetiPos.set(y0.x, y0.y, y0.z)
      this.targetYetiFace.set(y0.x, y0.faceY, y0.z)
      this.targetYetiDist = Math.sqrt(bestD2)
      this.hasTargetYeti = true
    } else {
      this.hasTargetYeti = false
      this.targetYetiDist = Infinity
    }
    if (secondIdx >= 0 && secondD2 < 10 * 10) {
      const y1 = this.yetis[secondIdx]
      this.secondaryYetiFace.set(y1.x, y1.faceY, y1.z)
      this.hasSecondaryYeti = true
    } else {
      this.hasSecondaryYeti = false
    }
  }

  /** Choose the warmest open spot inside the Yeti campfire circle, right beside seated Yetis. */
  private pickHearthSeat(
    rx: number, rz: number,
    heightAt?: (x: number, z: number) => number,
    liquidHeightAt?: (x: number, z: number) => number,
  ): boolean {
    if (!this.hasHearth) return false
    const hx = this.hearthPos.x, hy = this.hearthPos.y, hz = this.hearthPos.z
    const ax = this.hearthApproach.x, az = this.hearthApproach.y
    // Evaluate 16 angles around the campfire ring, biasing warmly toward the open front arc
    // (between seats 8 & 9 at +/-45 deg) and right beside seated Yetis without overlapping any Yeti.
    const angles = [
      0, 0.28, -0.28, 0.52, -0.52, 0.78, -0.78, 1.05, -1.05,
      1.35, -1.35, 1.7, -1.7, 2.1, -2.1, Math.PI,
    ]
    let bestScore = Infinity
    let bestX = hx + ax * HEARTH_SEAT_RADIUS
    let bestY = hy
    let bestZ = hz + az * HEARTH_SEAT_RADIUS
    let found = false

    const reserved = this.explicitCommand ? this.explicitHearth?.seatAngle : undefined
    for (let k = Number.isFinite(reserved) ? -1 : 0; k < angles.length; k++) {
      const theta = k < 0 ? reserved! : angles[k]
      const ct = Math.cos(theta), st = Math.sin(theta)
      // Camp frame: approach is forward (+Z in camp), (az, -ax) is right (+X in camp).
      const dirX = ax * ct + az * st
      const dirZ = az * ct - ax * st
      for (const radius of [HEARTH_SEAT_RADIUS, HEARTH_SEAT_RADIUS + 0.35]) {
        const cx = hx + dirX * radius
        const cz = hz + dirZ * radius
        const groundY = heightAt ? heightAt(cx, cz) : hy
        if (!Number.isFinite(groundY) || Math.abs(groundY - hy) > 0.65) continue
        const liq = liquidHeightAt ? liquidHeightAt(cx, cz) : -Infinity
        if (Number.isFinite(liq) && liq > groundY + 0.02) continue

        // Check clearance against every live Yeti in the camp.
        let minYetiDist = Infinity
        let blocked = false
        for (let i = 0; i < this.yetiCount; i++) {
          const y = this.yetis[i]
          const d = Math.hypot(cx - y.x, cz - y.z)
          // The greeters move aside for a reserved seat. Exclude actual
          // occupants but don't let a passing shield change the cue.
          if (d < (k < 0 ? YETI_MIN_CLEARANCE : Math.max(YETI_MIN_CLEARANCE, y.radius + 1.05))) {
            blocked = true
            break
          }
          if (d < minYetiDist) minYetiDist = d
        }
        if (blocked) continue
        if (k < 0) {
          this.seatPos.set(cx, groundY, cz)
          this.hasSeat = true
          return true
        }

        // Prefer cozy adjacency right beside a seated Yeti (1.9..2.9 m), front-arc framing,
        // and short walking distance from Rey's current spot.
        const distFromRey = Math.hypot(cx - rx, cz - rz)
        const arcPenalty = Math.abs(theta) * 1.15
        const neighborPenalty = minYetiDist < Infinity ? Math.abs(minYetiDist - 2.3) * 0.85 : 0
        const radiusPenalty = (radius - HEARTH_SEAT_RADIUS) * 1.4
        const score = arcPenalty + neighborPenalty + distFromRey * 0.28 + radiusPenalty
        if (score < bestScore) {
          bestScore = score
          bestX = cx
          bestY = groundY
          bestZ = cz
          found = true
        }
      }
    }

    if (!found) {
      // Fallback safely on the front approach rim outside the hearth stones.
      bestX = hx + ax * (HEARTH_SEAT_RADIUS + 0.2)
      bestZ = hz + az * (HEARTH_SEAT_RADIUS + 0.2)
      bestY = heightAt ? heightAt(bestX, bestZ) : hy
    }
    this.seatPos.set(bestX, Number.isFinite(bestY) ? bestY : hy, bestZ)
    this.hasSeat = true
    return true
  }

  /** Compute rider-frame look bearing `(right, up)` from Rey's eye toward a world-space point. */
  private writeLookToward(
    targetX: number, targetY: number, targetZ: number,
    rx: number, ry: number, rz: number,
    quat: T.Quaternion,
  ): void {
    this.invQuat.copy(quat).invert()
    this.scratchDir.set(targetX - rx, targetY - (ry + 0.83), targetZ - rz).applyQuaternion(this.invQuat)
    this.control.look.right = Math.atan2(this.scratchDir.x, -this.scratchDir.z)
    this.control.look.up = Math.atan2(this.scratchDir.y, Math.hypot(this.scratchDir.x, this.scratchDir.z))
    this.control.useLook = true
  }

  /**
   * Advance Rey's social greeting / hearth circle state machine once per physics/update step.
   * Returns `this.control` (zero allocations).
   */
  step(
    dt: number,
    eligible: boolean,
    playerBusy: boolean,
    rx: number, ry: number, rz: number,
    fx: number, fz: number,
    quat: T.Quaternion,
    scene: T.Object3D | null,
    wrap: number,
    heightAt?: (x: number, z: number) => number,
    liquidHeightAt?: (x: number, z: number) => number,
  ): Readonly<ReySocialControl> {
    const safeDt = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.1) : 0
    const c = this.control
    c.active = false
    c.moving = false
    c.velX = 0
    c.velZ = 0
    c.yawRate = 0
    c.useLook = false

    if (this.postTransferGrace > 0) this.postTransferGrace = Math.max(0, this.postTransferGrace - safeDt)

    // Any manual player input or ineligible state (hoverboard, zorb, airborne, climbing, liquid) cancels cleanly.
    if (!eligible || playerBusy) {
      this.invited = undefined
      this.releaseSeat()
      this.contact.end()
      this.greetedPalm = false
      if (playerBusy) {
        this.leave()
        this.greetedThisIdle = false
        this.idleSeconds = 0
      } else {
        this.mode = 'none'
      }
      const decay = Math.exp(-9 * safeDt)
      c.hearthBlend *= decay
      c.greetWeight *= decay
      if (c.hearthBlend < 0.002) c.hearthBlend = 0
      if (c.greetWeight < 0.002) c.greetWeight = 0
      this.facingErrorRad = 0
      return c
    }

    this.idleSeconds += safeDt
    this.resolveHearth(safeDt, scene, rx, rz, wrap)
    this.scanWait -= safeDt
    if (this.scanWait <= 0) {
      this.scanWait = this.mode === 'none' ? 0.2 : 0.08
      this.scanNearbyYetis(rx, rz, wrap)
    }

    const hearthDist = this.hasHearth
      ? Math.hypot(rx - this.hearthPos.x, rz - this.hearthPos.z)
      : Infinity

    const player = scene?.userData.playerVehicleCache?.active
    if (this.invited && (!this.invited.root.visible || !this.invited.root.parent?.visible)) this.leave()
    const host = this.contact.partner ?? this.invited ?? greeter(scene, rx, rz)
    if (host) {
      const pos = host.root.position
      this.targetYetiPos.copy(pos)
      this.targetYetiFace.copy(pos).y += 2.24 * host.root.scale.x
      this.targetYetiDist = Math.hypot(pos.x - rx, pos.z - rz)
      this.hasTargetYeti = true
    }
    // Natural in-world auto-triggers when player is idle on foot near Yetis or the Yeti hearth.
    if (this.mode === 'none') {
      const greetDelay = this.postTransferGrace > 0 ? 0.16 : 0.45
      if (!this.greetedThisIdle && this.hasTargetYeti && this.targetYetiDist <= YETI_GREET_RANGE && this.idleSeconds >= greetDelay) {
        // If standing right inside the campfire ring itself (< 4.6 m from hearth) after idle, prefer joining the hearth!
        if (this.hasHearth && hearthDist <= 4.6 && this.idleSeconds >= 1.5) {
          this.mode = 'hearth-walk'
          this.hasSeat = false
          this.hearthClock = 0
        } else {
          this.mode = 'greet-walk'
          this.skipHighFive = false
          this.greetClock = 0
        }
      } else if (this.hasHearth && hearthDist >= HEARTH_RING_INNER - 0.3 && hearthDist <= HEARTH_AUTO_MAX_DIST && this.idleSeconds >= 1.8) {
        this.mode = 'hearth-walk'
        this.hasSeat = false
        this.hearthClock = 0
      }
    }

    // --- Mode 1: Walk-Up & Face-to-Face Yeti Greeting (#1672) ---
    if (this.mode === 'greet-walk' || this.mode === 'greet-face') {
      if (!this.hasTargetYeti || (!this.explicitCommand && this.targetYetiDist > 13)) {
        this.leave()
      } else {
        this.greetClock += safeDt
        this.greetedThisIdle = true
        const yx = this.targetYetiPos.x, yz = this.targetYetiPos.z
        const toYetiX = yx - rx, toYetiZ = yz - rz
        const dist = Math.hypot(toYetiX, toYetiZ)
        const dirX = dist > 1e-4 ? toYetiX / dist : fx
        const dirZ = dist > 1e-4 ? toYetiZ / dist : fz

        // Leave a full wave's distance for distant wildlife marks without a rig.
        const partner = host ?? partnerAt(scene, this.targetYetiPos)
        this.contact.approach(player?.rig?.object, partner)
        const standoff = partner ? Math.max(.69, .32 + partner.reach * .78) : YETI_GREET_STANDOFF
        const goalDist = Math.max(0, dist - standoff)
        // Come round into view instead of asking a planted Yeti to twist
        // all the way backwards. The resident faces local +X.
        const bearing = partner ? wrapAngle(Math.atan2(dirZ, -dirX) - partner.root.rotation.y) : 0
        const circle = partner && Math.abs(bearing) > .55 && dist < standoff + .55
        let wantSpeed = 0
        let moveX = dirX, moveZ = dirZ
        if (this.mode === 'greet-walk') {
          if (host?.welcome === 'walking' && this.greetClock < 16) {
            // Give the walker time to plant both feet before closing the gap.
            wantSpeed = 0
          } else if (circle || goalDist > (partner ? .075 : .22)) {
            // Snow friction nearly cancels the old .45 m/s request. Keep
            // walking above the gait's idle speed until the contact stop.
            wantSpeed = Math.min(GREET_WALK_SPEED, Math.max(partner ? 1.16 : .45, goalDist * 1.15))
            if (circle) {
              const side = Math.sign(bearing)
              moveX = dirZ * side
              moveZ = -dirX * side
              wantSpeed = Math.min(GREET_WALK_SPEED, standoff * 1.25)
            }
            if (scene && player?.parkedSupport?.length) {
              if (this.truck?.parent !== scene) {
                // ParkedOmega copies the chassis collider first. Other drivers'
                // trucks can appear earlier in the scene than the one we left.
                this.scratchDir.copy(player.parkedSupport[0].translation())
                this.truck = undefined
                let nearest = Infinity
                for (const child of scene.children) {
                  if (!child.visible || child.userData.vehicleTouch?.().kind !== 'omega') continue
                  const d = child.position.distanceToSquared(this.scratchDir)
                  if (d < nearest) { nearest = d; this.truck = child }
                }
              }
              const truck = this.truck
              if (truck && aroundOmega(truck, truck.userData.vehicleTouch().wheels, rx, rz, yx, yz, wrap, this.detour)) {
                moveX = this.detour.x
                moveZ = this.detour.y
                if (!moveX && !moveZ) wantSpeed = 0
              }
            }
            // Keep safely outside the hearth fire ring while walking up.
            if (this.hasHearth) {
              const stepX = rx + moveX * 0.6, stepZ = rz + moveZ * 0.6
              const hdx = stepX - this.hearthPos.x, hdz = stepZ - this.hearthPos.z
              const hd = Math.hypot(hdx, hdz)
              if (hd < HEARTH_RING_INNER + 0.25 && hd > 1e-4) {
                // Slide tangentially around the fire stones.
                const side = (moveX * -hdz + moveZ * hdx) >= 0 ? 1 : -1
                moveX = (-hdz / hd) * side
                moveZ = (hdx / hd) * side
              }
            }
          } else {
            this.mode = 'greet-face'
            this.greetFaceClock = 0
          }
        } else if (!this.contact.partner && dist > standoff + (partner ? .3 : 1.15) && dist < 8.5) {
          // Follow a couple gentle steps if the welcoming Yeti shifts slightly.
          this.mode = 'greet-walk'
        } else {
          this.greetFaceClock += safeDt
        }

        // Rotate smoothly face-to-face directly onto the Yeti (body yaw + head/eyes).
        const lookX = this.mode === 'greet-walk' && wantSpeed > 0.2 ? moveX : dirX
        const lookZ = this.mode === 'greet-walk' && wantSpeed > 0.2 ? moveZ : dirZ
        const err = wrapAngle(Math.atan2(fx * lookZ - fz * lookX, fx * lookX + fz * lookZ))
        this.facingErrorRad = wrapAngle(Math.atan2(fx * dirZ - fz * dirX, fx * dirX + fz * dirZ))
        c.active = true
        c.moving = wantSpeed > 0.05
        c.velX = moveX * wantSpeed
        c.velZ = moveZ * wantSpeed
        c.yawRate = -T.MathUtils.clamp(err * YAW_GAIN, -MAX_YAW_RATE, MAX_YAW_RATE)

        // Warm wave & nod starts fresh upon arriving face-to-face with the Yeti!
        const facingReady = Math.abs(this.facingErrorRad) < 0.45 && this.mode === 'greet-face'
        if (facingReady && partner && !this.greetedPalm && player?.rig && dist <= 2.1) {
          this.contact.begin(player.rig.object, partner, this.skipHighFive)
          this.greetedPalm = true
        }
        if (this.contact.partner) {
          if (player?.rig) this.contact.step(safeDt, player.rig.rightArm.shoulder)
          else this.contact.end()
        }
        const waveWindow = this.greetFaceClock < 3.4 ? 1 : this.explicitCommand ? 0.45 : 0.25
        const targetGreet = facingReady ? waveWindow : 0
        c.greetWeight = T.MathUtils.lerp(c.greetWeight, targetGreet, 1 - Math.exp(-8 * safeDt))
        c.hearthBlend *= Math.exp(-8 * safeDt)
        c.socialClock = this.greetFaceClock

        // Warm eye-to-eye lock on the greeting Yeti's face, glancing warmly to a second welcoming Yeti every ~3.2 s.
        const glanceSecond = this.hasSecondaryYeti && ((this.greetClock % 5.2) > 3.2)
        const face = this.contact.partner && !this.skipHighFive && this.contact.elapsed > .26 && this.contact.elapsed < .67
          ? this.contact.meetPoint : glanceSecond ? this.secondaryYetiFace : this.targetYetiFace
        this.writeLookToward(face.x, face.y, face.z, rx, ry, rz, quat)

        // In natural gameplay, if Rey finishes greeting right by the hearth, invite him smoothly into the circle!
        if (!this.explicitCommand && !this.contact.partner && this.hasHearth &&
          hearthDist < (this.contact.clapped ? 15 : 7.2) && this.greetFaceClock > 4.2) {
          this.contact.end()
          this.mode = 'hearth-walk'
          this.hasSeat = false
          this.hearthClock = 0
        }
      }
    }

    // --- Mode 2: Integrated Campfire Circle Participation (#1673) ---
    if (this.mode === 'hearth-walk' || this.mode === 'hearth-sit') {
      if (!this.hasHearth) {
        this.leave()
      } else {
        if (!this.hasSeat) {
          this.pickHearthSeat(rx, rz, heightAt, liquidHeightAt)
        } else if (this.mode === 'hearth-walk' && !this.deliveryScene) {
          // If a returning Yeti steps into our reserved spot, pick a fresh open arc seat immediately.
          for (let i = 0; i < this.yetiCount; i++) {
            const y = this.yetis[i]
            if (Math.hypot(this.seatPos.x - y.x, this.seatPos.z - y.z) < Math.max(1.6, y.radius + 0.85)) {
              this.pickHearthSeat(rx, rz, heightAt, liquidHeightAt)
              break
            }
          }
        }
        if (scene && camps.has(scene) && !this.deliveryScene && this.hasSeat) {
          this.delivery.stage = 'requested'
          this.deliveryScene = scene
          deliveries.set(scene, this.delivery)
        }
        if (this.deliveryScene && this.delivery.stage !== 'clear' && this.delivery.stage !== 'unavailable') {
          this.wait += safeDt
          if (this.wait < 24 && camps.has(this.deliveryScene)) {
            c.active = true
            const dx = this.seatPos.x - rx, dz = this.seatPos.z - rz
            c.yawRate = -T.MathUtils.clamp(Math.atan2(fx * dz - fz * dx, fx * dx + fz * dz) * YAW_GAIN, -MAX_YAW_RATE, MAX_YAW_RATE)
            c.greetWeight *= Math.exp(-6 * safeDt)
            this.writeLookToward(this.seatPos.x, this.seatPos.y + .8, this.seatPos.z, rx, ry, rz, quat)
            return c
          }
          this.delivery.stage = 'unavailable'
        }
        const sx = this.seatPos.x, sz = this.seatPos.z
        const toSeatX = sx - rx, toSeatZ = sz - rz
        const seatDist = Math.hypot(toSeatX, toSeatZ)
        const toFireX = this.hearthPos.x - rx, toFireZ = this.hearthPos.z - rz
        const fireDist = Math.hypot(toFireX, toFireZ)
        const fireDirX = fireDist > 1e-4 ? toFireX / fireDist : fx
        const fireDirZ = fireDist > 1e-4 ? toFireZ / fireDist : fz
        this.facingErrorRad = wrapAngle(Math.atan2(fx * fireDirZ - fz * fireDirX, fx * fireDirX + fz * fireDirZ))

        if (this.mode === 'hearth-walk') {
          const inRing = fireDist >= HEARTH_RING_INNER && fireDist <= HEARTH_SEAT_RADIUS + 0.65
          // Stop within the foot plant and turn once. Demanding a five
          // centimetre stop makes the yaw controller chase its own coast.
          if (seatDist > (this.cushion ? .185 : inRing ? .28 : .18)) {
            let moveX = toSeatX / seatDist
            let moveZ = toSeatZ / seatDist
            // Route smoothly around the fire stones if the chord crosses inside the hearth ring.
            const lookAhead = Math.min(0.85, seatDist)
            const nx = rx + moveX * lookAhead - this.hearthPos.x
            const nz = rz + moveZ * lookAhead - this.hearthPos.z
            const nd = Math.hypot(nx, nz)
            if (nd < HEARTH_RING_INNER + 0.15 && nd > 1e-4) {
              const tDotMove = -nz * moveX + nx * moveZ
              const side = tDotMove >= 0 ? 1 : -1
              moveX = (-nz / nd) * side * 0.78 + (nx / nd) * 0.62
              moveZ = (nx / nd) * side * 0.78 + (nz / nd) * 0.62
              const ml = Math.hypot(moveX, moveZ) || 1
              moveX /= ml; moveZ /= ml
            }
            // Steer courteously around any Yeti blocking the path, always advancing along the forward tangent (t · move >= 0).
            const avoidFade = T.MathUtils.smoothstep(seatDist, 0.25, 0.75)
            if (avoidFade > 0.01) {
              for (let i = 0; i < this.yetiCount; i++) {
                const y = this.yetis[i]
                const ox = rx - y.x, oz = rz - y.z
                const od = Math.hypot(ox, oz)
                // Leave room for a seated companion's coat. Its shield
                // spans the walkable gap between the two neighbours.
                const keep = this.cushion ? Math.max(YETI_AVOID_RADIUS, y.radius * .55 + .45)
                  : Math.max(YETI_AVOID_RADIUS, y.radius + 0.35)
                if (od < keep + 0.15 && od > 1e-4) {
                  const toward = -(moveX * ox + moveZ * oz) / od
                  if (toward > 0.05) {
                    const push = avoidFade * T.MathUtils.smoothstep(keep + 0.15 - od, 0, 0.35)
                    const tDotMove = -oz * moveX + ox * moveZ
                    const tangSign = tDotMove >= 0 ? 1 : -1
                    const tx = (-oz / od) * tangSign, tz = (ox / od) * tangSign
                    moveX += (ox / od) * (0.75 * push) + tx * (0.95 * push)
                    moveZ += (oz / od) * (0.75 * push) + tz * (0.95 * push)
                    const ml = Math.hypot(moveX, moveZ) || 1
                    moveX /= ml; moveZ /= ml
                  }
                }
              }
            }
            const wantSpeed = Math.min(HEARTH_WALK_SPEED, Math.max(.45, seatDist * 1.25))
            const walkErr = wrapAngle(Math.atan2(fx * moveZ - fz * moveX, fx * moveX + fz * moveZ))
            c.active = true
            c.moving = true
            c.velX = moveX * wantSpeed
            c.velZ = moveZ * wantSpeed
            c.yawRate = -T.MathUtils.clamp(walkErr * YAW_GAIN, -MAX_YAW_RATE, MAX_YAW_RATE)
            c.hearthBlend *= Math.exp(-8 * safeDt)
            c.greetWeight *= Math.exp(-8 * safeDt)
            // Look warmly toward the campfire glow as he walks into the circle.
            this.writeLookToward(this.hearthPos.x, this.hearthPos.y + 0.85, this.hearthPos.z, rx, ry, rz, quat)
          } else {
            // Arrived at circle spot: turn to face the hearth, then settle into warm sit!
            c.active = true
            c.moving = false
            c.yawRate = -T.MathUtils.clamp(this.facingErrorRad * YAW_GAIN, -MAX_YAW_RATE, MAX_YAW_RATE)
            if (Math.abs(this.facingErrorRad) < 0.18) {
              this.mode = 'hearth-sit'
              this.hearthClock = 0
            }
            this.writeLookToward(this.hearthPos.x, this.hearthPos.y + 0.75, this.hearthPos.z, rx, ry, rz, quat)
          }
        } else {
          // Warmly seated/kneeling inside the Yeti campfire circle!
          this.hearthClock += safeDt
          c.active = true
          c.moving = false
          // Hold steady facing toward the fire center.
          c.yawRate = -T.MathUtils.clamp(this.facingErrorRad * 2.8, -1.8, 1.8)
          c.hearthBlend = T.MathUtils.smoothstep(this.hearthClock, 0, 1.35)
          c.greetWeight *= Math.exp(-8 * safeDt)
          c.socialClock = this.hearthClock

          // Alternate warm gazes between the crackling hearth fire and neighboring Yetis' faces!
          const cycle = this.hearthClock % 6.8
          if (cycle < 3.4 || !this.hasTargetYeti) {
            this.writeLookToward(this.hearthPos.x, this.hearthPos.y + 0.62, this.hearthPos.z, rx, ry, rz, quat)
          } else if (cycle < 5.1 || !this.hasSecondaryYeti) {
            this.writeLookToward(this.targetYetiFace.x, this.targetYetiFace.y, this.targetYetiFace.z, rx, ry, rz, quat)
          } else {
            this.writeLookToward(this.secondaryYetiFace.x, this.secondaryYetiFace.y, this.secondaryYetiFace.z, rx, ry, rz, quat)
          }
        }
      }
    }

    if (this.mode === 'none') {
      const decay = Math.exp(-9 * safeDt)
      c.hearthBlend *= decay
      c.greetWeight *= decay
      if (c.hearthBlend < 0.002) c.hearthBlend = 0
      if (c.greetWeight < 0.002) c.greetWeight = 0
    }
    return c
  }
}
