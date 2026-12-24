import type { System } from '../../core/Game'
import { OPAL_SHAPES, type OpalVisitChoice } from './motion/opalVisitSwitch'

interface VisitRequest {
  choice: OpalVisitChoice
  signal: AbortSignal
  hold(on: boolean): void
  onEnd(): void
}

type VisitDriver = Pick<System, 'update' | 'dispose'>

interface PhoneHomeOptions {
  playable(): boolean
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
}

/** One local visit slot for Phone home and the one-shot UFO Studies link. */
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

    const finish = (visit: Encounter) => {
      if (active !== visit) return
      active = undefined
      try {
        visit.abort.abort()
        visit.driver?.dispose?.()
      } finally {
        options.hold(false)
        publish()
      }
    }

    const start = (choice: OpalVisitChoice, linked: boolean): boolean => {
      if (disposed || active || (!linked && !options.playable())) return false
      const visit: Encounter = { abort: new AbortController(), holdWaived: false }
      active = visit
      lastShape = choice.shape.id
      publish()
      void load(visit, choice)
      return true
    }

    async function load(visit: Encounter, choice: OpalVisitChoice): Promise<void> {
      if (active !== visit) return
      try {
        const driver = await options.load({
          choice,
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
      get available(): boolean { return !disposed && options.playable() },
      get busy(): boolean { return active !== undefined },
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
