import { Vector3 } from 'three/webgpu'
import { drumPhrase, DRUM_PULSE } from '../../../audio/song/drumVoice'
import type { HarpPart } from '../../../audio/song/harpStage'
import { DRUM, drumSite, drumSpec, type DrumStyleSpec } from '../../yetiCamp/drumSite'
import { harpTuning } from '../../yetiCamp/life/harpTune'
import type { CreaturePose } from '../pose'
import { smooth, type Ground } from '../worldFauna/sculpt'
import type { YetiLook } from './yeti'
import { harpHand, newHarpGesture } from './yetiHarpPlay'
import type { YetiGathering } from './yetiLife'
import type { YetiSkeleton } from './yetiSkeleton'

const restVec = new Vector3()
const laidVec = new Vector3()
const sweetVec = new Vector3()

function readSpec(spec: DrumStyleSpec) {
  restVec.set(spec.rest[0], spec.rest[1], spec.rest[2])
  laidVec.set(spec.laid[0], spec.laid[1], spec.laid[2]).normalize()
  sweetVec.set(spec.sweet[0], spec.sweet[1], spec.sweet[2])
}

/** The film clock specifies the first downbeat in room seconds. Leaving it
 * unset follows the family's tempo with a long rest between phrases. */
export class DrumPlay {
  readonly site: ReturnType<typeof drumSite>
  readonly part: HarpPart
  readonly gesture = newHarpGesture()
  readonly at = new Vector3()
  readonly along = new Vector3()
  private readonly pulse: number
  private readonly phase: number
  private start = NaN
  private film?: number
  age = Infinity
  strength = 0

  constructor(plan: YetiGathering, ground: Ground) {
    this.site = drumSite(plan, ground)
    const tuning = harpTuning(plan.seed)
    this.pulse = tuning.beat / 2
    this.phase = plan.phase
    this.part = { ...this.site, hz: [tuning.hz[tuning.hz.length - 1] / 4], notes: [] }
    this.reset()
  }

  cue(firstBeat?: number) {
    this.film = Number.isFinite(firstBeat) ? firstBeat : undefined
    this.start = NaN
  }

  reset() {
    const spec = drumSpec()
    readSpec(spec)
    this.gesture.arm = 0
    this.gesture.held = false
    this.at.copy(restVec)
    this.along.copy(laidVec)
    this.age = Infinity
    this.strength = 0
  }

  /** Feet and visits still belong to the family. Only take the mallet on
   * the right mark and leave time to put it back before walking away. */
  prepare(t: number, pose: CreaturePose, look: YetiLook, walks: boolean) {
    const { site, gesture: g } = this
    const spec = drumSpec()
    readSpec(spec)
    const period = this.pulse * 64
    const start = this.film ?? Math.floor((t + this.phase + 3) / period) * period - this.phase
    if (this.start !== start) {
      this.start = start
      this.part.notes = drumPhrase(start, this.film === undefined ? this.pulse : DRUM_PULSE)
    }
    const notes = this.part.notes, end = notes[notes.length - 1].time
    const dx = site.x - pose.x, dz = site.z - pose.z
    if (pose.moving || Math.abs(dx * site.hx + dz * site.hz - 1.747) > .08 ||
        Math.abs(dx * site.hz - dz * site.hx - .120) > .08 || t < start - 3 || t > end + 3) return
    const window = Math.min(t - start + 3, end + 3 - t, walks ? Math.min(pose.since, pose.until) : Infinity)
    if (!(window > 0)) return
    const stand = smooth(window, 0, 1.05)
    g.arm = smooth(window, .8, 1.7)
    g.held = window >= 1.75
    const up = smooth(window, 1.75, 2.44)
    let lift = .28
    for (const note of notes) {
      const dt = t - note.time
      if (dt >= 0) { this.age = dt; this.strength = note.force }
      if (dt >= -.49 && dt < .18) {
        const peak = .4 + .6 * note.force
        lift = dt < 0 ? (.28 + (peak - .28) * smooth(dt, -.49, -.17)) * (1 - smooth(dt, -.17, 0))
          : .28 * smooth(dt, 0, .18)
      }
    }
    if (spec.strikeMode === 'front') {
      // Pull the padded mallet back toward the shoulder and swing forward into the gong's raised bronze boss.
      g.along.set(-.38, .04 + .22 * lift, -1).normalize()
      g.grip.copy(sweetVec)
      g.grip.z += .46 * lift
      g.grip.y += .14 * lift
      g.grip.addScaledVector(g.along, -DRUM.shaft).lerp(restVec, 1 - up)
      g.along.lerp(laidVec, 1 - up).normalize()
      g.grip.z += .16 * (1 - g.arm) + .22 * up * (1 - up)
    } else {
      // Sweep the felt up and back, then lead with its head. At zero lift
      // the underside of the felt is tangent to the undisturbed membrane.
      g.along.set(-.72, -.27 + 1.12 * lift, -1).normalize()
      g.grip.copy(sweetVec)
      g.grip.y += .84 * lift
      g.grip.z += .23 * lift
      g.grip.addScaledVector(g.along, -DRUM.shaft).lerp(restVec, 1 - up)
      g.along.lerp(laidVec, 1 - up).normalize()
      g.grip.y += .13 * (1 - g.arm) + .45 * up * (1 - up)
    }
    const lowLean = spec.head < 1.05 ? .14 : 0
    look.sit *= 1 - stand
    look.wave *= 1 - stand
    look.huddle *= 1 - stand
    if (look.cue) {
      look.cue.lean += stand * (.35 + lowLean - .21 * lift - look.cue.lean)
      look.cue.nod += stand * (.31 + lowLean * .5 - .13 * lift - look.cue.nod)
      look.cue.twist = .17 * stand
      look.cue.sway *= 1 - stand
      look.cue.right.weight *= 1 - stand
    }
  }

  grip(bones: YetiSkeleton) {
    if (this.gesture.arm) harpHand(bones, this.site, this.gesture, this)
  }
}
