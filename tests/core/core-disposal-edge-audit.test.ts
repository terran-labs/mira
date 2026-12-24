import { afterEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { frameGrabber } from '../../src/core/captureFrame'
import { SubjectMatte } from '../../src/core/captureMatte'
import { applyLens } from '../../src/core/captureLens'
import { Follower } from '../../src/core/cameraRig'
import { LivePhotoCamera, type LivePhotoTerrain } from '../../src/core/livePhotoCamera'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('GpuGrabber and SubjectMatte async readback & WebGPU disposal guards', () => {
  it('GpuGrabber.read rejects cleanly without null.unmap TypeError if disposed mid-mapAsync', async () => {
    let resolveMap!: () => void
    const unmap = vi.fn(() => { throw new Error('already destroyed') })
    const destroy = vi.fn()
    const createBuffer = vi.fn((desc: { label?: string }) => ({
      label: desc.label,
      destroy,
      unmap,
      mapAsync: vi.fn(() => new Promise<void>(resolve => { resolveMap = resolve })),
      getMappedRange: vi.fn(() => new ArrayBuffer(16)),
    }))
    const fakeEncoder = {
      clearBuffer: vi.fn(),
      copyTextureToTexture: vi.fn(),
      copyBufferToBuffer: vi.fn(),
      beginComputePass: vi.fn(() => ({
        setPipeline: vi.fn(),
        setBindGroup: vi.fn(),
        dispatchWorkgroups: vi.fn(),
        end: vi.fn(),
      })),
      finish: vi.fn(() => ({})),
    }
    const fakeDevice = {
      limits: { maxStorageBufferBindingSize: 128 * 1024 * 1024, maxBufferSize: 128 * 1024 * 1024 },
      createTexture: vi.fn(() => ({ createView: vi.fn(() => ({})), destroy: vi.fn() })),
      createBuffer,
      createShaderModule: vi.fn(() => ({})),
      createComputePipeline: vi.fn(() => ({ getBindGroupLayout: vi.fn(() => ({})) })),
      createBindGroup: vi.fn(() => ({})),
      createCommandEncoder: vi.fn(() => fakeEncoder),
      queue: { writeBuffer: vi.fn(), submit: vi.fn() },
    } as unknown as GPUDevice
    const fakeCanvas = {
      getContext: vi.fn(() => ({
        getCurrentTexture: () => ({ width: 2, height: 2, format: 'bgra8unorm' }),
      })),
    } as unknown as HTMLCanvasElement

    const grabber = frameGrabber(fakeCanvas, fakeDevice)
    grabber.add()
    const readPromise = grabber.read('rgba')
    // Dispose while mapAsync is still in flight.
    grabber.dispose()
    resolveMap()
    await expect(readPromise).rejects.toThrow('disposed while mapping')
    expect(unmap).toHaveBeenCalledTimes(1)
  })

  it('SubjectMatte.read rejects cleanly if disposed mid-mapAsync and disposeTargets defers RenderTarget disposal', async () => {
    const rafQueue: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      rafQueue.push(cb)
      return rafQueue.length
    })

    let resolveMap!: () => void
    const unmap = vi.fn()
    const readable = {
      mapAsync: vi.fn(() => new Promise<void>(resolve => { resolveMap = resolve })),
      getMappedRange: vi.fn(() => new ArrayBuffer(16)),
      unmap,
      destroy: vi.fn(),
    }
    const targetDispose = vi.fn()
    const matte = Object.create(SubjectMatte.prototype) as Record<string, unknown>
    matte.target = { dispose: targetDispose }
    matte.bytes = { destroy: vi.fn() }
    matte.boxes = { destroy: vi.fn() }
    matte.readable = readable
    matte.sizeUniform = { destroy: vi.fn() }
    matte.material = { dispose: vi.fn() }
    matte.creatureMaterial = { dispose: vi.fn() }
    matte.pending = { width: 2, height: 2, subjects: [] }

    const readPromise = (matte as unknown as SubjectMatte).read()
    ;(matte as unknown as SubjectMatte).dispose()
    // RenderTarget disposal must be deferred across 2 frames on WebGPU, never synchronous.
    expect(targetDispose).not.toHaveBeenCalled()
    expect(rafQueue.length).toBe(1)
    rafQueue.shift()!(16)
    expect(targetDispose).not.toHaveBeenCalled()
    expect(rafQueue.length).toBe(1)
    rafQueue.shift()!(32)
    expect(targetDispose).toHaveBeenCalledTimes(1)

    resolveMap()
    await expect(readPromise).rejects.toThrow('disposed while mapping')
    expect(unmap).toHaveBeenCalledTimes(1)
  })
})

describe('applyLens non-finite and degenerate input guards', () => {
  it('produces finite offsets and restores camera position when dimensions, lens params, or samples are invalid', () => {
    const camera = new THREE.PerspectiveCamera(40, 16 / 9, 0.1, 5000)
    camera.position.set(4, 5, 6)
    camera.updateProjectionMatrix()
    camera.updateMatrixWorld()

    for (const [w, h, lens] of [
      [0, 0, { sample: [1, 0] as const, fStop: 1.4, sensorMm: 24.89, focus: 10 }],
      [Number.NaN, Number.POSITIVE_INFINITY, { sample: [Number.NaN, Number.NEGATIVE_INFINITY] as const, fStop: Number.NaN, sensorMm: 0, focus: Number.NaN }],
      [1920, 1080, { sample: [0.5, -0.5] as const, fStop: 0, sensorMm: -10, focus: -5 }],
    ] as const) {
      const view = applyLens(camera, lens, w, h)
      expect(Number.isFinite(view.offsetX)).toBe(true)
      expect(Number.isFinite(view.offsetY)).toBe(true)
      expect(Number.isFinite(view.focalMm)).toBe(true)
      expect(Number.isFinite(view.pupilM)).toBe(true)
      expect(Number.isFinite(view.focusM)).toBe(true)
      expect(Number.isFinite(view.infinityBlurPx)).toBe(true)
      expect(Number.isFinite(camera.position.x + camera.position.y + camera.position.z)).toBe(true)
      view.restore()
      expect(camera.position.toArray()).toEqual([4, 5, 6])
    }
  })
})

describe('cameraRig Follower numerical stability and non-finite guards', () => {
  it('stays finite and converges for small smooth values (smooth = 0.001) instead of diverging to Infinity', () => {
    const f = new Follower(0.001)
    const out = new THREE.Vector3()
    const target = new THREE.Vector3(10, 2, -4)
    f.step(0, new THREE.Vector3(0, 0, 0), out)
    f.step(1 / 60, target, out)
    expect(Number.isFinite(out.x + out.y + out.z)).toBe(true)
    expect(out.distanceTo(target)).toBeLessThan(1)
    // Holding the target for one more frame settles cleanly onto it.
    f.step(2 / 60, target, out)
    expect(out.distanceTo(target)).toBeLessThan(1e-4)
  })

  it('snaps cleanly on ultra-small smooth, huge clock jumps, and ignores non-finite targets or times', () => {
    const tiny = new Follower(1e-6)
    const out = new THREE.Vector3()
    tiny.step(0, new THREE.Vector3(0, 0, 0), out)
    tiny.step(1, new THREE.Vector3(5, 6, 7), out)
    expect(out.toArray()).toEqual([5, 6, 7])

    const f = new Follower(0.2)
    f.step(0, new THREE.Vector3(1, 2, 3), out)
    // Huge clock jump (> 10 s) settles immediately instead of iterating millions of sub-steps.
    f.step(1e9, new THREE.Vector3(20, 30, 40), out)
    expect(out.toArray()).toEqual([20, 30, 40])
    // Non-finite target preserves last finite state.
    f.step(1e9 + 0.016, new THREE.Vector3(Number.NaN, 0, Number.POSITIVE_INFINITY), out)
    expect(out.toArray()).toEqual([20, 30, 40])
    // Non-finite time returns target without poisoning internal clock.
    f.step(Number.NaN, new THREE.Vector3(25, 35, 45), out)
    expect(out.toArray()).toEqual([25, 35, 45])
    f.step(1e9 + 0.032, new THREE.Vector3(22, 32, 42), out)
    expect(Number.isFinite(out.x + out.y + out.z)).toBe(true)
  })
})

describe('LivePhotoCamera non-finite guards', () => {
  const flatTerrain: LivePhotoTerrain = {
    heightAt: () => 2,
    wrapSize: 2048,
  }

  it('prevents NaN/Infinity from poisoning position, orientation, or camera near plane', () => {
    const cam = new THREE.PerspectiveCamera(Number.NaN, 16 / 9, 0.2, 2000)
    cam.position.set(Number.NaN, Number.POSITIVE_INFINITY, 0)
    const photo = new LivePhotoCamera()
    photo.enter(cam, flatTerrain, Number.NaN)
    expect(Number.isFinite(photo.position.x + photo.position.y + photo.position.z)).toBe(true)
    expect(photo.position.y).toBeGreaterThanOrEqual(2.6)
    expect(Number.isFinite(photo.fov)).toBe(true)

    // Non-finite axes must never produce NaN via THREE.MathUtils.clamp(NaN, -1, 1).
    photo.setAxes({ forward: Number.NaN, right: Number.POSITIVE_INFINITY, up: Number.NEGATIVE_INFINITY, boost: false })
    photo.step(1 / 60, flatTerrain, 1)
    expect(Number.isFinite(photo.position.x + photo.position.y + photo.position.z)).toBe(true)

    // Non-finite shift, look sensitivity, dt, wrapAnchor, and applyTo clearance stay finite.
    const before = photo.position.clone()
    photo.shift(Number.NaN, Number.POSITIVE_INFINITY)
    expect(photo.position.toArray()).toEqual(before.toArray())
    expect(photo.look(12, -8, Number.NaN)).toBe(false)
    expect(Number.isFinite(photo.yaw + photo.pitch)).toBe(true)

    photo.step(Number.NaN, flatTerrain, Number.NaN, { x: Number.NaN, z: Number.POSITIVE_INFINITY })
    expect(Number.isFinite(photo.position.x + photo.position.y + photo.position.z)).toBe(true)

    photo.applyTo(cam, Number.NaN)
    expect(Number.isFinite(cam.near)).toBe(true)
    expect(cam.near).toBeGreaterThan(0)
    expect(Number.isFinite(cam.position.x + cam.position.y + cam.position.z)).toBe(true)
  })
})
