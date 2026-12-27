/**
 * Bodies still on their way (#1025).
 *
 * A vehicle whose body arrives after it is built (Vehicle.mountsUnseen) registers its wait here.
 * The covered entry preparation then waits for every body in the room, the player's and every
 * remote player's in whatever configuration they drive, so each mounts under the cover and none
 * mounts in front of the player. A reveal in play waits for one body the same way (`settled`).
 *
 * Every wait here is bounded. A request that never answers must not hold the entry or a player's
 * arrival for ever: past the limit the vehicle is shown as its stand-in, and its body still
 * mounts only once it cannot be seen (Vehicle.whenUnseen).
 */
import { defineParam } from '../../shared/params'

const pending = new Set<Promise<unknown>>()

/**
 * The longest an arriving player, another player's change of vehicle, or the entry cover waits for
 * a body before going on with the stand-in. Your own switch has no limit (swap.ts prepare): until it
 * lands you are still in the old vehicle, for you and for the room. Another player is already in the
 * new one, so the old one you see them in is out of date and must not stay for ever.
 */
export const unseenBodyWait = defineParam<number>({
  id: 'vehicles.bodyWait', label: 'Longest wait for a vehicle body (seconds)', group: 'Vehicle looks', scope: 'client',
  default: 8, min: 1, max: 30, step: 1,
})
const limit = () => unseenBodyWait.value * 1000

/** Register a body's wait. It must never reject. */
export function trackUnseenBody(body: Promise<unknown>): void {
  pending.add(body)
  const forget = () => { pending.delete(body) }
  body.then(forget, forget)
}

/** Bodies registered and not yet settled. */
export function unseenBodiesPending(): number { return pending.size }

/** Resolves when `work` settles or `limitMs` passes, whichever is first. Never rejects. */
export function settled(work: Promise<unknown>, limitMs = limit()): Promise<void> {
  return new Promise(resolve => {
    const timer = setTimeout(resolve, limitMs)
    const finish = () => { clearTimeout(timer); resolve() }
    work.then(finish, finish)
  })
}

const TICK_MS = 1000

/**
 * Like `settled`, for files on their way. Counted a second at a time, so a page too busy to hear that they have
 * arrived uses up one second of the limit and not all of it (#866).
 */
export function delivered(files: Promise<unknown>, limitMs = limit()): Promise<void> {
  return new Promise(resolve => {
    let left = limitMs, timer: ReturnType<typeof setTimeout>
    const tick = () => {
      if (left <= 0) { resolve(); return }
      const step = Math.min(TICK_MS, left)
      left -= step
      timer = setTimeout(tick, step)
    }
    const finish = () => { clearTimeout(timer); resolve() }
    tick()
    files.then(finish, finish)
  })
}

/** Resolves when every body registered so far has settled, or `limitMs` passes. Never rejects. */
export function unseenBodiesSettled(limitMs = limit()): Promise<void> {
  if (pending.size === 0) return Promise.resolve()
  return settled(Promise.allSettled([...pending]), limitMs)
}
