import { expect, it, vi } from 'vitest'
import { hudScanAllowed, scanHud } from '../../src/ui/hudScan'

const glass = { glassMaterial: 'holodeck', gfx: '3' }
it('only scans the full Holodeck material when motion is allowed', () => {
  expect(hudScanAllowed(glass, { uiFrost: 'on' }, false)).toBe(true)
  for (const glassMaterial of ['flat', 'liquid']) expect(hudScanAllowed({ ...glass, glassMaterial }, {}, false)).toBe(false)
  for (const gfx of ['0', '1']) expect(hudScanAllowed({ ...glass, gfx }, {}, false)).toBe(false)
  expect(hudScanAllowed({ ...glass, driveGlass: 'shed' }, {}, false)).toBe(false)
  expect(hudScanAllowed(glass, { uiFrost: 'off' }, false)).toBe(false)
  expect(hudScanAllowed(glass, {}, true)).toBe(false)
})

it('reverses the active clip and light together on a quick unlock and releases every layer', () => {
  const layers: { reverse: () => void; cancel: () => void }[] = []
  const animate = vi.fn((_frames: Keyframe[], _options: KeyframeAnimationOptions) => {
    const layer = { reverse: vi.fn(), cancel: vi.fn() }
    layers.push(layer)
    return layer
  })
  const shell = { dataset: {}, querySelectorAll: () => [{ animate }] } as unknown as HTMLElement
  const rail = { animate, querySelectorAll: () => [{ animate }] } as unknown as HTMLElement
  const scan = scanHud(shell, rail, false)
  expect(shell.dataset.hudScan).toBe('out')
  expect(animate.mock.calls.some(([frames]) => 'clipPath' in frames)).toBe(true)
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
