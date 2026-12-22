import { describe, expect, it } from 'vitest'
import { installOpaqueShadowStrip, isStrictlyOpaqueShadowCaster } from '../../src/core/shadowNodeStrip'

describe('installOpaqueShadowStrip', () => {
  it('strips colorNode on strictly opaque materials while keeping positionNode and depthNode', () => {
    const fakePos = { isNode: true, name: 'curvePosition' }
    const fakeDepth = { isNode: true, name: 'customDepth' }
    const fakeCol = { isNode: true, name: 'proceduralNoise' }
    const renderer = {
      _getShadowNodes: (_m: unknown) => ({ version: 1, colorNode: fakeCol, depthNode: fakeDepth, positionNode: fakePos }),
    }
    installOpaqueShadowStrip(renderer as never)

    const out = renderer._getShadowNodes({ transparent: false, alphaTest: 0 } as never)
    expect(out.colorNode).toBeNull()
    expect(out.positionNode).toBe(fakePos)
    expect(out.depthNode).toBe(fakeDepth)
  })

  it('preserves colorNode on transparent, alphaTest, maskNode, opacityNode, and castShadowNode materials', () => {
    const fakeCol = { isNode: true }
    const cases = [
      { transparent: true },
      { alphaHash: true },
      { alphaTest: 0.5 },
      { alphaMap: {} },
      { alphaTestNode: { isNode: true } },
      { opacityNode: { isNode: true } },
      { maskNode: { isNode: true } },
      { maskShadowNode: { isNode: true } },
      { castShadowNode: { isNode: true } },
      { transmission: 0.5 },
      { transmissionNode: { isNode: true } },
      { backdropNode: { isNode: true } },
    ]
    for (const mat of cases) {
      expect(isStrictlyOpaqueShadowCaster(mat)).toBe(false)
      const renderer = { _getShadowNodes: (_m: unknown) => ({ version: 1, colorNode: fakeCol, depthNode: null, positionNode: null }) }
      installOpaqueShadowStrip(renderer as never)
      expect(renderer._getShadowNodes(mat as never).colorNode).toBe(fakeCol)
    }
  })

  it('does not mutate Three.js cached shadow entries in place when a material later becomes transparent', () => {
    const fakeCol = { isNode: true, name: 'dynamicAlpha' }
    const sharedCacheEntry = { version: 1, colorNode: fakeCol, depthNode: null, positionNode: null }
    const renderer = {
      _getShadowNodes: (_m: unknown) => sharedCacheEntry,
    }
    installOpaqueShadowStrip(renderer as never)

    const material = { transparent: false, alphaTest: 0 }
    const opaqueShadow = renderer._getShadowNodes(material as never)
    expect(opaqueShadow.colorNode).toBeNull()
    expect(sharedCacheEntry.colorNode).toBe(fakeCol)

    // Material toggles transparent without bumping material.version (same cached object returned by Three).
    material.transparent = true
    const transparentShadow = renderer._getShadowNodes(material as never)
    expect(transparentShadow.colorNode).toBe(fakeCol)
  })

  it('is idempotent when installed twice on the same renderer', () => {
    let calls = 0
    const renderer = {
      _getShadowNodes: (_m: unknown) => { calls++; return { version: 1, colorNode: { isNode: true }, depthNode: null, positionNode: null } },
    }
    installOpaqueShadowStrip(renderer as never)
    installOpaqueShadowStrip(renderer as never)
    const out = renderer._getShadowNodes({} as never)
    expect(out.colorNode).toBeNull()
    expect(calls).toBe(1)
  })
})
