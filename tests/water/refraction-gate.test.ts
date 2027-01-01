import { afterEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { qualityLevel } from '../../src/core/quality'
import { refractionOn, refractionState, waterRefraction } from '../../src/world/water/refraction'
import { depthEffectsState, depthEffectsUnproven as waterRefractionUnproven, GatedViewportDepthTexture, GatedViewportTexture, midPassCopyAllowed } from '../../src/core/midPassCopy'

/**
 * Refraction copies the frame in the middle of the scene pass. On WebGL 2 that measured 1.5 ms a
 * frame on a phone-sized view, and Low must stay as cheap as before: neither may ever copy.
 */
const webgpu = (target: unknown = {}) => ({ backend: { isWebGPUBackend: true }, getRenderTarget: () => target })
const webgl = (target: unknown = {}) => ({ backend: { isWebGLBackend: true }, getRenderTarget: () => target })

describe('refraction gate', () => {
  const level = qualityLevel.value, strength = waterRefraction.value, unproven = waterRefractionUnproven.value
  afterEach(() => { qualityLevel.value = level; waterRefraction.value = strength; waterRefractionUnproven.value = unproven })

  it('never copies on WebGL 2 or below Medium', () => {
    waterRefraction.value = 1
    for (const l of [0, 1, 2, 3, 4, 5]) {
      qualityLevel.value = l
      expect(refractionOn(webgl())).toBe(false)
      expect(refractionOn(webgpu())).toBe(l >= 2)
    }
    expect(refractionState(webgl())).toBe('off: WebGL 2')
  })

  it('never copies outside a render target or when turned off', () => {
    qualityLevel.value = 3
    waterRefraction.value = 1
    expect(refractionOn(webgpu(null))).toBe(false)
    waterRefraction.value = 0
    expect(refractionOn(webgpu())).toBe(false)
  })

  // The owner on v26.11.2301, an iPhone: dozens of black frames a minute in Mire. Until it is
  // proven there, a phone, a tablet or Safari never breaks the scene pass to copy it.
  it('never copies on a touch device or in WebKit unless the player turns it on', () => {
    qualityLevel.value = 3
    waterRefraction.value = 1
    waterRefractionUnproven.value = false
    for (const device of [{ webkit: true, touch: true }, { webkit: true, touch: false }, { webkit: false, touch: true }]) {
      expect(refractionOn(webgpu(), device)).toBe(false)
      expect(refractionState(webgpu(), device)).toBe('off: not yet proven on this device')
    }
    expect(refractionOn(webgpu(), { webkit: false, touch: false })).toBe(true)
    // By hand it comes on (so a later fix can be tried on a phone), and the strength still turns it off.
    waterRefractionUnproven.value = true
    expect(refractionOn(webgpu(), { webkit: true, touch: true })).toBe(true)
    waterRefraction.value = 0
    expect(refractionOn(webgpu(), { webkit: true, touch: true })).toBe(false)
  })

  // The owner's first black flashes came with bots and lasers on screen: force fields and
  // headlight cones, whose depth reads are the same copy. One gate covers all three.
  it('makes no vehicle depth copy where unproven, unless the player turns it on', () => {
    waterRefractionUnproven.value = false
    for (const device of [{ webkit: true, touch: true }, { webkit: true, touch: false }, { webkit: false, touch: true }]) {
      expect(midPassCopyAllowed(device)).toBe(false)
      expect(depthEffectsState(device)).toBe('off: not yet proven on this device')
    }
    expect(midPassCopyAllowed({ webkit: false, touch: false })).toBe(true)
    waterRefractionUnproven.value = true
    expect(midPassCopyAllowed({ webkit: true, touch: true })).toBe(true)
  })

  it('deduplicates mid-pass colour and depth copies per render target and renderId', () => {
    const targetA = new THREE.RenderTarget(64, 64)
    const targetB = new THREE.RenderTarget(64, 64)
    let activeTarget = targetA
    const copyFramebufferToTexture = vi.fn()
    const renderer = {
      _precompilationState: null,
      getRenderTarget: () => activeTarget,
      getCanvasTarget: () => null,
      copyFramebufferToTexture,
    } as unknown as THREE.Renderer
    const d1 = new GatedViewportDepthTexture(), d2 = new GatedViewportDepthTexture()
    const c1 = new GatedViewportTexture(), c2 = new GatedViewportTexture()
    d1.gate = d2.gate = c1.gate = c2.gate = () => true

    // Same render target + same renderId: only 1 depth copy and 1 colour copy across all nodes.
    d1.updateBefore({ renderer, renderId: 10 } as THREE.NodeFrame)
    d2.updateBefore({ renderer, renderId: 10 } as THREE.NodeFrame)
    c1.updateBefore({ renderer, renderId: 10 } as THREE.NodeFrame)
    c2.updateBefore({ renderer, renderId: 10 } as THREE.NodeFrame)
    expect(copyFramebufferToTexture).toHaveBeenCalledTimes(2)
    expect(d1.getTextureForReference(targetA)).toBe(d2.getTextureForReference(targetA))
    expect(c1.getTextureForReference(targetA)).toBe(c2.getTextureForReference(targetA))

    // Next renderId copies fresh; a second render target keeps its own texture and copies once.
    d1.updateBefore({ renderer, renderId: 11 } as THREE.NodeFrame)
    expect(copyFramebufferToTexture).toHaveBeenCalledTimes(3)
    activeTarget = targetB
    d2.updateBefore({ renderer, renderId: 11 } as THREE.NodeFrame)
    expect(copyFramebufferToTexture).toHaveBeenCalledTimes(4)
    expect(d1.getTextureForReference(targetA)).not.toBe(d2.getTextureForReference(targetB))
    targetA.dispose(); targetB.dispose()
  })

  it('disposes cached mid-pass colour and depth copy textures when their RenderTarget disposes', () => {
    const target = new THREE.RenderTarget(64, 64)
    const colorNode = new GatedViewportTexture()
    const depthNode = new GatedViewportDepthTexture()
    colorNode.gate = depthNode.gate = () => true

    const colorTex = colorNode.getTextureForReference(target)
    const depthTex = depthNode.getTextureForReference(target)
    let colorDisposed = 0
    let depthDisposed = 0
    colorTex.addEventListener('dispose', () => { colorDisposed++ })
    depthTex.addEventListener('dispose', () => { depthDisposed++ })

    const renderer = {
      getRenderTarget: () => target,
      getCanvasTarget: () => null,
      copyFramebufferToTexture: vi.fn(),
    } as unknown as THREE.Renderer
    colorNode.updateReference({ renderer } as THREE.NodeFrame)
    depthNode.updateReference({ renderer } as THREE.NodeFrame)
    expect(colorNode.value).toBe(colorTex)
    expect(depthNode.value).toBe(depthTex)

    // Disposing the render target must dispose both cached copy textures once and clear the cache.
    target.dispose()
    target.dispose()
    expect(colorDisposed).toBe(1)
    expect(depthDisposed).toBe(1)

    // Cloning a node whose last value was the disposed copy must fall back to defaultFramebuffer.
    const clonedColor = colorNode.clone()
    const clonedDepth = depthNode.clone()
    expect(clonedColor.value).not.toBe(colorTex)
    expect(clonedDepth.value).not.toBe(depthTex)

    // Re-requesting for a new target (or re-keyed target) allocates fresh textures cleanly.
    const nextColorTex = colorNode.getTextureForReference(target)
    const nextDepthTex = depthNode.getTextureForReference(target)
    expect(nextColorTex).not.toBe(colorTex)
    expect(nextDepthTex).not.toBe(depthTex)
    target.dispose()
  })
})
