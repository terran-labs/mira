import { describe, expect, it } from 'vitest'
import { PerspectiveCamera } from 'three/webgpu'
import { TAAUNode } from '../../src/fx/post/TAAUNode'
import { postAAMode, postCloudScale, postCloudSteps, postSharpen, postTaauScale } from '../../src/fx/post/params'

describe('TAAU and cloud tuning parameters', () => {
  it('registers AA, TAAU, sharpen, and cloud knobs with safe defaults', () => {
    expect(postAAMode.def.default).toBe(0)
    expect(postTaauScale.def.default).toBe(1)
    expect(postSharpen.def.default).toBe(0)
    expect(postCloudScale.def.default).toBe(0.5)
    expect(postCloudSteps.def.default).toBe(24)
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
})
