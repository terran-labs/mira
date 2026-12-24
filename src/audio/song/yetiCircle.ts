/**
 * The Yetis' gathering as a song circle (#1087). The camp plans a gathering
 * (src/world/creatures/glacialFauna/yetiLife.ts): a hearth, a seat per walker, a seed and a
 * phase on the room clock. This maps that plan to what the song engine reads. It only reads the
 * plan's type and `atFire`; it holds no camp rules, and the engine itself imports none of this.
 *
 * Whoever draws the family calls it when the plan or who is seated changes, then
 * `songStage.setCircles([circle])`, and reads `songStage.voiceAt(id, index, roomSeconds)` for
 * each walker's mouth and chest.
 */
import { atFire, type YetiGathering } from '../../world/creatures/glacialFauna/yetiLife'
import type { SongCircle, SongSinger } from './stage'
import { YETI } from './people'

export interface YetiWalker {
  /** Where the walker stands now; seated once within reach of their own seat. */
  x: number; z: number
  /** 0 the baby to 1 the largest adult. */
  size: number
}

/**
 * Fill `out` (made on first use, reused after) from a gathering. `walkers` is in the
 * gathering's group order; a walker with no entry counts as seated at their seat, full grown.
 */
export function yetiSongCircle(gathering: YetiGathering, id: number, burning: boolean, walkers: readonly (YetiWalker | undefined)[] = [], out?: SongCircle): SongCircle {
  const circle = out ?? { id, tribeSeed: 0, phase: 0, fire: { x: 0, y: 0, z: 0 }, burning: false, singers: [], people: YETI }
  const singers = circle.singers as SongSinger[]
  circle.id = id; circle.tribeSeed = gathering.seed; circle.phase = gathering.phase; circle.burning = burning
  circle.fire.x = gathering.hearth.x; circle.fire.y = gathering.hearth.y; circle.fire.z = gathering.hearth.z
  singers.length = gathering.seats.length
  for (let i = 0; i < gathering.seats.length; i++) {
    const seat = gathering.seats[i], walker = walkers[i]
    const singer = singers[i] ?? (singers[i] = { x: 0, y: 0, z: 0, size: 1, seated: false })
    singer.x = seat.x; singer.y = seat.y; singer.z = seat.z
    singer.size = walker ? walker.size : 1
    singer.seated = walker ? atFire(gathering, i, walker.x, walker.z) : true
  }
  return circle
}
