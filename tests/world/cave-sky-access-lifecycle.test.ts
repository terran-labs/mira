import { afterEach, describe, expect, it, vi } from 'vitest'
import type { GridFrame } from '../../src/world/terrain/caves/skyAccess'
import {
  beginSkyAccess,
  setSkyAccessGrids,
  skyAccessHere,
  skyAccessSlotsInUse,
  skyAccessTextureState,
} from '../../src/world/terrain/caves/skyAccessNodes'

function frame(ns: number, nt: number, i = 0): GridFrame {
  return {
    x: i * 120,
    z: 0,
    dirX: 1,
    dirZ: 0,
    s0: 0,
    t0: 0,
    ns,
    nt,
    baseY: 0,
    centreX: i * 120 + ns * 0.5,
    centreZ: nt * 0.5,
    radius: Math.hypot(ns, nt),
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
  setSkyAccessGrids([], 0)
})

describe('Cave sky access texture WebGPU lifecycle', () => {
  it('reuses one backing GPU texture across world switches and lobby exits without disposing it', () => {
    const alpine1 = Array.from({ length: 12 }, (_, i) => frame(64, 64, i))
    beginSkyAccess(alpine1, 2048)
    const first = skyAccessTextureState()
    expect(first.texture.name).toBe('Cave sky access')
    expect(first.version).toBeGreaterThan(1)
    const disposeSpy = vi.spyOn(first.texture, 'dispose')

    // Lobby exit (empty frames): clears slots & skyAccessHere without destroying the GPU texture.
    expect(beginSkyAccess([], 0)).toBe(0)
    expect(skyAccessSlotsInUse()).toBe(0)
    expect(skyAccessHere(0, 0, 0)).toBe(1)
    expect(skyAccessTextureState().texture).toBe(first.texture)
    expect(disposeSpy).not.toHaveBeenCalled()

    // Enter Volcanic (8 caves) -> Lobby -> Return to Alpine (15 caves, still fits in 1024x256).
    const volcanic = Array.from({ length: 8 }, (_, i) => frame(56, 56, i))
    beginSkyAccess(volcanic, 2048)
    expect(skyAccessTextureState().texture).toBe(first.texture)
    expect(disposeSpy).not.toHaveBeenCalled()

    beginSkyAccess([], 0)
    const alpine2 = Array.from({ length: 15 }, (_, i) => frame(64, 64, i))
    beginSkyAccess(alpine2, 2048)
    expect(skyAccessTextureState().texture).toBe(first.texture)
    expect(disposeSpy).not.toHaveBeenCalled()
  })

  it('assigns a strictly higher unique version and defers disposal when the atlas must grow', () => {
    const rafQueue: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      rafQueue.push(cb)
      return rafQueue.length
    })

    beginSkyAccess([frame(64, 64)], 2048)
    const before = skyAccessTextureState()
    const disposeSpy = vi.spyOn(before.texture, 'dispose')

    // Force growth beyond the current backing height.
    const huge = Array.from({ length: 40 }, (_, i) => frame(200, 200, i))
    beginSkyAccess(huge, 2048)
    const after = skyAccessTextureState()

    expect(after.texture).not.toBe(before.texture)
    expect(after.version).toBeGreaterThan(before.version)
    // Disposal must not happen synchronously during the swap.
    expect(disposeSpy).not.toHaveBeenCalled()

    // Two animation frames later, the superseded texture is cleanly disposed (zero VRAM leak).
    while (rafQueue.length > 0) rafQueue.shift()!(performance.now())
    expect(disposeSpy).toHaveBeenCalledTimes(1)
  })
})
