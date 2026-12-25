/**
 * The Yetis' gathering as a song circle (#1087). The camp plans a gathering
 * (src/world/creatures/glacialFauna/yetiLife.ts): a hearth, a seat per walker, a seed and a
 * phase on the room clock. This maps that plan to what the song engine reads. It only reads the
 * plan's type and `atFire`; it holds no camp rules, and the engine itself imports none of this.
 *
 * Whoever draws the camp makes one feed per gathering, calls `update` each frame and `clear`
 * when the camp is hidden or goes away.
 */
import { atFire, type YetiGathering } from '../../world/creatures/glacialFauna/yetiLife'
import { songStage, type SongCircle, type SongSinger } from './stage'
import { YETI } from './people'

/** The part of a walking resident the circle reads, in the gathering's group order. */
export interface YetiWalker {
  pose: { x: number; z: number; moving: boolean }
  /** Set while it is away on a trip. */
  trip?: unknown
}

/**
 * Fill `out` (made on first use, reused after) from a gathering. A walker sings once it has
 * stopped at its own seat; one with no entry in `walkers` counts as seated.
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
    singer.x = seat.x; singer.y = seat.y; singer.z = seat.z; singer.size = seat.size
    singer.seated = !walker || (!walker.trip && !walker.pose.moving && atFire(gathering, i, walker.pose.x, walker.pose.z))
  }
  return circle
}

export interface YetiSongFeed {
  /** `singing` false keeps the family quiet: by day, or while it watches the sunset. */
  update(singing: boolean, walkers: readonly (YetiWalker | undefined)[]): void
  clear(): void
}

/** Puts one gathering on the song stage. Allocates once; `clear` leaves another camp's circles alone. */
export function createYetiSongFeed(gathering: YetiGathering, id = gathering.seed): YetiSongFeed {
  const circle = yetiSongCircle(gathering, id, false), circles = [circle]
  return {
    update(singing, walkers) {
      yetiSongCircle(gathering, id, singing, walkers, circle)
      if (songStage.circles !== circles) songStage.setCircles(circles)
    },
    clear() { if (songStage.circles === circles) songStage.clear() },
  }
}
