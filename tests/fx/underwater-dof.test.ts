import { describe, expect, it } from 'vitest'
import { Matrix4, Texture } from 'three/webgpu'
import { texture, uniform } from 'three/tsl'
import { presetFor, type QualityLevel } from '../../src/core/quality'
import { createUnderwaterDof, underwaterDofAmount, underwaterDofEligible } from '../../src/fx/post/underwaterDof'
import { postUnderwaterDof } from '../../src/fx/post/params'

describe('underwater depth of field', () => {
  it('keeps air and lava clear and obeys the post budget and off control', () => {
    expect(underwaterDofAmount(null, 1, 1, 1)).toBe(0)
    expect(underwaterDofAmount('lava', 1, 1, 1)).toBe(0)
    expect(underwaterDofAmount('water', 1, 0, 1)).toBe(0)
    expect(underwaterDofAmount('water', 1, 1, 0)).toBe(0)
    expect(underwaterDofAmount('water', 0.5, 0.5, 0.5)).toBe(0.125)
    expect(underwaterDofAmount('water', 2, 2, 2)).toBe(1)
  })

  it('does not allocate a blur graph below High or after effects are shed', () => {
    for (const level of [0, 1, 2, 3, 4, 5] as QualityLevel[]) {
      expect(underwaterDofEligible(level, false)).toBe(false)
      expect(underwaterDofEligible(level, true)).toBe(level >= 3)
      expect(presetFor(level)[postUnderwaterDof.def.id]).toBe(level < 3 ? 0 : postUnderwaterDof.def.default)
    }
  })

  it('parks both half-resolution targets together and retains their identities when reactivated', () => {
    const color = new Texture(), depth = new Texture()
    const effect = createUnderwaterDof(texture(color), texture(depth), { projInv: uniform(new Matrix4()) }, {
      amount: uniform(0), clarity: uniform(20), visibility: uniform(38), radius: uniform(1),
    })
    const targets = effect.passes.map(pass => pass.renderTarget)
    try {
      effect.update(false)
      for (const pass of effect.passes) {
        expect(pass.autoUpdate).toBe(false)
        expect(pass.getResolutionScale()).toBe(0.5)
        expect(pass.renderTarget?.depthBuffer).toBe(false)
      }
      effect.update(true)
      expect(effect.passes.map(pass => pass.renderTarget)).toEqual(targets)
      expect(effect.passes.every(pass => pass.autoUpdate)).toBe(true)
    } finally {
      for (const pass of effect.passes) pass.dispose()
      color.dispose()
      depth.dispose()
    }
  })
})
