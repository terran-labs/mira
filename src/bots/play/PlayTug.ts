/**
 * One bot's playful grab (src/bots/play/PlayDirector.ts): drive up beside the person, fire the
 * hook when close and facing them, reel in for a few seconds, then let go. Unlike a rescue tow
 * (rescue/TowRescue.ts) the person is free and moving the whole time, so there is no "freed"
 * to wait for: it lets go on time, or as soon as it is told to.
 *
 * Drives through a pilot and fires through the rescue's TowGear, the same networked gear as a
 * person's. One `step` per physics step.
 */
import { nearestImage } from '../../../shared/wrap'
import type { InputState } from '../../core/Input'
import type { Vehicle } from '../../vehicles/Vehicle'
import { isSolarCapableCyber } from '../mind/Mind'
import type { DriveGoal, Pilot } from '../pilot/types'
import type { TowGear } from '../rescue/TowRescue'

/** Close enough to fire, metres; and the cone it must be facing them in (cosine). */
const FIRE_WITHIN = 30
const FIRE_WITHIN_SQ = FIRE_WITHIN * FIRE_WITHIN
const FACING = 0.8
/** Seconds to get a hook on before giving up; seconds the cord stays on once tied. */
const REACH_S = 20
const HOOK_WAIT_S = 2

export class PlayTug {
  phase: 'approach' | 'hook' | 'reel' | 'done' = 'approach'
  private time = 0
  private phaseTime = 0
  private readonly goal: DriveGoal = { x: 0, z: 0, speed: 0 }
  private readonly botTeleportSeq: number
  private readonly targetTeleportSeq: number

  constructor(
    readonly bot: Vehicle,
    readonly target: Vehicle,
    private readonly gear: TowGear,
    private readonly pilot: Pilot,
    private readonly pull: { x: number; z: number },
    private readonly hold: number,
    private readonly wrapSize?: number,
  ) {
    this.botTeleportSeq = bot.teleportSeq ?? 0
    this.targetTeleportSeq = target.teleportSeq ?? 0
  }

  get finished(): boolean { return this.phase === 'done' }

  step(dt: number, input: InputState): void {
    if (this.finished) return
    if (!Number.isFinite(dt) || dt < 0) dt = 0
    this.time += dt; this.phaseTime += dt
    if (
      !this.target.body.isValid() ||
      !this.bot.body.isValid() ||
      this.target.zorbed ||
      this.bot.zorbed ||
      (this.target.teleportSeq ?? 0) !== this.targetTeleportSeq ||
      (this.bot.teleportSeq ?? 0) !== this.botTeleportSeq
    ) { this.letGo(); return }
    if (this.phase === 'hook') {
      this.brake(input)
      if (this.gear.attachedTo(this.target)) this.set('reel')
      else if (!this.gear.flying() && (this.phaseTime > 0.15 || this.phaseTime > HOOK_WAIT_S)) this.letGo()
      return
    }
    const b = this.bot.body.translation()
    if (this.phase === 'approach') {
      const rawT = this.target.body.translation()
      const tx = this.wrapSize ? nearestImage(rawT.x, b.x, this.wrapSize) : rawT.x
      const tz = this.wrapSize ? nearestImage(rawT.z, b.z, this.wrapSize) : rawT.z
      // Come in from the pull side, a little way off (wide enough to clear Cyber Leviathan's solar canopy, #695).
      const standOff = isSolarCapableCyber(this.target) ? 14.5 : 12
      this.goal.x = tx + this.pull.x * standOff; this.goal.z = tz + this.pull.z * standOff
      const v = this.target.body.linvel()
      this.goal.speed = Math.max(6, Math.sqrt(v.x * v.x + v.z * v.z) + 4); this.goal.stopWithin = undefined
      this.pilot.drive(this.goal, input, dt)
      const dx = tx - b.x, dz = tz - b.z
      const distSq = dx * dx + dz * dz
      if (distSq < FIRE_WITHIN_SQ) {
        const d = Math.sqrt(distSq) || 1
        const r = this.bot.body.rotation()
        const fx = -2 * (r.w * r.y + r.x * r.z)
        const fz = -(1 - 2 * (r.x * r.x + r.y * r.y))
        if ((fx * dx + fz * dz) / d > FACING) { this.gear.fire(this.target); this.set('hook'); return }
      }
      if (this.time > REACH_S) this.letGo()
      return
    }
    // Reeling: a playful tug, then let go on time.
    this.gear.reel(this.target)
    this.goal.x = b.x + this.pull.x * 20; this.goal.z = b.z + this.pull.z * 20; this.goal.speed = 4
    this.pilot.drive(this.goal, input, dt)
    if (!this.gear.attachedTo(this.target) || this.phaseTime >= this.hold) this.letGo()
  }

  /** Let go now (told to, done, or the person broke free). */
  letGo(): void {
    if (this.finished) return
    this.gear.release(this.target)
    this.phase = 'done'
  }

  private brake(input: InputState): void { input.y = 0; input.x = 0; input.brakes = true }
  private set(phase: PlayTug['phase']): void { this.phase = phase; this.phaseTime = 0 }
}
