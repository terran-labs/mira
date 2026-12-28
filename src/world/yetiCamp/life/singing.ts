import { callerOf, POSE_ATTACK, POSE_RELEASE, singerPose, tribeOf, type SingerPose } from '../../../audio/song/compose'
import { YETI } from '../../../audio/song/people'
import { yetiSongCircle, type YetiWalker } from '../../../audio/song/yetiCircle'
import type { YetiCue, YetiGathering } from '../../creatures/glacialFauna/yetiLife'

const pose = (): SingerPose => ({ singing: 0, pitch: 0, open: 0, part: -1, beat: 0, bar: 0 })

/** The rig draws before the camp publishes this frame to the mixer. Read the
 * same seats directly so the first frame and paused redraws need no audio. */
export function createSingingPose(plan: YetiGathering) {
  const tribe = tribeOf(YETI, plan.seed)
  const circle = yetiSongCircle(plan, plan.seed, false)
  const call = pose(), answer = pose()
  /** How much of its part each one shows, and how far that opens its mouth. */
  const shown = plan.seats.map(() => ({ part: 0, open: 0 }))
  let caller = -1

  return {
    sample(room: number, walkers: readonly YetiWalker[], active: boolean) {
      caller = -1
      if (!active) return
      yetiSongCircle(plan, plan.seed, true, walkers, circle)
      caller = callerOf(tribe, circle.singers)
      if (caller < 0) return
      let seated = 0
      for (const singer of circle.singers) if (singer.seated) seated++
      // Each part shares its vowels, even when several voices overlap.
      const t = room + plan.phase
      singerPose(tribe, t, true, seated, call)
      if (seated > 1) singerPose(tribe, t, false, seated, answer)
    },
    /** With `dt`, somebody who joins or leaves in the middle of a note takes as long over it as the note itself would. */
    apply(index: number, cue: YetiCue, dt = Infinity) {
      const face = shown[index]
      if (!face) return
      const voice = index === caller ? call : answer
      const part = caller < 0 || !circle.singers[index]?.seated ? 0 : voice.singing
      const toward = (was: number, to: number) => Math.max(was - dt / POSE_RELEASE, Math.min(was + dt / POSE_ATTACK, to))
      const weight = face.part = toward(face.part, part)
      face.open = toward(face.open, part * voice.open)
      if (!weight && !face.open) return
      // A lone voice hums with its mouth shut. The breath still lifts the chest.
      cue.voiceOpen = Math.max(cue.voiceOpen, face.open)
      cue.lean -= weight * (.035 + .025 * voice.pitch)
      cue.sway += weight * .025 * Math.sin(2 * Math.PI * voice.bar)
    },
  }
}
