import { expect, it, vi } from 'vitest'
import { legacyTier } from '../../src/core/quality'
import { hudGrain, hudScanAllowed, scanHud } from '../../src/ui/hudScan'

const glass = { glassMaterial: 'holodeck', gfx: '2' }
it('reserves grain for desktop High through Ultra with full Holodeck glass and motion', () => {
  for (const quality of [0, 1, 2, 3, 4, 5] as const) {
    const root = { ...glass, gfx: String(legacyTier(quality)) }
    expect(hudScanAllowed(root, { uiFrost: 'on' }, false, false, quality)).toBe(quality >= 3)
    expect(hudScanAllowed(root, {}, false, true, quality)).toBe(false)
  }
  expect(hudScanAllowed(glass, {}, false, false, 2)).toBe(false)
  for (const gfx of ['0', '1', undefined]) expect(hudScanAllowed({ ...glass, gfx }, {}, false, false, 5)).toBe(false)
  for (const glassMaterial of ['flat', 'liquid']) expect(hudScanAllowed({ ...glass, glassMaterial }, {}, false, false, 3)).toBe(false)
  expect(hudScanAllowed({ ...glass, driveGlass: 'shed' }, {}, false, false, 3)).toBe(false)
  expect(hudScanAllowed(glass, { uiFrost: 'off' }, false, false, 3)).toBe(false)
  expect(hudScanAllowed(glass, {}, true, false, 3)).toBe(false)
})

it('loses the left edge first without a straight cut, a solid bright column or pixels that reappear', () => {
  const columns = Array.from({ length: 41 }, (_, x) => Array.from({ length: 64 }, (_, y) => hudGrain(x / 40, y / 64)))
  let previous = columns.map(column => column.map(() => 1))
  for (let step = 0; step <= 32; step++) {
    const frame = columns.map(column => column.map(sample => sample(step / 32)))
    const pixels = frame.flat()
    const coverage = frame.map(column => column.map(p => p.coverage))
    expect(coverage.every((column, x) => column.every((a, y) => a >= 0 && a <= previous[x][y]))).toBe(true)
    if (step === 0 || step === 32) {
      expect(pixels.every(p => p.coverage === (step === 0 ? 1 : 0) && p.light < 1e-10)).toBe(true)
    } else {
      expect(frame.some(column => column.every(p => p.light > 0))).toBe(false)
    }
    if (step === 8 || step === 16 || step === 24) {
      const sum = (column: number[]) => column.reduce((a, b) => a + b)
      expect(sum(coverage[0])).toBeLessThan(sum(coverage.at(-1)!))
      expect(coverage.some(column => column.includes(0) && column.includes(1))).toBe(true)
      expect(pixels.some(p => p.light > 0)).toBe(true)
    }
    previous = coverage
  }
})

it('mirrors the sides, reverses in place and releases every layer on cancellation', () => {
  const layers: { reverse: () => void; cancel: () => void }[] = []
  const animate = vi.fn((_frames: PropertyIndexedKeyframes, _options: KeyframeAnimationOptions) => {
    const layer = { reverse: vi.fn(), cancel: vi.fn() }
    layers.push(layer)
    return layer
  })
  const shell = { dataset: {}, querySelectorAll: () => [{ animate }] } as unknown as HTMLElement
  const rail = { animate, querySelectorAll: () => [{ animate }] } as unknown as HTMLElement
  const scan = scanHud(shell, rail, false, { mask: 'url(mask)', sparks: 'url(sparks)' })
  expect(shell.dataset.hudScan).toBe('out')
  const masks = animate.mock.calls.filter(([keys]) => keys.maskPosition).map(([keys]) => keys)
  const direction = (keys: PropertyIndexedKeyframes) => (keys.maskPosition as string[]).map(s => s.match(/\d+%/)?.[0])
  expect(masks.map(direction)).toEqual([['0%', '100%'], ['100%', '0%']])
  expect(masks[1].maskComposite).toContain('exclude')
  expect(animate.mock.calls.some(([keys]) => 'clipPath' in keys)).toBe(false)
  expect(animate.mock.calls.some(([, options]) => options.pseudoElement === '::after')).toBe(true)
  scan.reverse(true)
  expect(shell.dataset.hudScan).toBe('in')
  scan.cancel()
  expect(shell.dataset.hudScan).toBeUndefined()
  for (const layer of layers) {
    expect(layer.reverse).toHaveBeenCalledOnce()
    expect(layer.cancel).toHaveBeenCalledOnce()
  }
})
