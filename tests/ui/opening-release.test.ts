import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Galaxy } from '../../src/ui/galaxy/Galaxy'

/** The parts of a Galaxy its opening and release() use, with the real methods. */
interface Lobby {
  opening: { start: number | null; mode: 2 } | null
  /** Seconds into the opening, as the capture tools hold it. */
  openingAt: number | null
  stepOpening(places: readonly { orbit: number }[]): unknown
  release(): void
}

let dataset: Record<string, string>
function lobby(): Lobby {
  return Object.assign(Object.create(Galaxy.prototype), {
    opening: { start: null, mode: 2 }, openingAt: null,
    gl: null, canvas: { remove: () => {} }, frame: 0, queue: [], pointers: new Map(), markRig: { pose: null }, options: {},
    pointAt: () => {}, dropPrepared: () => {}, clearTwinLayout: () => {}, home: () => {},
  }) as Lobby
}
const places = [{ orbit: 1 }, { orbit: 2 }]
const frameAt = (galaxy: Lobby, seconds: number) => { galaxy.openingAt = seconds; galaxy.stepOpening(places) }

describe('the lobby controls after an opening', () => {
  beforeEach(() => {
    dataset = {}
    vi.useFakeTimers()
    vi.stubGlobal('document', { documentElement: { dataset } })
    vi.stubGlobal('cancelAnimationFrame', () => {})
  })
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

  it('control: come back by themselves when the lobby stays open', () => {
    const galaxy = lobby()
    frameAt(galaxy, 1); expect(dataset.opening).toBe('playing')
    frameAt(galaxy, 9); vi.advanceTimersByTime(600)
    expect(dataset.opening).toBeUndefined()
  })
  it('control: come back when a world is entered while the opening still plays', () => {
    const galaxy = lobby()
    frameAt(galaxy, 1); galaxy.release(); vi.advanceTimersByTime(5000)
    expect(dataset.opening).toBeUndefined()
  })
  // A world being built can hold the page past the whole fade in (7.3 to 8.6 s), so no frame says 'settling' (#1205).
  it('come back when a world is entered just after the opening ended', () => {
    const galaxy = lobby()
    frameAt(galaxy, 1); frameAt(galaxy, 9)
    expect(galaxy.opening).toBeNull()
    galaxy.release(); vi.advanceTimersByTime(5000)
    expect(dataset.opening).toBeUndefined()
  })
})
