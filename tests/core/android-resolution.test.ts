/**
 * The phone's resolution spiral (issue 445), what must stay true:
 *
 *  - A phone is never driven below a readable resolution: no rung of any level's ladder lies
 *    under the mobile floor. The bug: the owner's phone at 0.6 of a CSS pixel, a fifth of its
 *    panel each way, and left there.
 *  - A level drop gives back resolution; it does not arrive in the lower level still at the floor.
 *  - Resolution comes back: an occasional frame slipping one refresh, which Chrome on Android does
 *    with nothing wrong, does not wipe the headroom, and one borderline second does not either.
 *  - A climb that keeps failing is retried within a bounded wait, never after minutes.
 *  - The desktop's ladder and presets are what they were.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import {
  GOVERNOR, LEVEL_DROP_RESTORE, MOBILE_LEVELS, MOBILE_RECOVERY, MOBILE_RESOLUTION_FLOOR, QualityGovernor, RESOLUTION_LADDER, RUNG_TIMING,
  TAAU_HIGH_DPR_FLOOR, buildLadder, presetCell, presetTaauScale, qualityProfile, resolutionFloor, type QualityLevel,
} from '../../src/core/quality'

const LEVELS_ALL = [0, 1, 2, 3, 4, 5] as QualityLevel[]
const mobile = () => params.set(qualityProfile.def.id, 1)
const desktop = () => params.set(qualityProfile.def.id, 2)
afterEach(() => params.set(qualityProfile.def.id, qualityProfile.def.default))

/** One second of frames at 60 Hz with `slips` of them, spread evenly through it, taking two refreshes. */
function second(g: QualityGovernor, slips: number) {
  let change = null
  const every = slips > 0 ? Math.floor(60 / slips) : Infinity
  for (let i = 0; i < 60; i++) change = g.sample(slips > 0 && i % every === every - 1 && i / every < slips ? 2000 / 60 : 1000 / 60) ?? change
  return change
}
/** A governor past its warm-up, at 60 Hz. */
function warmed(level: QualityLevel, dpr = 2.625) {
  const g = new QualityGovernor({ level, devicePixelRatio: dpr })
  g.setPostActive(true)
  for (let i = 0; i < 60 * 9; i++) g.sample(1000 / 60)
  return g
}
/** Slow frames (40 fps on a 60 Hz target) until the governor has made `count` changes or `seconds` pass. */
function pressure(g: QualityGovernor, seconds: number, until?: (g: QualityGovernor) => boolean) {
  for (let t = 0; t < seconds * 1000; t += 25) { g.sample(25); if (until?.(g)) return true }
  return false
}

describe('the resolution floor on a phone', () => {
  beforeEach(mobile)

  it('is 0.8 of a CSS pixel, and no rung of any level lies under it', () => {
    expect(resolutionFloor()).toBe(MOBILE_RESOLUTION_FLOOR)
    expect(MOBILE_RESOLUTION_FLOOR).toBeGreaterThanOrEqual(0.8)
    for (const level of LEVELS_ALL) for (const dpr of [1, 2, 2.625, 3, 3.5]) for (const post of [false, true]) {
      for (const rung of buildLadder(level, dpr, post)) expect(rung.pixelRatio, `level ${level}, display ${dpr}`).toBeGreaterThanOrEqual(MOBILE_RESOLUTION_FLOOR)
    }
    for (const budget of MOBILE_LEVELS) expect(budget.pixelRatio, budget.name).toBeGreaterThanOrEqual(MOBILE_RESOLUTION_FLOOR)
  })

  it('still has resolution to shed below a level\'s start, down to the floor', () => {
    const ladder = buildLadder(3, 2.625, true)
    expect(ladder.at(-1)!.pixelRatio).toBe(MOBILE_RESOLUTION_FLOOR)
    expect(ladder.filter(r => r.kind === 'resolution' && r.post === 0).length).toBeGreaterThanOrEqual(2)
  })

  it('sheds the effects before any resolution', () => {
    const ladder = buildLadder(3, 2.625, true), base = ladder.findIndex(r => r.kind === 'base')
    expect(ladder[base + 1].kind).toBe('post')
    expect(ladder[base + 1].pixelRatio).toBe(ladder[base].pixelRatio)
  })
})

describe('the desktop is as it was', () => {
  beforeEach(desktop)

  it('keeps the whole axis, down to its own floor', () => {
    expect(resolutionFloor()).toBe(RESOLUTION_LADDER.at(-1))
    expect(buildLadder(3, 2, true).at(-1)!.pixelRatio).toBe(RESOLUTION_LADDER.at(-1))
  })

  it('keeps its presets: the phone\'s cuts are the phone\'s alone', () => {
    expect(presetCell('sky.limbShafts', 3, 'desktop')).toBeUndefined()
    expect(presetCell('light.landShadow', 2, 'desktop')).toBeUndefined()
    expect(presetCell('post.shafts', 2, 'desktop')).toBeUndefined()
  })
})

describe('what a phone\'s levels cost', () => {
  it('High has no shafts in the planet\'s air, and Medium is cheaper than High', () => {
    expect(presetCell('sky.limbShafts', 3, 'mobile')).toBe(0)
    expect(presetCell('sky.limbShafts', 4, 'mobile')).toBeUndefined()
    expect(presetCell('light.landShadow', 2, 'mobile')).toBe(0)
    expect(presetCell('light.landShadow', 3, 'mobile')).toBeUndefined()
    expect(presetCell('post.shafts', 2, 'mobile')).toBe(0)
    expect(presetCell('post.shafts', 3, 'mobile')).toBeUndefined()
  })
})

describe('a level drop on a phone', () => {
  beforeEach(mobile)

  it('keeps the next internal resolution step in reserve when High inherits the reduced terrain radius', () => {
    const g = new QualityGovernor({ level: 4, devicePixelRatio: 2, resolution: 0.75, terrainAuto: true, taauAuto: true })
    g.setPostActive(true)
    expect(pressure(g, 120, x => x.rung === x.ladder.length - 1)).toBe(true)
    expect(g.level).toBe(4)
    const floor = g.settings
    expect(pressure(g, 120, x => x.level < 4)).toBe(true)
    expect(g.level).toBe(3)
    expect(g.settings.pixelRatio).toBe(floor.pixelRatio)
    expect(g.settings.post).toBe(floor.post)
    const higherScales = g.ladder.map(r => r.taauScale!).filter(scale => scale > floor.taauScale!)
    expect(g.settings.taauScale).toBe(higherScales.at(-1) ?? floor.taauScale)
  })

  it('restores a TAAU sharpness step on Cinematic -> High drop at Pixel high-DPR native resolution without re-enabling post', () => {
    const g = new QualityGovernor({ level: 4, devicePixelRatio: 2.625, resolution: 1.0, terrainAuto: true, taauAuto: true })
    g.setPostActive(true)
    expect(pressure(g, 120, x => x.rung === x.ladder.length - 1)).toBe(true)
    expect(g.level).toBe(4)
    expect(g.settings.taauScale).toBe(TAAU_HIGH_DPR_FLOOR)
    expect(g.settings.post).toBe(0)
    expect(pressure(g, 120, x => x.level < 4)).toBe(true)
    expect(g.level).toBe(3)
    expect(g.settings.post).toBe(0)
    expect(g.settings.taauScale).toBeGreaterThan(TAAU_HIGH_DPR_FLOOR)
  })

  it('gives resolution back instead of arriving at the floor', () => {
    const g = warmed(3)
    expect(pressure(g, 120, x => x.level < 3)).toBe(true)
    expect(g.level).toBe(2)
    const ladder = g.ladder, floorRung = ladder.length - 1
    expect(g.settings.pixelRatio).toBeGreaterThan(MOBILE_RESOLUTION_FLOOR)
    expect(g.rung).toBeLessThanOrEqual(floorRung - 1)
    expect(g.rung).toBeGreaterThanOrEqual(g.startRung())
    expect(floorRung - g.rung).toBeLessThanOrEqual(LEVEL_DROP_RESTORE)
    // Resolution comes back; the effects that were shed do not.
    expect(g.settings.post).toBe(0)
  })

  it('on a desktop keeps the resolution it found, as before', () => {
    desktop()
    const g = warmed(3, 2)
    let before = g.settings.pixelRatio
    for (let t = 0; t < 120_000 && g.level === 3; t += 25) { before = g.settings.pixelRatio; g.sample(25) }
    expect(g.level).toBe(2)
    expect(g.settings.pixelRatio).toBe(before)
  })

  it('reaches the floor only by shedding again, and never goes under it at any level', () => {
    const g = warmed(3)
    let least = g.settings.pixelRatio
    // Slow for every level's target, the 30 frame ones too.
    for (let t = 0; t < 600_000; t += 60) { g.sample(60); least = Math.min(least, g.settings.pixelRatio) }
    expect(g.level).toBe(0)
    expect(least).toBeGreaterThanOrEqual(MOBILE_RESOLUTION_FLOOR)
  })
})

describe('resolution coming back', () => {
  beforeEach(mobile)

  /** At High, shed down to the floor, then given frames again. */
  function atFloor() {
    const g = warmed(3)
    pressure(g, 60, x => x.rung === x.ladder.length - 1)
    expect(g.rung).toBe(g.ladder.length - 1)
    expect(g.level).toBe(3)
    return g
  }

  it('climbs under the jitter Chrome on Android shows: a few frames a second slipping one refresh', () => {
    const g = atFloor(), from = g.settings.pixelRatio
    let climbed = false
    // Three or four slipped frames in each second: under the old rule none of these seconds was clean.
    for (let s = 0; s < 40 && !climbed; s++) climbed = second(g, s % 2 ? 4 : 3)?.reason === 'climb'
    expect(climbed).toBe(true)
    expect(g.settings.pixelRatio).toBeGreaterThanOrEqual(from)
  })

  it('does not lose its headroom to one borderline second', () => {
    const g = atFloor()
    for (let s = 0; s < 4; s++) second(g, 0)
    // Five slipped frames: neither clean nor slow.
    second(g, 5)
    let climbed = false
    for (let s = 0; s < 6 && !climbed; s++) climbed = second(g, 0)?.reason === 'climb'
    expect(climbed).toBe(true)
  })

  it('loses it to a second that is really slow', () => {
    const g = atFloor(), rung = g.rung
    for (let s = 0; s < 5; s++) second(g, 0)
    second(g, 20)
    // The climb needs its whole wait again from here.
    let climbedEarly = false
    for (let s = 0; s < 3; s++) climbedEarly ||= second(g, 0)?.reason === 'climb'
    expect(climbedEarly).toBe(false)
    expect(g.rung).toBe(rung)
  })

  it('does not climb on a second with many slipped frames', () => {
    const g = atFloor(), rung = g.rung
    for (let s = 0; s < 60; s++) second(g, 5)
    expect(g.rung).toBe(rung)
  })

  it('waits seconds, not minutes, however often a climb failed', () => {
    const g = atFloor()
    // Climb, fail at once, shed again, many times over.
    for (let round = 0; round < 12; round++) {
      let climbed = false
      for (let s = 0; s < 120 && !climbed; s++) climbed = second(g, 0)?.reason === 'climb'
      expect(climbed, `round ${round}`).toBe(true)
      pressure(g, 20, x => x.rung === x.ladder.length - 1)
    }
    const wait = g.climbWaitMs()!
    expect(wait).toBeLessThanOrEqual(MOBILE_RECOVERY.climbMs * MOBILE_RECOVERY.maxRungBackoff)
    expect(wait).toBeLessThanOrEqual(40_000)
    expect(MOBILE_RECOVERY.climbMs).toBeLessThan(RUNG_TIMING.resolution.climbMs)
  })

  it('recovers taauScale 0.55 -> 0.85 before re-enabling post on Pixel high-DPR mobile and stays sharp while thermally warm', () => {
    const g = new QualityGovernor({ level: 4, ceiling: 4, levelPinned: true, devicePixelRatio: 2.625, resolution: 1.0, terrainAuto: true, taauAuto: true })
    g.setPostActive(true)
    // Shed to Cinematic floor: post=0, terrainRadius=32, taauScale=0.55.
    expect(pressure(g, 120, x => x.rung === x.ladder.length - 1)).toBe(true)
    expect(g.settings).toMatchObject({ post: 0, terrainRadius: 32, taauScale: TAAU_HIGH_DPR_FLOOR })

    // Mark phone thermally warm: terrain must stay at 32, yet sharpness must recover 0.55 -> 0.65 -> 0.75 -> 0.85 with post still 0.
    g.noteThermal(GOVERNOR.thermalHoldAt)
    const trace: Array<{ post: number; taauScale: number; terrainRadius: number }> = []
    for (let s = 0; s < 60; s++) {
      const c = second(g, 0)
      if (c?.reason === 'climb') {
        trace.push({ post: c.settings.post, taauScale: c.settings.taauScale!, terrainRadius: c.settings.terrainRadius! })
      }
    }
    const baseScale = presetTaauScale(4, 'mobile')
    // Sharpness steps up while post remains 0 and terrain stays at 32.
    expect(trace.slice(0, 3)).toEqual([
      { post: 0, taauScale: 0.65, terrainRadius: 32 },
      { post: 0, taauScale: 0.75, terrainRadius: 32 },
      { post: 0, taauScale: baseScale, terrainRadius: 32 },
    ])
    // Only after taauScale reached baseScale (0.85) does post re-enable, while terrain stays at 32 while warm.
    expect(trace[3]).toEqual({ post: 1, taauScale: baseScale, terrainRadius: 32 })
    expect(g.settings.terrainRadius).toBe(32)
    expect(g.climbWaitMs()).toBeNull()

    // Once cooled, terrain radius recovers back to Cinematic's 48.
    g.noteThermal(0)
    for (let s = 0; s < 30; s++) second(g, 0)
    expect(g.settings.terrainRadius).toBeGreaterThanOrEqual(48)
  })

  it('recovers sharpness on Pixel High when post=1 exceeds budget instead of bouncing at 0.55 forever', () => {
    const g = new QualityGovernor({ level: 3, ceiling: 3, levelPinned: true, devicePixelRatio: 2.625, resolution: 1.0, terrainAuto: true, taauAuto: true })
    g.setPostActive(true)
    // Shed to floor: post=0, taauScale=0.55.
    expect(pressure(g, 120, x => x.rung === x.ladder.length - 1)).toBe(true)
    expect(g.settings).toMatchObject({ post: 0, taauScale: TAAU_HIGH_DPR_FLOOR })

    // Simulate mobile GPU where post=0 holds 60 fps even at 0.85, while post=1 takes 25 ms (slow).
    const baseScale = presetTaauScale(3, 'mobile')
    let sawFullSharpnessPostOff = false
    for (let t = 0; t < 45_000; ) {
      const frame = g.settings.post > 0 ? 25 : 1000 / 60
      t += frame
      g.sample(frame)
      if (g.settings.post === 0 && g.settings.taauScale === baseScale) sawFullSharpnessPostOff = true
    }
    expect(sawFullSharpnessPostOff).toBe(true)
    expect(g.settings.taauScale).toBeGreaterThanOrEqual(0.75)
  })
})
