import type { System } from '../../core/Game'
import { OPAL_FINISHES, OPAL_SHAPES, type OpalVisitChoice } from './motion/opalVisitSwitch'
import {
  UFO_VISIT_CLAIM, scheduledVisit, visitClaimDelay, type UfoVisit, type VisitFlight, type VisitGaps,
} from '../../../shared/ufoVisits'

/** One planned flight, as its planner offers it (motion/opalVisit.ts `VisitDraft`). */
interface Draft { t0: number; anchor: { x: number; y: number; z: number }; lead: { x: number; z: number }; flight: VisitFlight }

/**
 * What makes a visit the whole room's (#1006): the room clock, the world's one live record, and
 * the schedule's inputs. Without it (tests, a page with no world) a visit stays on this screen.
 */
export interface VisitSync {
  /** Room seconds. */
  now(): number
  /** This client's player id: 0 off line. */
  self(): number
  /** The record playing now, anybody's. */
  live(now: number): UfoVisit | undefined
  /** Offer a record to the room (or take it, off line). False when it was not sent or taken. */
  propose(v: UfoVisit, now: number): boolean
  /** Craft may come to this world at all: false on the Moon. */
  welcome(): boolean
  /** Unasked arrivals are on, and their gaps, or null when off. */
  schedule(): { seed: number; gaps: VisitGaps } | null
  /** This player could see a craft arrive: in the open, not in a cave or under water. */
  underSky(): boolean
}

/** A planner needs this long, from being chosen, to place and warm its craft and send the record. */
const CLAIM_MARGIN = 6

interface VisitRequest {
  choice: OpalVisitChoice
  /** Room seconds, the record of this visit while it plays, and, for its planner only, the offer. */
  now?: () => number
  record?: () => UfoVisit | undefined
  propose?: (draft: Draft) => boolean
  /** The player visited, when it is somebody else's visit. */
  who?: number
  signal: AbortSignal
  hold(on: boolean): void
  onEnd(): void
}

type VisitDriver = Pick<System, 'update' | 'dispose'>

interface PhoneHomeOptions {
  playable(): boolean
  sync?: VisitSync
  load(request: VisitRequest): Promise<VisitDriver | undefined>
  hold(on: boolean): void
}

interface PhoneHomeSession {
  readonly available: boolean
  readonly busy: boolean
  call(): boolean
  startLinked(choice: OpalVisitChoice): boolean
  waiveHold(): void
  cancel(): void
  update(dt: number, alpha: number): void
  dispose(): void
}

interface Encounter {
  abort: AbortController
  driver?: VisitDriver
  holdWaived: boolean
  /** The record this follows, for an onlooker; a planner has none until the room answers. */
  following?: UfoVisit
  /** The schedule index a planner answers, or 0 for a call. */
  k: number
  shape: number
  finish: number
}

type VisitName = Pick<UfoVisit, 'who' | 'k' | 'shape' | 'finish' | 'kind'>
/** A visit to a place counts its own indices, so the kind is part of the name. */
const sameVisit = (a: VisitName, b: VisitName) =>
  a.who === b.who && a.k === b.k && a.shape === b.shape && a.finish === b.finish && (a.kind ?? 0) === (b.kind ?? 0)

/**
 * The one visit slot of this client: Phone home, the one-shot UFO Studies link and, with a
 * `sync`, the room's visits (#1006). With a `sync` it plans a visit when this player calls one
 * or is drawn for a scheduled one, and flies any other player's visit from the room's record.
 */
export function createPhoneHome(random: () => number = Math.random) {
  const listeners = new Set<() => void>()
  let mounted: PhoneHomeSession | undefined
  let shownAvailable = false
  let shownBusy = false

  const publish = () => {
    const available = mounted?.available ?? false
    const busy = mounted?.busy ?? false
    if (available === shownAvailable && busy === shownBusy) return
    shownAvailable = available
    shownBusy = busy
    for (const listener of listeners) listener()
  }

  function mount(options: PhoneHomeOptions): PhoneHomeSession {
    mounted?.dispose()
    let active: Encounter | undefined
    let lastShape: OpalVisitChoice['shape']['id'] | undefined
    let disposed = false
    const sync = options.sync
    /** The newest schedule index this client has seen claimed or tried for. */
    let triedK = 0
    /** A record this client could not show (its craft failed to build): not tried again each frame. */
    let gaveUp: UfoVisit | undefined
    const liveNow = () => sync?.live(sync.now())

    const finish = (visit: Encounter) => {
      if (active !== visit) return
      active = undefined
      if (visit.following && liveNow() === visit.following) gaveUp = visit.following
      try {
        visit.abort.abort()
        visit.driver?.dispose?.()
      } finally {
        options.hold(false)
        publish()
      }
    }

    const start = (choice: OpalVisitChoice, linked: boolean, k = 0, following?: UfoVisit): boolean => {
      if (disposed || active || (!linked && !options.playable())) return false
      const visit: Encounter = {
        abort: new AbortController(), holdWaived: false, following, k,
        shape: Math.max(0, OPAL_SHAPES.indexOf(choice.shape)), finish: Math.max(0, OPAL_FINISHES.indexOf(choice.finish)),
      }
      active = visit
      lastShape = choice.shape.id
      publish()
      void load(visit, choice)
      return true
    }

    /** The room's record of this visit while it plays: the planner's own, or the one an onlooker follows. */
    const recordOf = (visit: Encounter) => () => {
      const live = liveNow()
      if (!live) return undefined
      const mine = visit.following ?? { who: sync!.self(), k: visit.k, shape: visit.shape, finish: visit.finish }
      return sameVisit(live, mine) ? live : undefined
    }

    const offer = (visit: Encounter) => (draft: Draft) => {
      if (!sync || active !== visit) return false
      const now = sync.now(), live = sync.live(now)
      const who = sync.self()
      const mine = { who, k: visit.k, shape: visit.shape, finish: visit.finish }
      // Somebody else's craft is here: this one is never sent.
      if (live && !sameVisit(live, mine)) return false
      return sync.propose({ ...mine, rev: live ? live.rev + 1 : 0, ...draft }, now)
    }

    /** Follow the room: fly whatever visit is live, and take a turn at the scheduled one. */
    const direct = () => {
      if (!sync || disposed) return
      const now = sync.now(), live = sync.live(now)
      if (live) {
        if (live.k && !live.kind) triedK = Math.max(triedK, live.k)
        if (active) {
          // Another player's craft got there first: ours stands down and theirs is shown.
          const mine = active.following ?? { who: sync.self(), k: active.k, shape: active.shape, finish: active.finish }
          if (!sameVisit(live, mine)) finish(active)
        }
        if (!active && live !== gaveUp && options.playable()) {
          const shape = OPAL_SHAPES[live.shape], finish = OPAL_FINISHES[live.finish]
          if (shape && finish) start({ shape, finish }, false, live.k, live)
        }
        return
      }
      if (active || !options.playable() || !sync.welcome()) return
      const plan = sync.schedule()
      const due = plan && scheduledVisit(plan.seed, now, plan.gaps)
      if (!plan || !due || due.k <= triedK) return
      const since = now - due.start
      if (since > UFO_VISIT_CLAIM - CLAIM_MARGIN) { triedK = due.k; return }
      // Each player waits its own lot; one out of sight of the sky leaves it to the next.
      if (since < visitClaimDelay(plan.seed, due.k, sync.self()) || !sync.underSky()) return
      triedK = due.k
      const shape = OPAL_SHAPES[due.shape]
      start({ shape, finish: OPAL_FINISHES[due.finish] ?? shape.finish }, false, due.k)
    }

    async function load(visit: Encounter, choice: OpalVisitChoice): Promise<void> {
      if (active !== visit) return
      try {
        const driver = await options.load({
          choice,
          ...(sync ? {
            now: () => sync.now(), record: recordOf(visit),
            ...(visit.following ? { who: visit.following.who } : { propose: offer(visit) }),
          } : {}),
          signal: visit.abort.signal,
          hold: on => { if (active === visit) options.hold(on && !visit.holdWaived) },
          onEnd: () => finish(visit),
        })
        if (active !== visit) driver?.dispose?.()
        else if (driver) visit.driver = driver
        else finish(visit)
      } catch {
        finish(visit)
      }
    }

    const session: PhoneHomeSession = {
      get available(): boolean { return !disposed && options.playable() && (sync?.welcome() ?? true) },
      // Busy for everyone while any craft is in the world: there is one visit at a time.
      get busy(): boolean { return active !== undefined || liveNow() !== undefined },
      call(): boolean {
        if (!this.available || this.busy) return false
        const choices = OPAL_SHAPES.filter(shape => shape.id !== lastShape)
        const shape = choices[Math.floor(random() * choices.length)]
        return start({ shape, finish: shape.finish }, false)
      },
      startLinked(choice: OpalVisitChoice): boolean { return start(choice, true) },
      waiveHold(): void {
        if (active) active.holdWaived = true
        options.hold(false)
      },
      cancel(): void { if (active) finish(active) },
      update(dt: number, alpha: number): void {
        direct()
        publish()
        const visit = active
        try {
          visit?.driver?.update?.(dt, alpha)
        } catch {
          if (visit) finish(visit)
        }
      },
      dispose(): void {
        disposed = true
        if (mounted === session) mounted = undefined
        if (active) finish(active)
        else publish()
      },
    }
    mounted = session
    publish()
    return session
  }

  return {
    get available(): boolean { return mounted?.available ?? false },
    get busy(): boolean { return mounted?.busy ?? false },
    call(): boolean { return mounted?.call() ?? false },
    subscribe(listener: () => void): () => void {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    mount,
  }
}

export const phoneHome = createPhoneHome()
