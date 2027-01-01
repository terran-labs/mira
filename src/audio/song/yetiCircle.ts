/**
 * The Yetis' gathering as a song circle (#1087). The camp plans a gathering
 * (src/world/creatures/glacialFauna/yetiLife.ts): a hearth, a seat per walker, a seed and a
 * phase on the room clock. This maps that plan to what the song engine reads. It only reads the
 * plan's type and `atFire`; it holds no camp rules, and the engine itself imports none of this.
 *
 * The camp publishes its gathering each shown frame and nothing when it is hidden, paused or
 * gone; `yetiSongListener` turns that into the circle on the song stage.
 *
 * Importing this file joins the two, once, when the code loads. It makes no sound and needs none:
 * a muted player's family sings, rests and talks on the same clock as everybody else's.
 */
import { atFire, type YetiGathering, type YetiPoint } from '../../world/creatures/glacialFauna/yetiLife'
import { onYetiGathering } from '../../world/yetiCamp/gathering'
import { setYetiSpeechWindow } from '../../world/yetiCamp/language/timing'
import { yetiSongRest } from './rest'
import { songStage, type SongCircle, type SongSinger } from './stage'
import { YETI } from './people'

/** The part of a walking resident the circle reads, in the gathering's group order. */
export interface YetiWalker {
  pose: { x: number; z: number; moving: boolean }
  spareSeat?: YetiPoint
  /** Set while it is away on a trip. */
  trip?: unknown
}

/**
 * Fill `out` (made on first use, reused after) from a gathering. A walker sings once it has
 * stopped at its own seat, and one missing from `walkers` does not sing. Without `walkers` every
 * seat is taken: the whole circle, for a render or a test.
 */
export function yetiSongCircle(gathering: YetiGathering, id: number, burning: boolean, walkers?: readonly (YetiWalker | undefined)[], out?: SongCircle): SongCircle {
  const circle = out ?? { id, tribeSeed: 0, phase: 0, fire: { x: 0, y: 0, z: 0 }, burning: false, singers: [], people: YETI }
  const singers = circle.singers as SongSinger[]
  circle.id = id; circle.tribeSeed = gathering.seed; circle.phase = gathering.phase; circle.burning = burning
  circle.fire.x = gathering.hearth.x; circle.fire.y = gathering.hearth.y; circle.fire.z = gathering.hearth.z
  singers.length = gathering.seats.length
  for (let i = 0; i < gathering.seats.length; i++) {
    const seat = gathering.seats[i], walker = walkers?.[i]
    const singer = singers[i] ?? (singers[i] = { x: 0, y: 0, z: 0, size: 1, seated: false })
    const place = walker?.spareSeat ?? seat
    singer.x = place.x; singer.y = place.y; singer.z = place.z; singer.size = seat.size
    singer.seated = !walkers || (!!walker && !walker.trip && !walker.pose.moving &&
      atFire(gathering, i, walker.pose.x, walker.pose.z, walker.spareSeat))
  }
  return circle
}

/** What the camp publishes: its plan, whether the family is gathered for the evening, and who walks. */
export interface YetiGatheringNow {
  plan: YetiGathering
  /** False by day. Only family members at their seats sing. */
  active: boolean
  level?: number
  walkers: readonly (YetiWalker | undefined)[]
}

/**
 * Keeps the published gathering on the song stage, and takes it off on `undefined`. Allocates
 * once per plan, and leaves circles it did not put there alone.
 */
export function yetiSongListener(): (now: YetiGatheringNow | undefined) => void {
  let plan: YetiGathering | undefined, circle: SongCircle | undefined, circles: SongCircle[] = []
  return now => {
    if (!now) { if (songStage.circles === circles) songStage.clear(); return }
    if (!circle || now.plan !== plan) {
      if (songStage.circles === circles) songStage.clear()
      plan = now.plan
      circle = yetiSongCircle(plan, plan.seed, false)
      circles = [circle]
    }
    yetiSongCircle(now.plan, now.plan.seed, now.active, now.walkers, circle)
    circle.level = now.level ?? 1
    if (songStage.circles !== circles) songStage.setCircles(circles)
  }
}

onYetiGathering(yetiSongListener())
// Small talk waits for the rest at the end of a verse, so no mouth speaks and sings at once.
setYetiSpeechWindow(yetiSongRest)
