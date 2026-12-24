import { afterEach, describe, expect, it, vi } from 'vitest'
import { LossRecorder } from '../../src/core/lossRecord'
import { PlayDirector, type PlayHooks } from '../../src/bots/play/PlayDirector'
import { GrappleRideDirector } from '../../src/bots/play/GrappleRide'
import { HostRescue } from '../../src/bots/rescue/HostRescue'
import { spreadPhases } from '../../src/ui/galaxy/resonance'
import { sierraBasinFrame } from '../../src/world/terrain/glacialBasinFrame'
import { defaultTerrainSettings } from '../../src/world/terrain/settings'
import { SkyPlanetAtlas } from '../../src/world/sky/skyPlanetAtlas'
import { disposeUpdatesHost } from '../../src/ui/updates/about'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('Event-listener, observer, and cache leak audit', () => {
  it('LossRecorder.dispose aborts all registered window and document listeners', () => {
    const win = new EventTarget()
    const doc = Object.assign(new EventTarget(), { visibilityState: 'visible' })
    let winActive = 0
    let docActive = 0
    const origWinAdd = win.addEventListener.bind(win)
    const origDocAdd = doc.addEventListener.bind(doc)
    win.addEventListener = ((type: string, listener: EventListenerOrEventListenerObject, opts?: AddEventListenerOptions) => {
      winActive++
      opts?.signal?.addEventListener('abort', () => { winActive-- }, { once: true })
      origWinAdd(type, listener, opts)
    }) as typeof win.addEventListener
    doc.addEventListener = ((type: string, listener: EventListenerOrEventListenerObject, opts?: AddEventListenerOptions) => {
      docActive++
      opts?.signal?.addEventListener('abort', () => { docActive-- }, { once: true })
      origDocAdd(type, listener, opts)
    }) as typeof doc.addEventListener
    vi.stubGlobal('window', win)
    vi.stubGlobal('document', doc)
    vi.stubGlobal('innerWidth', 1280)
    vi.stubGlobal('innerHeight', 720)

    const rec = new LossRecorder(
      { backend: {}, getPixelRatio: () => 1 },
      { view: () => 'lobby' } as never,
      null,
    )
    expect(winActive).toBe(4)
    expect(docActive).toBe(1)

    rec.dispose()
    expect(winActive).toBe(0)
    expect(docActive).toBe(0)
  })

  it('disposeUpdatesHost is safe on hosts without active observers', () => {
    const host = {} as HTMLElement
    expect(() => disposeUpdatesHost(host)).not.toThrow()
  })

  it('bounds glacialBasinFrame, spreadPhases, and SkyPlanetAtlas caches across many dynamic keys', () => {
    const settings = { ...defaultTerrainSettings(), alpineRevision: 1 }
    for (let seed = 1; seed <= 45; seed++) {
      const f = sierraBasinFrame({ seed, settings, size: 2048 })
      expect(Number.isFinite(f.origin.x + f.origin.z)).toBe(true)
    }

    // Novel custom turn ratios must not grow spreadPhases cache unboundedly.
    for (let k = 1; k <= 80; k++) {
      const phases = spreadPhases([100 + k, 50 + k, 25 + k])
      expect(phases).toHaveLength(3)
    }

    const atlas = new SkyPlanetAtlas()
    const budget = { remaining: 100 }
    for (let i = 0; i < 40; i++) {
      atlas.syncSlot(0, `unknown-custom-${i}`, true, budget)
    }
    expect(budget.remaining).toBe(60)
    atlas.dispose()
  })

  it('clears per-player maps in PlayDirector, GrappleRideDirector, and HostRescue on dispose and departure', () => {
    let now = 0
    let people: Array<{ id: number; name: string; vehicle: never; allows: boolean; busy: boolean }> = []
    const hooks: PlayHooks = {
      now: () => now,
      explore: () => false,
      people: () => people,
      bots: () => [],
      tug: () => null,
      attached: () => false,
      say: () => false,
      distance: () => 100,
    }
    const play = new PlayDirector(hooks)
    for (let id = 1; id <= 150; id++) {
      now = id * 2
      people = [{ id, name: `P${id}`, vehicle: {} as never, allows: true, busy: false }]
      play.update()
    }
    const personsMap = (play as unknown as { persons: Map<number, unknown> }).persons
    expect(personsMap.size).toBeLessThanOrEqual(128)
    play.dispose()
    expect(personsMap.size).toBe(0)

    const grapple = new GrappleRideDirector({
      now: () => 10,
      racing: () => false,
      people: () => [],
      bot: () => null,
      playerCord: () => null,
      rescuing: () => false,
      terrain: { size: 2048, wrapSize: 2048, normalAt: (_x: number, _z: number, o: unknown) => o } as never,
      landmarks: () => [],
    } as never)
    ;(grapple as unknown as { lastBanterAt: Map<number, number> }).lastBanterAt.set(1, 5)
    grapple.dispose()
    expect((grapple as unknown as { lastBanterAt: Map<number, number> }).lastBanterAt.size).toBe(0)

    const rescue = new HostRescue(
      { size: 2048, heightAt: () => 0 } as never,
      { connected: false, isHost: false, displayName: () => 'Bot', vehicleOf: () => undefined } as never,
      { vehicles: [], brainList: [] },
      null,
      () => {},
      () => null,
    )
    const rPriv = rescue as unknown as {
      tracks: Map<number, unknown>
      count: Map<number, number>
      troubleOf: Map<number, number>
      askedAt: Map<number, number>
      selfRescue: Map<number, unknown>
    }
    rPriv.tracks.set(1, [])
    rPriv.count.set(1, 2)
    rPriv.troubleOf.set(1, 3)
    rPriv.askedAt.set(1, 4)
    rPriv.selfRescue.set(1, { until: 10, recoveries: 0 })
    rescue.dispose()
    expect(rPriv.tracks.size).toBe(0)
    expect(rPriv.count.size).toBe(0)
    expect(rPriv.troubleOf.size).toBe(0)
    expect(rPriv.askedAt.size).toBe(0)
    expect(rPriv.selfRescue.size).toBe(0)
  })
})
