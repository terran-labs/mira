import { describe, expect, it } from 'vitest'
import { sampleMushroomBend } from '../../src/world/terrain/mushroomBend'
import { buildGrottoShroom, buildGrottoContactShape, grottoNeckHeight, GROTTO_LODS } from '../../src/world/terrain/grottoShapes'

describe('a bent mushroom grows from a fixed upright root', () => {
  const sample = (h: number, a: number, t: number) => {
    const p = { height: 0, offset: 0, angle: 0 }
    sampleMushroomBend(h, a, t, p)
    return p
  }

  it('keeps the soil fixed, flexes through the middle and carries the cap on the tangent', () => {
    for (const angle of [-1.1, -.4, .4, 1.1]) {
      const h = 4, root = sample(h, angle, 0), mid = sample(h, angle, .5), tip = sample(h, angle, 1)
      expect(Math.abs(root.offset) + root.height + Math.abs(root.angle)).toBe(0)
      expect(Math.abs(mid.offset)).toBeLessThan(Math.abs(tip.offset) / 2)
      expect(Math.abs(mid.angle)).toBeGreaterThan(0)
      expect(tip.angle).toBeCloseTo(angle, 12)
      for (const t of [.01, .3, .6, .999]) {
        const a = sample(h, angle, t - .0001), b = sample(h, angle, t + .0001)
        expect(Math.atan2(b.offset - a.offset, b.height - a.height)).toBeCloseTo(sample(h, angle, t).angle, 8)
      }
      expect(sample(h, 0, .5)).toEqual({ height: h / 2, offset: 0, angle: 0 })
    }
  })

  it('takes the contact crown from the drawn skin and its shaft from soil to the drawn neck', () => {
    for (const style of [0, 1, 2]) for (const variant of [0, 1, 2]) {
      const { shape, profile } = buildGrottoContactShape(style, variant, 17)
      const cap = new Set<string>()
      for (let i = shape.parts[2]; i < shape.parts[3]; i++)
        cap.add(shape.position.subarray(i * 3, i * 3 + 3).join(','))
      for (let i = 0; i < profile.capHull.length; i += 3)
        expect(cap.has(profile.capHull.subarray(i, i + 3).join(','))).toBe(true)
      expect(profile.foot[1]).toBeCloseTo(0)
      expect(profile.mid[1]).toBeCloseTo(profile.neck[1] / 2)
      expect(profile.neck[1]).toBeCloseTo(grottoNeckHeight(style, variant, 17))
    }
  })

  it('keeps every cap vertex on the same neck as its colliders through all four detail levels', () => {
    for (const style of [0, 1, 2]) for (const variant of [0, 1, 2]) {
      const seed = 17, neck = Math.fround(grottoNeckHeight(style, variant, seed))
      for (let lod = 0; lod < GROTTO_LODS; lod++) {
        const shape = buildGrottoShroom(style, variant, seed, lod)
        let cap = 0, neckRing = 0, stem = 0
        const necks = new Set<number>()
        for (let i = 0; i < shape.bio.length; i += 4) {
          necks.add(shape.bio[i + 2])
          if (shape.bio[i] >= 1) cap++
          else if (shape.bio[i] > .64) neckRing++
          else stem++
        }
        expect(necks).toEqual(new Set([neck]))
        expect(Math.min(stem, neckRing, cap)).toBeGreaterThan(0)
      }
    }
  })
})
