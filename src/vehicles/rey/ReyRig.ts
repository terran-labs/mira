import * as T from 'three/webgpu'
import { ReySkeleton } from './skeleton'
import { retire } from '../../core/retire'
import { DEFAULT_TRIM } from '../../../shared/protocol'
import type { ReyDetail } from './detail'
import { ReyDrape } from './drape'
import { ReyMotion, type ReyGroundContact, type ReyMotionInput } from './motion'
import { pickReyEnergyHex, reyClothValue, reyEyeMotion } from './params'
import { buildSculpt } from './sculpt'

export interface ReyPoseInput extends ReyMotionInput {
  readonly dt: number
  /** Horizontal ground speed (m/s). */
  readonly speed: number
  /** Signed forward speed along Rey's facing (m/s). */
  readonly forwardSpeed: number
  /** Signed lateral strafe/carve speed (m/s). */
  readonly lateralSpeed: number
  /** Vertical speed (m/s). */
  readonly verticalSpeed: number
  /** Steering / carving input (-1 left to +1 right). */
  readonly steer: number
  /** True when grounded on terrain or hovering on board over ground/water. */
  readonly grounded: boolean
  /** Hoverboard deploy blend (0 on foot .. 1 full hoverboard stance). */
  readonly boardBlend: number
  /** Board carving roll angle (radians). */
  readonly bankRad: number
  /** Precipice squirrel-suit glide blend (0..1). */
  readonly glideBlend: number
  /** True when towed by energy grapple (wakeboarding / aerial tow). */
  readonly towed: boolean
  /** Landing/ollie vertical crouch pulse (0..1). */
  readonly crouch: number
}

/** One skeleton and contact history survive changes in distance and camera. */
export class ReyRig extends ReySkeleton {
  private readonly motion = new ReyMotion()
  private readonly views: { sculpt: ReturnType<typeof buildSculpt>; drape?: ReyDrape }[]
  private level: ReyDetail = 0
  private lastPose?: ReyPoseInput
  private transferGather = 0
  private transferTail = 0
  private glanceReturn?: { elapsed: number; joints: { bone: T.Bone; from: T.Quaternion }[] }
  private readonly transferPose = {
    dt: 0, speed: 0, forwardSpeed: 0, lateralSpeed: 0, verticalSpeed: 0,
    steer: 0, grounded: true, boardBlend: 0, bankRad: 0, glideBlend: 0,
    towed: false, crouch: 0, reset: true,
  }

  constructor() {
    super()
    this.object.name = 'rey-rig'
    this.head.userData.hideInRide = true
    this.views = ([0, 1, 2] as const).map(level => {
      const sculpt = buildSculpt(this, level)
      // At silhouette distance the sculpt carries its own cape, tail and deck.
      const drape = level === 2 ? undefined : new ReyDrape(this, level)
      this.object.add(sculpt.object)
      if (drape) {
        this.object.add(drape.object)
        drape.object.visible = level === 0
      }
      sculpt.setVisible(level === 0)
      return { sculpt, drape }
    })
    this.setColors(this.paint.body, this.paint.accent, this.paint.trim)
    this.views[0].sculpt.update()
  }

  /** Boots that have come down so far, for the footstep sound (#883). */
  get footfalls(): number { return this.motion.footfalls }
  /** Where the newest of them landed, for the print it leaves (#887). */
  get footfall(): ReyMotion['footfall'] { return this.motion.footfall }

  exitPlant(side: -1 | 1, contact: ReyGroundContact, facing: T.Vector3): void {
    this.motion.exitPlant(side, contact, facing, this.object)
  }

  get detail(): ReyDetail {
    return this.level
  }

  setDetail(next: ReyDetail): void {
    if (next === this.level) return
    const previousDrape = this.views[this.level].drape
    this.show(this.level, false)
    this.level = next
    this.show(next, true)
    // A distance change can arrive after the pose update on the same frame.
    const { sculpt, drape } = this.views[next]
    sculpt.update(this.lastPose?.boardBlend)
    if (this.lastPose && drape) {
      if (previousDrape) drape.copyMotionFrom(previousDrape)
      drape.update({ ...this.lastPose, dt: 0, reset: !previousDrape }, this.transferGather, 0, this.motion.follow)
    }
  }

  private show(index: number, visible: boolean): void {
    const { sculpt, drape } = this.views[index]
    sculpt.setVisible(visible)
    // In the middle driver view the folded cape and tail are below the
    // cockpit lip. The packed head and suit then share a single draw.
    if (drape) drape.object.visible = visible && !(index === 1 && this.object.userData.rideDriver)
  }

  /** Warm all layouts under the loading cover, including otherwise hidden remote levels. */
  drawCoveredParts(draw: () => void): void {
    const wasVisible = this.head.visible
    try {
      this.head.visible = true
      for (let i = 0; i < this.views.length; i++) this.show(i, true)
      draw()
    } finally {
      this.head.visible = wasVisible
      for (let i = 0; i < this.views.length; i++) this.show(i, i === this.level)
    }
  }

  private paint = { body: '#1768b4', accent: '#49e6ff', trim: DEFAULT_TRIM, cloth: reyClothValue.value }

  setColors(body: string, accent: string, trim?: string): string {
    this.paint = { body, accent, trim: trim ?? DEFAULT_TRIM, cloth: reyClothValue.value }
    // The fleet starts blue. Keep the stored palette intact when switching vehicles.
    const standard = body === '#1768b4' && accent === '#49e6ff'
    const armor = standard ? '#f2e5cf' : body
    const skin = standard ? '#ef7719' : accent
    const boot = !trim || trim === DEFAULT_TRIM ? '#b1a89a' : trim
    for (const { sculpt, drape } of this.views) {
      sculpt.setColors(armor, skin, boot)
      drape?.setColors(armor, skin, boot)
    }
    return pickReyEnergyHex(accent, trim === undefined ? [body] : [body, trim])
  }

  /** Keep looking back as the walk controller takes over the planted boots. */
  releaseLook(): void {
    const joints = [this.torso, this.neck, this.nape, this.head].map(bone => ({ bone, from: bone.quaternion.clone() }))
    this.glanceReturn = { elapsed: 0, joints }
  }

  update(p: ReyPoseInput): void {
    if (this.paint.cloth !== reyClothValue.value) this.setColors(this.paint.body, this.paint.accent, this.paint.trim)
    this.lastPose = p
    this.motion.update(p, this)
    if (this.glanceReturn) {
      const glance = this.glanceReturn
      glance.elapsed += Math.max(0, p.dt || 0)
      const weight = 1 - T.MathUtils.smoothstep(glance.elapsed, 0, .2)
      for (const { bone, from } of glance.joints) bone.quaternion.slerp(from, weight)
      if (!weight) this.glanceReturn = undefined
    }
    const { sculpt, drape } = this.views[this.level]
    const boardBlend = Number.isFinite(p.boardBlend) ? p.boardBlend : 0
    sculpt.update(boardBlend, this.level === 0 && reyEyeMotion.value ? this.motion.eyes : undefined, this.motion.inhalation)
    if (this.transferGather > 0 || this.transferTail !== 0) {
      // Ease the cloth and tail back to their live shapes after an interrupted exit.
      const dt = Number.isFinite(p.dt) && p.dt > 0 ? p.dt : 0
      const decay = Math.exp(-10 * dt)
      this.transferGather *= decay
      this.transferTail *= decay
      if (this.transferGather < .005) this.transferGather = 0
      if (Math.abs(this.transferTail) < .005) this.transferTail = 0
    }
    this.tail.update(p, this.transferTail, false, this.motion.follow)
    drape?.update(p, this.transferGather, 0, this.motion.follow)
  }

  /** Transfers pose the joints directly while vehicle physics stays in the active slot. */
  syncPose(dt: number, gather = 0, tailDeflection = 0, seated = 0, coil = 0, flight = 0): void {
    const safeDt = Number.isFinite(dt) && dt > 0 ? dt : 0
    const safeGather = Number.isFinite(gather) ? Math.max(0, Math.min(1, gather)) : 0
    const safeTail = Number.isFinite(tailDeflection) ? Math.max(-1.5, Math.min(1.5, tailDeflection)) : 0
    const { sculpt, drape } = this.views[this.level]
    sculpt.update(0, undefined, this.motion.inhalation)
    this.transferGather = safeGather
    this.transferTail = safeTail
    this.transferPose.dt = safeDt
    this.transferPose.reset = safeDt === 0
    this.tail.update(this.transferPose, safeTail, true, undefined, coil, Number.isFinite(flight) ? flight : 0)
    drape?.update(this.transferPose, safeGather, flight, undefined, seated)
  }

  get triangles(): number {
    let count = 0
    this.object.traverseVisible(child => {
      if (child instanceof T.Mesh) {
        const g = child.geometry
        count += Math.min(g.drawRange.count, g.index?.count ?? g.getAttribute('position').count) / 3
      }
    })
    return count
  }

  dispose(): void {
    this.lastPose = undefined
    for (const { sculpt, drape } of this.views) {
      drape?.dispose()
      sculpt.dispose()
    }
    this.object.removeFromParent()
    this.skeleton.dispose()
    retire(this.object)
  }
}
