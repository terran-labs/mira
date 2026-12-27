/**
 * With the post effects off the scene is drawn with four samples a pixel instead of one, and a shader that reads the
 * frame's depth has to say so. The bug this catches: the text written for one sample was used again for four, the GPU
 * refused it, and lamp beams, lamp glare and sprites were gone for as long as the effects stayed off (#1446).
 */
import * as THREE from 'three/webgpu'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { depthCopiesDrawnBy, GatedViewportDepthTexture } from '../../src/core/midPassCopy'

describe('a depth copy follows the samples of the frame it reads (#1446)', () => {
  const effects = new THREE.RenderTarget(64, 64), plain = new THREE.RenderTarget(64, 64, { samples: 4 })
  const frame = { currentSamples: 0, target: effects as THREE.RenderTarget }
  const renderer = {
    get currentSamples() { return frame.currentSamples },
    getRenderTarget: () => frame.target, getCanvasTarget: () => null, copyFramebufferToTexture: vi.fn(),
  } as unknown as THREE.Renderer
  const draw = (on: boolean) => { frame.target = on ? effects : plain; frame.currentSamples = on ? 0 : 4 }
  const build = (node: GatedViewportDepthTexture) =>
    node.setup({ renderer, context: {}, getNodeProperties: () => ({}) } as unknown as THREE.NodeBuilder)
  afterEach(() => { depthCopiesDrawnBy(undefined); draw(true) })

  it('asks for its own shader text when the samples change, and for the old one when they change back', () => {
    depthCopiesDrawnBy(renderer)
    const node = new GatedViewportDepthTexture()
    draw(true); const withEffects = node.getCacheKey(true)
    draw(false); const without = node.getCacheKey(true)
    draw(true)
    expect(without).not.toBe(withEffects)
    expect(node.getCacheKey(true)).toBe(withEffects)
  })

  it.each([true, false])('is built against the copy of the target being drawn (copies allowed: %s)', allowed => {
    depthCopiesDrawnBy(renderer)
    const node = new GatedViewportDepthTexture()
    node.gate = () => allowed
    draw(true); node.updateBefore({ renderer, renderId: 1 } as THREE.NodeFrame)
    draw(false); build(node)
    expect(node.value).toBe(node.getTextureForReference(plain))
    // The frame with the effects on goes on reading its own copy.
    draw(true); node.updateBefore({ renderer, renderId: 2 } as THREE.NodeFrame)
    expect(node.value).toBe(node.getTextureForReference(effects))
  })
})
