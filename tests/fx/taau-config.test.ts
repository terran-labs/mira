import { afterEach, describe, expect, it } from 'vitest'
import { PerspectiveCamera, Vector2, Vector3 } from 'three/webgpu'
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
    const { _sceneOffsetUv } = node as unknown as { _sceneOffsetUv: { value: Vector2 } }
    const point = new Vector3(.2, .1, -2)
    const unjittered = point.clone().project(cam)
    const expectSceneOffsetToMatchProjection = () => {
      const jittered = point.clone().project(cam)
      expect(_sceneOffsetUv.value.x).toBeCloseTo((jittered.x - unjittered.x) * .5, 12)
      expect(_sceneOffsetUv.value.y).toBeCloseTo((unjittered.y - jittered.y) * .5, 12)
    }

    node.setSize(1920, 1080)
    expect(node._historyRenderTarget.width).toBe(1920)
    expect(node._historyRenderTarget.height).toBe(1080)
    expect(node._resolveRenderTarget.width).toBe(1920)
    expect(node._resolveRenderTarget.height).toBe(1080)

    node.setViewOffset(1440, 810)
    expect(cam.view?.enabled).toBe(true)
    expect(cam.view?.fullWidth).toBe(1440)
    expect(cam.view?.fullHeight).toBe(810)
    expectSceneOffsetToMatchProjection()
    const firstOffsetX = cam.view?.offsetX
    node.clearViewOffset()
    expect(cam.view?.enabled).toBe(false)
    expect(_sceneOffsetUv.value.toArray()).toEqual([0, 0])

    node.setViewOffset(1440, 810)
    expect(cam.view?.offsetX).not.toBe(firstOffsetX)
    expectSceneOffsetToMatchProjection()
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

  it('settles the raster after a full jitter cycle and resumes sampling as the camera moves', () => {
    const cam = new PerspectiveCamera(60, 16 / 9, 0.1, 1000)
    cam.updateMatrixWorld()
    const fakeNode = { build() {} }
    const node = new TAAUNode(fakeNode, fakeNode, null, cam, 0.75)
    ;(node as unknown as { _validHistory: boolean })._validHistory = true
    const frameOffset = () => {
      node.setViewOffset(1440, 810)
      const offset = [cam.view?.offsetX, cam.view?.offsetY]
      node.clearViewOffset()
      return offset
    }
    const offsets = Array.from({ length: 128 }, frameOffset)
    expect(offsets[0]).not.toEqual(offsets[1])
    expect(offsets.at(-1)).toEqual(offsets.at(-2))
    expect(offsets.at(-1)).not.toEqual([0, 0])
    node.resetHistory()
    expect(frameOffset()).toEqual(offsets.at(-1))
    cam.position.x = 1
    cam.updateMatrixWorld()
    expect(frameOffset()).not.toEqual(offsets.at(-1))
    node.dispose()
  })
})
