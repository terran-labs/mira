import { describe, expect, it } from 'vitest'
import { Group, Matrix4, PerspectiveCamera, Vector2, Vector3, Vector4 } from 'three/webgpu'
import type { Vehicle } from '../../src/vehicles/Vehicle'
import { TAAUNode } from '../../src/fx/post/TAAUNode'

describe('TAAU', () => {
  it.each([19.93, 80, 110])('keeps a rolled waterline on the same ray at %s degrees after scale rounding', fov => {
    const cam = new PerspectiveCamera(fov, 2040 / 1153, .5, 20000)
    cam.position.set(59.7, 49, -325.8)
    cam.rotation.set(.2, .86, .35, 'YXZ')
    cam.updateMatrixWorld()
    const node = new TAAUNode({}, {}, null, cam, .65)
    const offset = (node as unknown as { _sceneOffsetUv: { value: Vector2 } })._sceneOffsetUv
    const ray = new Vector3(.91, -.4, 0).unproject(cam)
    for (let i = 0; i < 8; i++) {
      node.setViewOffset(Math.round(3060 * .65), Math.round(1729 * .65))
      const p = ray.clone().project(cam)
      expect(p.x - 2 * offset.value.x).toBeCloseTo(.91, 8)
      expect(p.y + 2 * offset.value.y).toBeCloseTo(-.4, 8)
      node.clearViewOffset()
      expect(cam.aspect).toBeCloseTo(2040 / 1153, 12)
    }
    node.dispose()
  })

  it('tracks a rigid turn, excludes the contact plane and drops history on reseats and swaps', () => {
    const cam = new PerspectiveCamera(60, 1, .1, 100)
    const node = new TAAUNode({}, {}, null, cam, .75)
    const car = { object: new Group(), teleportSeq: 0, reseatSeq: 0, restHeight: () => .7,
      standingPlan: () => ({ beam: 1, nose: 2, tail: 2, top: 1 }) }
    node.playerVehicle = () => car as unknown as Vehicle
    const state = node as unknown as {
      _validHistory: boolean, clipToBody: { value: Matrix4 }, oldBodyToClip: { value: Matrix4 },
      boxCenter: { value: Vector3 }, boxRadius: { value: Vector3 }
      bodyRect: { value: Vector4 }
    }
    const draw = () => {
      cam.updateMatrixWorld()
      node.setViewOffset(600, 600)
      node.clearViewOffset()
    }
    car.object.position.z = -10
    draw()
    const corner = new Vector3(1, 1, 2)
    const old = corner.clone().applyMatrix4(car.object.matrixWorld).project(cam)
    state._validHistory = true
    cam.position.x = 1
    car.object.position.z = -12
    car.object.rotation.y = .2
    draw()
    expect(state._validHistory).toBe(true)
    const screen = corner.clone().applyMatrix4(car.object.matrixWorld).project(cam)
    const rect = state.bodyRect.value
    expect(rect.x).toBeLessThan(.5 + screen.x / 2)
    expect(rect.z).toBeGreaterThan(.5 + screen.x / 2)
    expect(rect.y).toBeLessThan(.5 - screen.y / 2)
    expect(rect.w).toBeGreaterThan(.5 - screen.y / 2)
    const local = screen.applyMatrix4(state.clipToBody.value)
    expect(local.distanceTo(corner)).toBeLessThan(1e-8)
    expect(local.applyMatrix4(state.oldBodyToClip.value).distanceTo(old)).toBeLessThan(1e-8)
    expect(state.boxCenter.value.y - state.boxRadius.value.y).toBeGreaterThan(-car.restHeight())
    car.object.visible = false
    draw()
    expect(rect.x).toBeGreaterThan(rect.z)
    for (const change of [() => car.reseatSeq++, () => car.teleportSeq++, () => { car.object = new Group() }]) {
      state._validHistory = true
      change()
      draw()
      expect(state._validHistory).toBe(false)
    }
    node.dispose()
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
