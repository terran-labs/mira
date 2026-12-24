// The governor acting on a host's thermal status (core/thermal.ts). A warm device gets no level
// climbs; a severe status drops a level at once, one per step, and a hand-pinned level is never
// moved. Recovery is left to the frame-time rules once the status falls below the hold, so the
// usual climb waits are the hysteresis. Thresholds come from GOVERNOR.
import { describe, expect, it } from 'vitest'
import { GOVERNOR, QualityGovernor, THERMAL_EARLY_AT, thermalEarly, type QualityLevel } from '../../src/core/quality'
import { params } from '../../shared/params'

const at = (level: QualityLevel, pinned = false) => new QualityGovernor({ level, auto: true, levelPinned: pinned, devicePixelRatio: 1, resolution: 1 })

it('holds level climbs while the device is warm and allows them again once it cools', () => {
  const g = at(2)
  expect(g.climbWaitMs()).not.toBeNull()
  expect(g.noteThermal(GOVERNOR.thermalHoldAt)).toBeNull()
  expect(g.climbWaitMs()).toBeNull()
  g.noteThermal(GOVERNOR.thermalHoldAt - 1)
  expect(g.climbWaitMs()).not.toBeNull()
})

it('drops one level per step into severe and above, keeping what the rung had shed', () => {
  const g = at(3)
  const change = g.noteThermal(GOVERNOR.thermalDropAt)
  expect(change?.reason).toBe('thermal')
  expect(g.level).toBe(2)
  expect(g.thermalDrops).toBe(1)
  // The same status again is not new evidence.
  expect(g.noteThermal(GOVERNOR.thermalDropAt)).toBeNull()
  expect(g.level).toBe(2)
  // A further step drops again; cooling back drops nothing and frees the climb.
  expect(g.noteThermal(GOVERNOR.thermalDropAt + 1)?.level).toBe(1)
  expect(g.noteThermal(0)).toBeNull()
  expect(g.level).toBe(1)
  expect(g.climbWaitMs()).not.toBeNull()
})

it('never moves a hand-pinned level, a level 0, or a governor with automation off', () => {
  expect(at(3, true).noteThermal(GOVERNOR.thermalDropAt + 2)).toBeNull()
  expect(at(0).noteThermal(GOVERNOR.thermalDropAt + 2)).toBeNull()
  const off = at(3); off.setAuto(false)
  expect(off.noteThermal(GOVERNOR.thermalDropAt + 2)).toBeNull()
  expect(off.level).toBe(3)
})

it('caps entry level and render scale before world entry when already at thermal status 3+', () => {
  const hot = new QualityGovernor({ level: 3, auto: true, levelPinned: false, devicePixelRatio: 2, maxRatio: 1.5 })
  expect(hot.settings.pixelRatio).toBe(1.25)
  const drop3 = hot.prepareEntryThermal(GOVERNOR.thermalDropAt)
  expect(drop3?.reason).toBe('thermal')
  expect(hot.level).toBe(2)
  expect(hot.settings.pixelRatio).toBeLessThanOrEqual(1)
  // At status 4+, drop further to Low and scale <= 0.85
  const drop4 = hot.prepareEntryThermal(GOVERNOR.thermalDropAt + 1)
  expect(drop4?.reason).toBe('thermal')
  expect(hot.level).toBe(1)
  expect(hot.settings.pixelRatio).toBeLessThanOrEqual(0.85)
  // Pinned levels stay untouched
  const pinned = new QualityGovernor({ level: 3, auto: true, levelPinned: true, devicePixelRatio: 2, maxRatio: 1.5 })
  expect(pinned.prepareEntryThermal(GOVERNOR.thermalDropAt + 1)).toBeNull()
  expect(pinned.level).toBe(3)
})

describe('the thermal line in the panel and the report (4 December 2026)', () => {
  it('names the status, carries the headroom, and says so plainly where no host reports one', async () => {
    const { thermalText, THERMAL_NAMES } = await import('../../src/core/thermal')
    expect(THERMAL_NAMES).toHaveLength(7)
    expect(thermalText(null)).toBe('Not reported by this browser')
    expect(thermalText(2, NaN)).toBe('moderate (2)')
    expect(thermalText(3, 1.12)).toBe('severe (3), headroom 1.12')
    expect(thermalText(9, 0.5)).toBe('shutdown (9), headroom 0.50')
  })
})

describe('predictive thermal headroom (Android PowerManager.getThermalHeadroom)', () => {
  it('holds level climbs at thermalHeadroomHoldAt and gently eases boosted rungs at thermalHeadroomEaseAt', () => {
    const g = new QualityGovernor({ level: 2, auto: true, devicePixelRatio: 2, maxRatio: 1.5 })
    const baseRung = g.rung
    expect(baseRung).toBeGreaterThan(0)
    // Feed clean 10 ms frames across warmup + climb windows so the governor climbs into a boosted rung
    for (let i = 0; i < 4000; i++) g.sample(10, true)
    expect(g.rung).toBeLessThan(baseRung)
    expect(g.settings.pixelRatio).toBeGreaterThan(1)
    const boostedRung = g.rung
    // Predictive headroom >= 0.90 holds further boosts/climbs even while discrete thermalStatus is still 0
    expect(g.noteThermalHeadroom(GOVERNOR.thermalHeadroomHoldAt)).toBeNull()
    expect(g.climbWaitMs()).toBeNull()
    // At >= 1.0 (throttling imminent within 10 s), gently eases back one boosted rung toward base
    const eased = g.noteThermalHeadroom(GOVERNOR.thermalHeadroomEaseAt)
    expect(eased?.reason).toBe('thermal')
    expect(g.level).toBe(2)
    expect(g.rung).toBe(boostedRung + 1)
    // Cooling back below hold restores climb eligibility
    expect(g.noteThermalHeadroom(0.7)).toBeNull()
    expect(g.climbWaitMs()).not.toBeNull()
  })
})

describe('Android Game Mode', () => {
  it('lets battery mode recover shed quality but holds surplus boosts and automatic level climbs', () => {
    const g = new QualityGovernor({ level: 2, devicePixelRatio: 2, maxRatio: 1.5 })
    const base = g.startRung()
    g.rung = 0
    expect(g.boosted).toBe(true)
    g.setGameMode('battery')
    expect(g.rung).toBe(base)
    expect(g.climbWaitMs()).toBeNull()
    g.rung = base + 1
    expect(g.climbWaitMs()).not.toBeNull()
    g.rung = base
    g.setGameMode('standard')
    expect(g.climbWaitMs()).not.toBeNull()
  })

  it('honors the player cap and thermal holds when performance mode targets faster frames', () => {
    const g = at(1, true)
    const normal = g.targetMs
    g.setGameMode('performance')
    expect(g.targetMs).toBeLessThan(normal)
    g.setFrameCap(1000 / normal)
    expect(g.targetMs).toBe(normal)
    g.noteThermal(GOVERNOR.thermalHoldAt)
    expect(g.climbWaitMs()).toBeNull()
    expect(g.level).toBe(1)
    g.setFrameCap(0)
    g.setAuto(false)
    expect(g.targetMs).toBe(normal)
  })
})

describe('thermalHeadroom 11 s finite cache and native frame-rate voting', () => {
  it('caches finite thermalHeadroom readings for 11 s, retries NaN immediately, and forwards setFrameRate hints', async () => {
    const { THERMAL_HEADROOM_CACHE_MS, resetThermalHeadroomCache, setNativeFrameRate, thermalHeadroom } = await import('../../src/core/thermal')
    const prevWindow = (globalThis as { window?: unknown }).window
    let calls = 0
    let nextValue = Number.NaN
    const rates: number[] = []
    ;(globalThis as { window?: unknown }).window = {
      MiraNative: {
        thermalHeadroom: () => { calls++; return nextValue },
        setFrameRate: (hz: number) => { rates.push(hz) },
      },
    }
    try {
      resetThermalHeadroomCache()
      // Startup NaN must never be cached so subsequent polls retry immediately.
      expect(Number.isNaN(thermalHeadroom(10, 1_000))).toBe(true)
      expect(Number.isNaN(thermalHeadroom(10, 2_000))).toBe(true)
      expect(calls).toBe(2)

      // First finite value is cached for THERMAL_HEADROOM_CACHE_MS (11 s).
      nextValue = 0.72
      expect(thermalHeadroom(10, 3_000)).toBeCloseTo(0.72, 5)
      expect(calls).toBe(3)
      nextValue = 0.99
      expect(thermalHeadroom(10, 3_000 + THERMAL_HEADROOM_CACHE_MS - 1)).toBeCloseTo(0.72, 5)
      expect(calls).toBe(3)

      // After 11 s expires, the next call refreshes from MiraNative.
      expect(thermalHeadroom(10, 3_000 + THERMAL_HEADROOM_CACHE_MS)).toBeCloseTo(0.99, 5)
      expect(calls).toBe(4)

      // Native SurfaceFlinger refresh-rate voting maps 0 (uncapped) -> 120 and deduplicates repeats.
      setNativeFrameRate(60)
      setNativeFrameRate(60)
      setNativeFrameRate(0)
      setNativeFrameRate(0)
      setNativeFrameRate(30)
      expect(rates).toEqual([60, 120, 30])
    } finally {
      resetThermalHeadroomCache()
      if (prevWindow === undefined) delete (globalThis as { window?: unknown }).window
      else (globalThis as { window?: unknown }).window = prevWindow
    }
  })

  it('forwards Android GameState loading/mode transitions with deduplication and plain-browser no-op safety', async () => {
    const { setNativeGameState } = await import('../../src/core/thermal')
    const prevWindow = (globalThis as { window?: unknown }).window
    const states: Array<[boolean, number]> = []
    try {
      // Plain browser (no MiraNative bridge): safe no-op.
      delete (globalThis as { window?: unknown }).window
      expect(() => setNativeGameState(true, 'content')).not.toThrow()
      ;(globalThis as { window?: unknown }).window = {}
      expect(() => setNativeGameState(false, 'gameplay')).not.toThrow()

      // Native bridge present: maps 'content' -> 4, 'gameplay' -> 3, 'none' -> 1 and deduplicates repeats.
      ;(globalThis as { window?: unknown }).window = {
        MiraNative: {
          setGameState: (isLoading: boolean, mode: number) => { states.push([isLoading, mode]) },
        },
      }
      setNativeGameState(true, 'content')
      setNativeGameState(true, 'content')
      setNativeGameState(false, 'gameplay')
      setNativeGameState(false, 'gameplay')
      setNativeGameState(false, 'none')
      setNativeGameState(false, 'none')
      setNativeGameState(true, 'content')
      expect(states).toEqual([
        [true, 4],
        [false, 3],
        [false, 1],
        [true, 4],
      ])
    } finally {
      if (prevWindow === undefined) delete (globalThis as { window?: unknown }).window
      else (globalThis as { window?: unknown }).window = prevWindow
    }
  })
})

// Easing at the first sign of heat (#878, an experiment). The bugs these would catch: the
// experiment changing anything while it is off, shedding again on every repeat of the same
// status until the picture is mush, and running off the end of the ladder.
describe('easing at the first thermal step', () => {
  const on = (run: () => void) => { params.set(thermalEarly.def.id, true); try { run() } finally { params.set(thermalEarly.def.id, false) } }

  it('is off by default, and then the first step changes nothing', () => {
    expect(thermalEarly.def.default).toBe(false)
    const g = new QualityGovernor({ level: 2, devicePixelRatio: 2, maxRatio: 1.5 }), key = g.key
    expect(g.noteThermal(THERMAL_EARLY_AT)).toBeNull()
    expect(g.key).toBe(key)
    expect(g.climbWaitMs()).not.toBeNull()
  })

  it('sheds one step once on first warming, keeps it while warm, and frees it when the device cools', () => on(() => {
    const g = new QualityGovernor({ level: 2, devicePixelRatio: 2, maxRatio: 1.5 })
    const rung = g.rung
    const change = g.noteThermal(THERMAL_EARLY_AT)
    expect(change?.reason).toBe('thermal')
    expect(g.level).toBe(2)
    expect(g.rung).toBe(rung + 1)
    // Good frame times do not win the step back while the device is still warm.
    expect(g.climbWaitMs()).toBeNull()
    for (let i = 0; i < 4000; i++) g.sample(10, true)
    expect(g.rung).toBe(rung + 1)
    // The same status, or the next one short of a drop, is not shed again.
    expect(g.noteThermal(THERMAL_EARLY_AT)).toBeNull()
    expect(g.noteThermal(GOVERNOR.thermalHoldAt)).toBeNull()
    expect(g.rung).toBe(rung + 1)
    g.noteThermal(0)
    expect(g.climbWaitMs()).not.toBeNull()
  }))

  it('leaves the drop at the severe step as it was', () => on(() => {
    const g = at(3)
    expect(g.noteThermal(GOVERNOR.thermalDropAt)?.level).toBe(2)
    expect(g.thermalDrops).toBe(1)
  }))

  it('does nothing with automation off or with nothing left to shed', () => on(() => {
    const off = at(3); off.setAuto(false)
    expect(off.noteThermal(THERMAL_EARLY_AT)).toBeNull()
    const g = new QualityGovernor({ level: 1, devicePixelRatio: 2, maxRatio: 1.5 })
    for (let i = 0; i < 40; i++) { g.noteThermal(0); g.noteThermal(THERMAL_EARLY_AT) }
    expect(g.noteThermal(0)).toBeNull()
    expect(g.noteThermal(THERMAL_EARLY_AT)).toBeNull()
    expect(g.level).toBe(1)
  }))

  const drawn = (g: QualityGovernor) => { const s = g.settings; return [s.pixelRatio, s.post, s.taauScale ?? 0, s.terrainRadius ?? 0] }
  const noMoreThan = (now: number[], held: number[]) => now.every((v, i) => v <= held[i])

  // The bug: with post effects already held off, the next place on the ladder draws the same, so
  // the experiment recorded a shed and the phone drew exactly what it drew before.
  it('sheds something real when post effects are already held off', () => on(() => {
    const g = new QualityGovernor({ level: 3, devicePixelRatio: 2, maxRatio: 1.5 })
    g.setPostActive(true)
    ;(g as unknown as { postHeldOff: boolean }).postHeldOff = true
    const before = drawn(g)
    expect(g.noteThermal(THERMAL_EARLY_AT)?.reason).toBe('thermal')
    const after = drawn(g)
    expect(after).not.toEqual(before)
    expect(noMoreThan(after, before)).toBe(true)
  }))

  // The bug: the hold was a place on the ladder, and the ladder is rebuilt when post effects
  // start or the screen changes, so a warm phone climbed back past the step it had shed.
  it('still holds after the ladder is rebuilt under it', () => on(() => {
    for (const rebuild of [(g: QualityGovernor) => g.setPostActive(true), (g: QualityGovernor) => g.setDevicePixelRatio(3), (g: QualityGovernor) => g.setResolution(0.75)]) {
      const g = new QualityGovernor({ level: 2, devicePixelRatio: 2, maxRatio: 1.5 })
      g.noteThermal(THERMAL_EARLY_AT)
      rebuild(g)
      const held = drawn(g)
      for (let i = 0; i < 6000; i++) g.sample(10, true)
      expect(noMoreThan(drawn(g), held)).toBe(true)
      expect(g.level).toBe(2)
    }
  }))

  // The bug: after slow frames shed further, a recovery that jumps several steps at once landed
  // past the held step, because only the place it started from was checked.
  it('recovers from a further shed only as far as the held step, on every level', () => on(() => {
    for (const level of [1, 2, 3, 4, 5] as QualityLevel[]) for (const post of [false, true]) {
      const g = new QualityGovernor({ level, devicePixelRatio: 2.625, maxRatio: 2.625, levelPinned: true, taauAuto: true, terrainAuto: true })
      if (post) g.setPostActive(true)
      if (!g.noteThermal(THERMAL_EARLY_AT)) continue
      const held = drawn(g)
      for (let i = 0; i < 3000; i++) g.sample(60, true)
      for (let i = 0; i < 30000; i++) { g.sample(8, true); if (!noMoreThan(drawn(g), held)) break }
      expect(noMoreThan(drawn(g), held), `level ${level}, post ${post}`).toBe(true)
    }
  }))
})
