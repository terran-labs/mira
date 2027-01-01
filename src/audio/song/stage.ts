/**
 * Where the world tells the song engine who is sitting at which fire, and where bodies read
 * back what their singer is doing (#1087). Plain numbers both ways: the world never imports the
 * audio graph and the audio never imports a camp, as with creatureSounds.ts and landmarkResonance.
 *
 * A camp calls `setCircles` when its circle changes (someone sits, the fire goes out) or each
 * frame; the list and its objects are read, never kept beyond the next call, and never written.
 */
import { callerOf, singerPose, tribeOf, type SingerPose } from './compose'
import { YETI, type SongPeople } from './people'

export interface SongSinger {
  x: number; y: number; z: number
  /** 0 the smallest child to 1 the largest adult. Sets register and vocal tract. */
  size: number
  /** In place at the fire. Only the seated sing. */
  seated: boolean
}

export interface SongCircle {
  /** Stable for a camp. */
  id: number
  /** Picks the tribe's scale, pulse and phrases. */
  tribeSeed: number
  /** Added to room seconds to get this circle's song time. */
  phase: number
  fire: { x: number; y: number; z: number }
  /** No fire, no song. */
  burning: boolean
  /** Optional local fade from silence to full level. Does not affect mouths or tone. */
  level?: number
  singers: readonly SongSinger[]
  /** Defaults to the Yetis. */
  people?: SongPeople
}

/** The hearth stays on stage for fire crackle, speech and body language.
 * Only the visible instruments make music at a Yeti gathering. */
export function vocalCircle(circle: SongCircle) {
  return (circle.people ?? YETI).id !== YETI.id && circle.burning && circle.singers.some(s => s.seated)
}

const NONE: readonly SongCircle[] = []
const scratch: SingerPose = { singing: 0, pitch: 0, open: 0, part: -1, beat: 0, bar: 0 }

export const songStage = {
  circles: NONE,
  /** The circles in the world now. Pass an empty list when there are none. */
  setCircles(circles: readonly SongCircle[]): void { this.circles = circles ?? NONE },
  clear(): void { this.circles = NONE },
  /**
   * What singer `index` of circle `id` is doing at `roomSeconds`: how fully in voice, how high,
   * how open the mouth, which part, and where in the beat and bar. The same on every client and
   * independent of whether this player hears it. Writes `out` (or a shared scratch) and returns it.
   */
  voiceAt(id: number, index: number, roomSeconds: number, out: SingerPose = scratch): SingerPose {
    out.singing = 0; out.pitch = 0; out.open = 0; out.part = -1; out.beat = 0; out.bar = 0
    let circle: SongCircle | undefined
    for (let i = 0; i < this.circles.length; i++) if (this.circles[i].id === id) { circle = this.circles[i]; break }
    const singer = circle?.singers[index]
    if (!circle || !circle.burning || !singer?.seated) return out
    const tribe = tribeOf(circle.people ?? YETI, circle.tribeSeed)
    const singers = circle.singers
    let seated = 0
    for (let i = 0; i < singers.length; i++) if (singers[i].seated) seated++
    const caller = callerOf(tribe, singers)
    return singerPose(tribe, roomSeconds + (Number.isFinite(circle.phase) ? circle.phase : 0), caller === index, seated, out)
  },
}
