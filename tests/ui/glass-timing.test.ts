import { expect, it, vi } from 'vitest'
import type { WebGPURenderer } from 'three/webgpu'
import { GlassTiming } from '../../src/fx/post/glassTiming'

it('charges both glass blur draws and excludes the shared final composite', async () => {
  const horizontal = { renderTarget: {}, cost: .2 }
  const vertical = { renderTarget: {}, cost: .3 }
  const composite = { renderTarget: null, cost: 12 }
  let cost = 0
  const backend = {
    hasTimestamp: true,
    beginTimer: vi.fn(),
    endTimer: () => Promise.resolve({ delta: cost }),
    beginRender(pass: { cost: number }) { cost = pass.cost },
    finishRender: vi.fn(),
  }
  const renderer = { backend }
  const final = {
    render() {
      for (const pass of [horizontal, vertical, composite]) {
        backend.beginRender(pass)
        backend.finishRender(pass)
      }
    },
  }
  const timing = new GlassTiming()
  timing.monitoring = true
  timing.draw(renderer as unknown as WebGPURenderer, final, [horizontal, vertical])
  await Promise.resolve()
  await Promise.resolve()
  expect(backend.beginTimer).toHaveBeenCalledTimes(2)
  expect(timing.ms).toBeCloseTo(.5)
})
