import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { compactStatusLine, PerformancePanel } from '../../src/ui/PerformancePanel'
import { formatInt } from '../../src/ui/formatNumber'

function resolutionRow(pixelRatio: number, resolution: number | null) {
  vi.stubGlobal('innerWidth', 390)
  vi.stubGlobal('innerHeight', 844)
  const range = { min: '50', step: '5', value: '75', matches: () => false }
  // A range keeps keyboard focus after release. Focus alone must not freeze the thumb.
  vi.stubGlobal('document', { activeElement: range })
  return Object.assign(Object.create(PerformancePanel.prototype), {
    state: { devicePixelRatio: 3, pixelRatio, resolution },
    resolutionRange: range,
    resRow: { classList: { toggle: vi.fn() } },
    resAutoSwitch: { set: vi.fn() },
    resManualEl: { hidden: true },
    resValueEl: { textContent: '' }, resSizeEl: { textContent: '' },
    resolutionReset: { set: vi.fn() },
  })
}

afterEach(() => vi.unstubAllGlobals())

it('shows the real phone buffer and reveals the manual slider when Auto resolution is off', () => {
  const panel = resolutionRow(1.25, 0.75)
  panel.renderResolution()
  expect(panel.resAutoSwitch.set).toHaveBeenLastCalledWith(false)
  expect(panel.resManualEl.hidden).toBe(false)
  expect(panel.resValueEl.textContent).toBe('42%')
  expect(panel.resolutionRange.value).toBe('42')
  expect(Number(panel.resolutionRange.min)).toBeLessThanOrEqual(42)
  expect(panel.resSizeEl.textContent).toBe(`487 × ${formatInt(1055)} px · Auto reduced from 75%`)

  panel.state.pixelRatio = 2.25
  panel.renderResolution()
  expect(panel.resManualEl.hidden).toBe(false)
  expect(panel.resValueEl.textContent).toBe('75%')
  expect(panel.resolutionRange.value).toBe('75')
  expect(panel.resSizeEl.textContent).toBe(`877 × ${formatInt(1899)} px`)
})

it('hides the manual slider when Auto resolution is on and restores live Auto reading after preview', () => {
  const panel = resolutionRow(2, null)
  panel.renderResolution(0.8)
  expect(panel.resAutoSwitch.set).toHaveBeenLastCalledWith(false)
  expect(panel.resManualEl.hidden).toBe(false)
  expect(panel.resValueEl.textContent).toBe('80%')
  expect(panel.resolutionRange.value).toBe('80')
  panel.renderResolution()
  expect(panel.resAutoSwitch.set).toHaveBeenLastCalledWith(true)
  expect(panel.resManualEl.hidden).toBe(true)
  expect(panel.resValueEl.textContent).toBe('67%')
  expect(panel.resolutionRange.value).toBe('67')
  // A native range with a five-point step would snap 67 to 65.
  expect((67 - Number(panel.resolutionRange.min)) % Number(panel.resolutionRange.step)).toBe(0)
  expect(panel.resSizeEl.textContent).toBe(`67% · 780 × ${formatInt(1688)} px`)

  // A governor change can move below the manual slider's minimum without a toggle.
  panel.state.pixelRatio = 1.25
  panel.renderResolution()
  expect(panel.resManualEl.hidden).toBe(true)
  expect(panel.resSizeEl.textContent).toBe(`42% · 487 × ${formatInt(1055)} px`)
  panel.state.resolution = 0.75
  panel.state.pixelRatio = 2.25
  panel.renderResolution()
  expect(panel.resManualEl.hidden).toBe(false)
  expect(panel.resValueEl.textContent).toBe('75%')
  expect(panel.resSizeEl.textContent).toBe(`877 × ${formatInt(1899)} px`)
})

it('places Auto quality, Auto resolution (with conditional manual slider), and Frame rate cap in exact order (#1353)', () => {
  const src = readFileSync(new URL('../../src/ui/PerformancePanel.ts', import.meta.url), 'utf8')
  const resIdx = src.indexOf('class="wi-resolution"')
  const capIdx = src.indexOf('class="wi-framecap"')
  expect(resIdx).toBeGreaterThan(-1)
  expect(capIdx).toBeGreaterThan(resIdx)
  expect(src).toContain("createSwitch('Auto resolution'")
  const css = readFileSync(new URL('../../src/ui/performance-panel.css', import.meta.url), 'utf8')
  expect(css).toMatch(/\.performance-card\s+\.wi-resolution\s*>\s*\.wi-res-manual\[hidden\]\s*\{[^}]*display:\s*none/)
  expect(css).toMatch(/\.performance-res-head\s*\{[^}]*justify-content:\s*space-between/)
  expect(css).toMatch(/\.performance-card\s+\.wi-resolution\s+input\[type="range"\]\s*\{[^}]*width:\s*100%/)
})

describe('Settings top polish (#1333)', () => {
  it('formats a quiet single-line player status while guarding non-finite target FPS', () => {
    expect(compactStatusLine({ name: 'High', auto: true, pinned: false, easing: null, targetFps: 60 })).toBe('Auto · aiming for 60 fps')
    expect(compactStatusLine({ name: 'High', auto: true, pinned: false, easing: 'terrain', targetFps: 60 })).toBe('Auto · 60 fps · terrain trimmed')
    expect(compactStatusLine({ name: 'High', auto: true, pinned: false, easing: 'resolution', targetFps: 60 })).toBe('Auto · 60 fps · resolution scaled')
    expect(compactStatusLine({ name: 'High', auto: true, pinned: false, easing: 'post', targetFps: 60 })).toBe('Auto · 60 fps · post trimmed')
    expect(compactStatusLine({ name: 'High', auto: true, pinned: true, easing: null, targetFps: 60 })).toBe('Pinned at High · aiming for 60 fps')
    expect(compactStatusLine({ name: 'Ultra', auto: false, pinned: false, easing: null, targetFps: 60 })).toBe('Manual · Ultra · capped at 60 fps')
    expect(compactStatusLine({ name: 'High', auto: true, targetFps: Number.NaN })).toBe('Auto')
    expect(compactStatusLine({ name: 'High', auto: true, targetFps: Number.POSITIVE_INFINITY })).toBe('Auto')
  })

  it('syncs the level readout and frame rate cap pills during renderQualityDom without step-meter dashes (#1333, #1353)', () => {
    vi.stubGlobal('innerWidth', 1280)
    vi.stubGlobal('innerHeight', 800)
    vi.stubGlobal('document', { activeElement: null })
    const makeBtn = (hz: number) => {
      const attrs = new Map<string, string>()
      const classes = new Set<string>()
      return {
        hz,
        attrs,
        classes,
        button: {
          classList: {
            toggle: (name: string, force?: boolean) => {
              const on = force ?? !classes.has(name)
              if (on) classes.add(name); else classes.delete(name)
              return on
            },
          },
          setAttribute: (k: string, v: string) => attrs.set(k, v),
        },
      }
    }
    const capButtons = [30, 60, 90, 0].map(makeBtn)
    const panel = Object.assign(Object.create(PerformancePanel.prototype), {
      quality: {
        qualityLevels: [
          { index: 0, name: 'Minimal' },
          { index: 1, name: 'Low' },
          { index: 2, name: 'Medium' },
          { index: 3, name: 'High' },
          { index: 4, name: 'Cinematic' },
          { index: 5, name: 'Ultra' },
        ],
      },
      select: { value: '' },
      capSelect: { value: '' },
      capButtons,
      levelOfEl: { textContent: '' },
      downBtn: { disabled: false },
      upBtn: { disabled: false },
      auto: { set: vi.fn() },
      autoReset: { set: vi.fn() },
      resetAllBtn: { textContent: '', disabled: false },
      renderResolution: vi.fn(),
      renderStatus: vi.fn(),
      fineIds: () => [],
      shown: '',
    })

    panel.renderQualityDom({
      level: 3,
      name: 'High',
      auto: true,
      pinned: false,
      rung: 0,
      rungs: 4,
      easing: null,
      boosted: false,
      ceiling: 5,
      postTier: 'lite',
      overrides: {},
      preset: {},
      presetIds: [],
      devicePixelRatio: 2,
      pixelRatio: 1.25,
      resolution: null,
      frameCap: 60,
    })

    expect(panel.levelOfEl.textContent).toBe('Level 4 of 6')
    expect(capButtons.map(b => b.classes.has('is-on'))).toEqual([false, true, false, false])
    expect(capButtons.map(b => b.attrs.get('aria-pressed'))).toEqual(['false', 'true', 'false', 'false'])
    expect(panel.capSelect.value).toBe('60')
  })

  it('houses High-res distance and Auto-optimize terrain detail inside Advanced LOD and technical detail inside Diagnostics', () => {
    const src = readFileSync(new URL('../../src/ui/PerformancePanel.ts', import.meta.url), 'utf8')
    expect(src).toContain('inspector.fold(name, terrainAdvancedRows.length + 2')
    expect(src).toContain('advanced.append(distance.row, auto)')
    expect(src).toContain('terrain.append(advanced)')
    const diagStart = src.indexOf('performance-diagnostics')
    const detailIdx = src.indexOf('class="performance-quality-detail"')
    expect(diagStart).toBeGreaterThan(-1)
    expect(detailIdx).toBeGreaterThan(diagStart)
    const css = readFileSync(new URL('../../src/ui/performance-panel.css', import.meta.url), 'utf8')
    expect(css).toMatch(/\.wi-group\s+\.wi-row\.terrain-distance\s*\{[^}]*padding-inline-start:\s*12px/)
  })
})
