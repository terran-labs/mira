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
const pending = new Set<Promise<unknown>>()

/** Seconds a reveal or the entry waits for bodies before going on with stand-ins. */
export const UNSEEN_BODY_WAIT_MS = 8000

/** Register a body's wait. It must never reject. */
export function trackUnseenBody(body: Promise<unknown>): void {
  pending.add(body)
  const forget = () => { pending.delete(body) }
  body.then(forget, forget)
}

/** Bodies registered and not yet settled. */
export function unseenBodiesPending(): number { return pending.size }

/** Resolves when `work` settles or `limitMs` passes, whichever is first. Never rejects. */
export function settled(work: Promise<unknown>, limitMs = UNSEEN_BODY_WAIT_MS): Promise<void> {
  return new Promise(resolve => {
    const timer = setTimeout(resolve, limitMs)
    const finish = () => { clearTimeout(timer); resolve() }
    work.then(finish, finish)
  })
}

/** Resolves when every body registered so far has settled, or `limitMs` passes. Never rejects. */
export function unseenBodiesSettled(limitMs = UNSEEN_BODY_WAIT_MS): Promise<void> {
  if (pending.size === 0) return Promise.resolve()
  return settled(Promise.allSettled([...pending]), limitMs)
}
