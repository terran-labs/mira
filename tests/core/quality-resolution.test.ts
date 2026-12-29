/**
 * A hand-set render resolution follows the display across reloads, level changes and pressure.
 * Auto keeps its independent axis and its display ceiling.
 */
import { afterEach, expect, it, vi } from 'vitest'
import { params } from '../../shared/params'
import { GOVERNOR, LEVELS, QualityController, QualityGovernor, RENDER_RESOLUTION, RESOLUTION_KEY, RESOLUTION_LADDER, RUNG_TIMING, TAAU_HIGH_DPR_FLOOR, buildLadder, maxPixelRatio, renderResolution, type QualityLevel } from '../../src/core/quality'

const LEVEL_LIST = [0, 1, 2, 3, 4, 5] as QualityLevel[]
const DPRS = [0.75, 1, 1.25, 1.5, 2, 3]
const CHOICES: number[] = []
for (let r = RENDER_RESOLUTION.min; r <= RENDER_RESOLUTION.max + 1e-9; r += RENDER_RESOLUTION.step) CHOICES.push(Math.round(r * 100) / 100)

it('draws the chosen fraction of native resolution on every rung at every level', () => {
  for (const level of LEVEL_LIST) for (const dpr of DPRS) for (const post of [false, true]) for (const choice of CHOICES) {
    for (const rung of buildLadder(level, dpr, post, choice)) {
      expect(rung.pixelRatio, `${level} ${dpr} ${choice}`).toBe(Math.round(dpr * choice * 100) / 100)
    }
  }
})

it('keeps the automatic ladder at Auto: the axis below the display or the automatic ceiling, the level starting at its own ratio', () => {
  for (const level of LEVEL_LIST) for (const dpr of DPRS) for (const post of [false, true]) {
    const auto = buildLadder(level, dpr, post, null)
    expect(auto).toEqual(buildLadder(level, dpr, post))
    // The rule, written out (4 December 2026): the axis runs from the display (or the automatic ceiling) down
    // the shared ladder of ratios; the level's own ratio is where it starts, and the rung above the start is a boost.
    const top = Math.min(dpr, Number(maxPixelRatio.value)), start = Math.min(top, LEVELS[level].pixelRatio)
    expect(auto[0].pixelRatio).toBe(top)
    expect(auto.find(rung => rung.kind === 'base')!.pixelRatio).toBe(start)
    const ratios = [...new Set(auto.map(rung => rung.pixelRatio))]
    expect(ratios).toEqual([...new Set([top, start, ...RESOLUTION_LADDER.filter(step => step < top)])].sort((a, b) => b - a))
  }
})

it('sheds effects and levels under pressure while the chosen 75% stays fixed', () => {
  const g = new QualityGovernor({ level: 3, devicePixelRatio: 3, resolution: .75 })
  g.setPostActive(true)
  const ratios = new Set([g.settings.pixelRatio]), reasons = new Set<string>()
  for (let t = 0; t < 60_000; t += 40) {
    const change = g.sample(40)
    if (change) reasons.add(change.reason)
    ratios.add(g.settings.pixelRatio)
  }
  expect(ratios).toEqual(new Set([2.25]))
  expect(reasons).toContain('shed')
  expect(reasons).toContain('level-drop')
  expect(g.settings.post).toBe(0)
  g.setResolution(.8)
  expect(g.settings).toMatchObject({ pixelRatio: 2.4, post: 0 })
  g.setResolution(.75)
  expect(g.settings).toMatchObject({ pixelRatio: 2.25, post: 0 })
  expect(g.restorePostRung()?.settings).toMatchObject({ pixelRatio: 2.25, post: 1 })
  g.setResolution(null)
  expect(g.settings.pixelRatio).toBe(LEVELS[g.level].pixelRatio)
  const slowFrame = g.targetMs * (GOVERNOR.slowFactor + .5)
  for (let t = 0; t < 60_000; t += slowFrame) g.sample(slowFrame)
  expect(g.settings.pixelRatio).toBeLessThan(LEVELS[g.level].pixelRatio)
})

it('honours manual scale through level changes, quality Auto, an automatic ceiling and a display move', () => {
  const g = new QualityGovernor({ level: 3, devicePixelRatio: 3, resolution: .75, maxRatio: 1.5 })
  expect(g.settings.pixelRatio).toBe(2.25)
  for (const level of LEVEL_LIST) {
    g.setManualLevel(level)
    expect(g.settings.pixelRatio).toBe(2.25)
  }
  g.setAuto(false); expect(g.settings.pixelRatio).toBe(2.25)
  g.setAuto(true); expect(g.settings.pixelRatio).toBe(2.25)
  g.setMaxRatio(1); expect(g.settings.pixelRatio).toBe(2.25)
  g.setDevicePixelRatio(2); expect(g.settings.pixelRatio).toBe(1.5)
  g.setDevicePixelRatio(3); expect(g.settings.pixelRatio).toBe(2.25)
})

it('responds to thermal pressure by lowering the level while honouring manual resolution', () => {
  const g = new QualityGovernor({ level: 5, devicePixelRatio: 3, resolution: .75 })
  const drop = g.noteThermal(GOVERNOR.thermalDropAt)
  expect(drop?.reason).toBe('thermal'); expect(g.level).toBeLessThan(5)
  expect(g.settings.pixelRatio).toBe(2.25)
  const entry = g.prepareEntryThermal(GOVERNOR.thermalDropAt + 1)
  expect(entry?.reason).toBe('thermal'); expect(g.level).toBeLessThan(drop!.level)
  expect(g.settings.pixelRatio).toBe(2.25)
})

it('accepts only 50% to 100% in steps, and treats anything else as Auto', () => {
  expect(renderResolution(0.75)).toBe(0.75); expect(renderResolution('0.6')).toBe(0.6)
  expect(renderResolution(0.2)).toBe(0.5); expect(renderResolution(4)).toBe(1); expect(renderResolution(0.73)).toBe(0.75)
  for (const junk of [null, undefined, '', 'auto', NaN, 0, -1, {}]) expect(renderResolution(junk)).toBeNull()
})

// #1459. Pinned Desktop High on the M5, after a 120 Hz loading probe.
function desktopHigh(frameCap: number) {
  const g = new QualityGovernor({ level: 3, levelPinned: true, devicePixelRatio: 2, viewportPixels: 2865 * 1491,
    frameCap, maxRatio: 2, terrainAuto: true, taauAuto: true })
  g.setPostActive(true)
  for (let i = 0; i < 125; i++) g.noteInterval(1000 / 120)
  for (let i = 0; i < 2000; i++) g.sample(25)
  expect(g.rung).toBe(g.ladder.length - 1)
  return g
}

it.each([60, 0])('recovers Desktop High one step at a time at 60 fps after a faster probe (cap %i)', frameCap => {
  const g = desktopHigh(frameCap)
  expect(g.settings.pixelRatio).toBeGreaterThanOrEqual(1)
  expect(g.settings.pixelRatio).toBeLessThan(LEVELS[3].pixelRatio)
  const floor = g.rung
  for (let i = 0; i < 1200; i++) g.sample(1000 / 45)
  expect(g.rung).toBe(floor)
  for (let i = 0; i < 60 * 120 && !g.boosted; i++) {
    const previous = g.rung
    if (g.sample(i % 60 < 5 ? 17.3 : 16.7)) expect(g.rung).toBe(previous - 1)
  }
  expect(g.boosted).toBe(true)
  expect(g.settings.post).toBe(1)
  expect(g.level).toBe(3)
})

it.each([60, 0])('restores the Auto base and climbs back to native after manual 100% and failed retries (cap %i)', frameCap => {
  const g = desktopHigh(frameCap)
  const floor = g.rung
  for (let attempt = 0; attempt < 4; attempt++) {
    for (let i = 0; i < 60 * 50 && g.rung === floor; i++) g.sample(16.7)
    expect(g.rung).toBe(floor - 1)
    for (let i = 0; i < 400 && g.rung !== floor; i++) g.sample(25)
    expect(g.rung).toBe(floor)
  }
  expect(g.climbWaitMs()).toBeGreaterThan(RUNG_TIMING.resolution.climbMs)
  expect(g.climbWaitMs()).toBeLessThanOrEqual(GOVERNOR.maxRecoveryBackoff * RUNG_TIMING.resolution.climbMs)
  g.setResolution(1)
  expect(g.settings).toMatchObject({ pixelRatio: 2, post: 0, taauScale: TAAU_HIGH_DPR_FLOOR })
  for (let i = 0; i < 600; i++) g.sample(16.7)
  g.setResolution(null)
  expect(g.settings).toEqual(g.ladder[g.startRung()])
  expect(g.settings).toMatchObject({ pixelRatio: LEVELS[3].pixelRatio, post: 1 })
  expect(g.levelPinned).toBe(true)
  // The first boost can still be below native. Replay the reported draws through the last output step.
  for (let i = 0; i < 60 * 60 && g.settings.pixelRatio < g.devicePixelRatio; i++) {
    g.sample(i % 60 < 5 ? 17.3 : 16.7)
  }
  expect(g.settings.pixelRatio).toBe(g.devicePixelRatio)
  expect(g.level).toBe(3)
  for (let i = 0; i < 2000; i++) g.sample(25)
  expect(g.rung).toBe(floor)
  expect(g.climbWaitMs()).toBe(RUNG_TIMING.resolution.climbMs)
})

afterEach(() => { vi.unstubAllGlobals(); params.set('gfx.auto', true) })
it('remembers the choice on the device, and Auto forgets it', () => {
  const entries = new Map<string, string>()
  const local = { getItem: (k: string) => entries.get(k) ?? null, setItem: (k: string, v: string) => { entries.set(k, v) }, removeItem: (k: string) => { entries.delete(k) } }
  const boot = () => {
    vi.stubGlobal('window', { localStorage: local, sessionStorage: null, devicePixelRatio: 3, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => true })
    vi.stubGlobal('document', { hidden: false, addEventListener() {}, removeEventListener() {} })
    vi.stubGlobal('navigator', { userAgent: 'anything', maxTouchPoints: 0 })
    vi.stubGlobal('location', { search: '' })
    return new QualityController()
  }
  const first = boot()
  first.setResolution(.75)
  expect(entries.get(RESOLUTION_KEY)).toBe('0.75'); first.dispose()
  const second = boot()
  const setPixelRatio = vi.fn()
  second.attachRenderer({ backend: { isWebGPUBackend: false }, setPixelRatio } as unknown as Parameters<QualityController['attachRenderer']>[0])
  expect(second.getQualityState()).toMatchObject({ resolution: .75, pixelRatio: 2.25 })
  expect(setPixelRatio).toHaveBeenLastCalledWith(2.25)
  expect(second.renderPreset(1, true).pixelRatio).toBe(2.25)
  second.governor.replayLevelBoundary(false); second['apply']()
  expect(second.getQualityState()).toMatchObject({ level: 1, resolution: .75, pixelRatio: 2.25 })
  expect(setPixelRatio).toHaveBeenLastCalledWith(2.25)
  second.setResolution(null)
  expect(entries.has(RESOLUTION_KEY)).toBe(false); second.dispose()
  const automatic = boot()
  expect(automatic.getQualityState().resolution).toBeNull(); automatic.dispose()
})
