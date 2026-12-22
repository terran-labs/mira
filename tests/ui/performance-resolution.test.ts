import { readFileSync } from 'node:fs'
import { afterEach, expect, it, vi } from 'vitest'
import { PerformancePanel } from '../../src/ui/PerformancePanel'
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
    resAutoBtn: { setAttribute: vi.fn(), classList: { toggle: vi.fn() } },
    resValueEl: { textContent: '' }, resSizeEl: { textContent: '' },
    resolutionReset: { set: vi.fn() },
  })
}

afterEach(() => vi.unstubAllGlobals())

it('shows the real phone buffer in the thumb, percentage and size even below the manual range', () => {
  const panel = resolutionRow(1.25, 0.75)
  panel.renderResolution()
  expect(panel.resValueEl.textContent).toBe('42%')
  expect(panel.resolutionRange.value).toBe('42')
  expect(Number(panel.resolutionRange.min)).toBeLessThanOrEqual(42)
  expect(panel.resSizeEl.textContent).toBe(`487 × ${formatInt(1055)} px · Auto reduced from 75%`)

  panel.state.pixelRatio = 2.25
  panel.renderResolution()
  expect(panel.resValueEl.textContent).toBe('75%')
  expect(panel.resolutionRange.value).toBe('75')
  expect(panel.resSizeEl.textContent).toBe(`877 × ${formatInt(1899)} px`)
})

it('previews a manual choice during input and restores the live Auto reading afterward', () => {
  const panel = resolutionRow(2, null)
  panel.renderResolution(0.8)
  expect(panel.resValueEl.textContent).toBe('80%')
  expect(panel.resolutionRange.value).toBe('80')
  panel.renderResolution()
  expect(panel.resValueEl.textContent).toBe('67%')
  expect(panel.resolutionRange.value).toBe('67')
  // A native range with a five-point step would snap 67 to 65.
  expect((67 - Number(panel.resolutionRange.min)) % Number(panel.resolutionRange.step)).toBe(0)
  expect(panel.resSizeEl.textContent).toContain('set by Auto')
})

it('gives the Render resolution label a full-width row above the slider so it never truncates on phones or desktop', () => {
  const css = readFileSync(new URL('../../src/ui/inspector/motion.css', import.meta.url), 'utf8')
  expect(css).toMatch(/\.wi-resolution\s*\{[^}]*grid-template-rows:\s*auto\s+var\(--wi-hit\)\s+auto/)
  expect(css).toMatch(/\.wi-resolution\s+\.wi-label\s*\{[^}]*grid-column:\s*1\s*\/\s*-1/)
})
