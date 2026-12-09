import { describe, expect, it } from 'vitest'
import { vec4 } from 'three/tsl'
import { FastBloomNode, fastBloom } from '../../src/fx/post/FastBloomNode'

describe('FastBloomNode', () => {
  it('allocates a 4-level Dual-Kawase pyramid with 7 targets total', () => {
    const node = fastBloom(vec4(1, 1, 1, 1), 0.5, 0.4, 3)
    expect(node).toBeInstanceOf(FastBloomNode)
    expect(node._downTargets).toHaveLength(4)
    expect(node._upTargets).toHaveLength(3)
    expect(node.getTextureNode()).toBeDefined()
    node.dispose()
  })

  it('scales pyramid mip dimensions cleanly and clamps to at least 1x1', () => {
    const node = fastBloom(vec4(1, 1, 1, 1), 0.5, 0.4, 3)
    node.setResolutionScale(0.25)
    node.setSize(1920, 1080)
    expect(node._downTargets.map(t => [t.width, t.height])).toEqual([
      [480, 270],
      [240, 135],
      [120, 67],
      [60, 33],
    ])
    expect(node._upTargets.map(t => [t.width, t.height])).toEqual([
      [480, 270],
      [240, 135],
      [120, 67],
    ])

    // Extreme small or zero viewport sizes must never produce zero-sized targets.
    node.setSize(2, 1)
    for (const rt of [...node._downTargets, ...node._upTargets]) {
      expect(rt.width).toBeGreaterThanOrEqual(1)
      expect(rt.height).toBeGreaterThanOrEqual(1)
    }

    // Optional base long-edge cap preserves aspect ratio on high-DPR phones and 4K displays.
    node.setResolutionScale(0.35).setMaxBaseSize(512)
    node.setSize(2243, 1017)
    expect(node._downTargets[0].width).toBe(512)
    expect(node._downTargets[0].height).toBe(231)
    // Smaller viewports below the cap remain untouched.
    node.setSize(1279, 580)
    expect(node._downTargets[0].width).toBe(447)
    expect(node._downTargets[0].height).toBe(203)
    node.dispose()
  })

  it('builds bright, downsample, and upsample materials with Bloom.* names', () => {
    const node = fastBloom(vec4(1, 1, 1, 1), 0.5, 0.4, 3)
    node.setup(null)
    expect(node._highPassFilterMaterial?.name).toBe('Bloom.bright')
    expect(node._separableBlurMaterials).toHaveLength(6)
    expect(node._separableBlurMaterials.map(m => m.name)).toEqual([
      'Bloom.down1',
      'Bloom.down2',
      'Bloom.down3',
      'Bloom.up0',
      'Bloom.up1',
      'Bloom.up2',
    ])
    node.dispose()
  })
})
