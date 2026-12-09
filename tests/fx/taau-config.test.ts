import { afterEach, describe, expect, it } from 'vitest'
import { PerspectiveCamera } from 'three/webgpu'
import { applyChannelDefaults } from '../../shared/params'
import { presetFor } from '../../src/core/quality'
import { TAAUNode } from '../../src/fx/post/TAAUNode'
import { postAAMode, postCloudScale, postCloudSteps, postSharpen, postTaauPreset, postTaauScale } from '../../src/fx/post/params'

afterEach(() => {
  applyChannelDefaults('production')
})

describe('TAAU and cloud tuning parameters', () => {
  it('registers AA, TAAU, sharpen, and cloud knobs with safe production defaults', () => {
    expect(postTaauPreset.def.default).toBe(true)
    expect(postAAMode.def.default).toBe(0)
    expect(postTaauScale.def.default).toBe(0.75)
    expect(postSharpen.def.default).toBe(0.45)
    expect(postCloudScale.def.default).toBe(0.35)
    expect(postCloudSteps.def.default).toBe(16)
  })

  it('enables Zero-MRT TAAU 0.75x + RCAS 0.45 + lighter clouds on Medium and High on beta while preserving Cinematic and Ultra', () => {
    applyChannelDefaults('beta')
    expect(postTaauPreset.value).toBe(true)
    expect(postSharpen.value).toBe(0.45)

    for (const level of [2, 3] as const) {
      const p = presetFor(level)
      expect(p['post.temporal']).toBe(false)
      expect(p['post.taauScale']).toBe(0.75)
      expect(p['post.cloudScale']).toBe(0.35)
      expect(p['post.cloudSteps']).toBe(16)
    }

    for (const level of [4, 5] as const) {
      const p = presetFor(level)
      expect(p['post.temporal']).toBe(true)
      expect(p['post.taauScale']).toBe(1)
      expect(p['post.cloudScale']).toBe(0.5)
      expect(p['post.cloudSteps']).toBe(24)
    }
  })

  it('clamps TAAU render scale, resizes both ping-pong targets, and applies Halton view offsets', () => {
    const cam = new PerspectiveCamera(60, 16 / 9, 0.1, 1000)
    cam.updateMatrixWorld()
    const fakeNode = { build() {} }
    const node = new TAAUNode(fakeNode, fakeNode, null, cam, 0.75)

    node.setSize(1920, 1080)
    expect(node._historyRenderTarget.width).toBe(1920)
    expect(node._historyRenderTarget.height).toBe(1080)
    expect(node._resolveRenderTarget.width).toBe(1920)
    expect(node._resolveRenderTarget.height).toBe(1080)

    node.setViewOffset(1440, 810)
    expect(cam.view?.enabled).toBe(true)
    expect(cam.view?.fullWidth).toBe(1440)
    expect(cam.view?.fullHeight).toBe(810)
    const firstOffsetX = cam.view?.offsetX
    node.clearViewOffset()
    expect(cam.view?.enabled).toBe(false)

    node.setViewOffset(1440, 810)
    expect(cam.view?.offsetX).not.toBe(firstOffsetX)
    node.clearViewOffset()
    node.dispose()
  })

  it('preserves uvNode when chaining .sample(uv).level(0) on PassTextureNode', async () => {
    const { vec2, float } = await import('three/tsl')
    const cam = new PerspectiveCamera(60, 16 / 9, 0.1, 1000)
    cam.updateMatrixWorld()
    const fakeNode = { build() {} }
    const node = new TAAUNode(fakeNode, fakeNode, null, cam, 0.75)
    const offsetUv = vec2(0.25, 0.75)
    const sampled = node.getTextureNode().sample(offsetUv).level(float(0))
    expect(sampled.uvNode).toBe(offsetUv)
    expect(sampled.levelNode).toBeTruthy()
    node.dispose()
  })
})
