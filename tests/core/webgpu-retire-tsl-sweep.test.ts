import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import * as THREE from 'three/webgpu'
import { texture } from 'three/tsl'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { GatedViewportTexture } from '../../src/core/midPassCopy'
import { CloudBackdrop } from '../../src/fx/post/CloudBackdrop'
import { FroxelFogNode } from '../../src/fx/post/froxelFog'
import { froxelGrid } from '../../src/fx/post/froxelGrid'
import { FroxelSun } from '../../src/fx/post/froxelSun'
import { TAAUNode } from '../../src/fx/post/TAAUNode'
import { Streak } from '../../src/world/ufo/motion/fx'

function stubRafQueue() {
  const queue: FrameRequestCallback[] = []
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    queue.push(cb)
    return queue.length
  })
  const flushFrame = () => {
    const batch = queue.splice(0, queue.length)
    for (const cb of batch) cb(0)
  }
  return { queue, flushFrame }
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('Deferred WebGPU texture & RenderTarget disposal across live paths', () => {
  it('defers shared GatedViewportTexture disposal by two frames when its reference RenderTarget disposes', () => {
    const { flushFrame } = stubRafQueue()
    const node = new GatedViewportTexture()
    const ref = new THREE.RenderTarget(16, 16)
    const sharedTex = node.getTextureForReference(ref)
    const texDispose = vi.spyOn(sharedTex, 'dispose')

    ref.dispose()
    expect(texDispose).not.toHaveBeenCalled()
    flushFrame()
    expect(texDispose).not.toHaveBeenCalled()
    flushFrame()
    expect(texDispose).toHaveBeenCalledTimes(1)
  })

  it('defers RenderTarget and DepthTexture disposal across CloudBackdrop, TAAUNode, FroxelFogNode, and FroxelSun', () => {
    const { flushFrame } = stubRafQueue()
    const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.5, 500)
    const dummyTex = new THREE.DataTexture(new Uint8Array(4), 1, 1)

    const fakeScenePass = {
      scene: new THREE.Scene(),
      camera,
      getTexture: () => dummyTex,
      getTextureNode: () => texture(dummyTex),
      updateBefore: () => {},
    }
    const backdrop = new CloudBackdrop(fakeScenePass as never, null, true, undefined, false, false)
    const scratch = (backdrop as unknown as { scratch?: THREE.RenderTarget }).scratch!
    const scratchDispose = vi.spyOn(scratch, 'dispose')

    const taau = new TAAUNode(texture(dummyTex), texture(dummyTex), null, camera, 0.75)
    const t0Dispose = vi.spyOn(taau._historyRenderTarget, 'dispose')
    const t1Dispose = vi.spyOn(taau._resolveRenderTarget, 'dispose')

    const froxel = new FroxelFogNode(froxelGrid(4)!, camera, undefined)
    const froxelSpies = froxel.renderTargets.map(rt => vi.spyOn(rt, 'dispose'))

    const sun = new FroxelSun({
      source: { direction: new THREE.Vector3(0, 1, 0), colour: new THREE.Color(1, 1, 1) } as never,
      light: () => null,
      shadowsEnabled: () => false,
      reversedDepth: false,
    })
    const fallbackSpies = ((sun as unknown as { slots: Array<{ fallback: THREE.DepthTexture }> }).slots).map(
      slot => vi.spyOn(slot.fallback, 'dispose'),
    )

    backdrop.dispose()
    taau.dispose()
    froxel.dispose()
    sun.dispose()

    // None of the GPU textures or targets may be destroyed synchronously on the active frame.
    expect(scratchDispose).not.toHaveBeenCalled()
    expect(t0Dispose).not.toHaveBeenCalled()
    expect(t1Dispose).not.toHaveBeenCalled()
    for (const s of froxelSpies) expect(s).not.toHaveBeenCalled()
    for (const s of fallbackSpies) expect(s).not.toHaveBeenCalled()

    flushFrame()
    expect(scratchDispose).not.toHaveBeenCalled()
    expect(t0Dispose).not.toHaveBeenCalled()

    flushFrame()
    expect(scratchDispose).toHaveBeenCalledTimes(1)
    expect(t0Dispose).toHaveBeenCalledTimes(1)
    expect(t1Dispose).toHaveBeenCalledTimes(1)
    for (const s of froxelSpies) expect(s).toHaveBeenCalledTimes(1)
    for (const s of fallbackSpies) expect(s).toHaveBeenCalledTimes(1)
    dummyTex.dispose()
  })
})

describe('TSL shader & VFX non-finite guards', () => {
  it('keeps Streak.place quaternion finite when camera lies collinear with the streak axis', () => {
    const streak = new Streak()
    const camera = new THREE.PerspectiveCamera()
    camera.position.set(0, 0, 0)
    // Tail at (0, 0, 0) and head at (0, 10, 0) puts camera.position === tail and collinear view.
    streak.place(new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 10, 0), 1, 1, camera)
    const q = streak.mesh.quaternion
    expect(Number.isFinite(q.x + q.y + q.z + q.w)).toBe(true)
    expect(q.length()).toBeCloseTo(1, 5)
    // Also test collinear non-zero view vector along +Y.
    camera.position.set(0, 20, 0)
    streak.place(new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 10, 0), 1, 1, camera)
    expect(Number.isFinite(q.x + q.y + q.z + q.w)).toBe(true)
    expect(q.length()).toBeCloseTo(1, 5)
    streak.dispose()
  })

  it('guards zero-length TSL normalize and fractional pow bases across audited shaders', () => {
    const root = resolve(__dirname, '../..')
    const granite = readFileSync(resolve(root, 'src/world/terrain/graniteRock.ts'), 'utf8')
    expect(granite).toContain('r2.y.sub(0.5).add(1e-5)')

    const contact = readFileSync(resolve(root, 'src/fx/post/ContactShadowNode.ts'), 'utf8')
    expect(contact).not.toContain('.normalNode.load(centre).rgb.normalize()')
    expect(contact).toContain('rawN.div(max(rawN.length(), float(1e-5)))')

    const cloudOrbit = readFileSync(resolve(root, 'src/fx/post/cloudOrbit.ts'), 'utf8')
    expect(cloudOrbit).toContain('pow(float(1).sub(a).max(1e-6), k)')

    const ufoFx = readFileSync(resolve(root, 'src/world/ufo/motion/fx.ts'), 'utf8')
    expect(ufoFx).toContain('pow(c.max(0), 0.7)')
    expect(ufoFx).toContain('pow(float(1).sub(a).max(0), 1.6)')
  })
})
