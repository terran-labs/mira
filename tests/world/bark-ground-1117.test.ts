import * as T from 'three/webgpu'
import { describe, expect, it } from 'vitest'
import { grow as growDesert } from '../../src/world/terrain/biomeFlora/desertSpecies'
import { grow as growMire } from '../../src/world/terrain/mireFlora/flora'
import { bloomGeometry } from '../../src/world/terrain/starBloom/bloomGeometry'
import { createTropicLandMaterial } from '../../src/world/terrain/tropicFlora/tropicMaterial'
import { grow as growTropic } from '../../src/world/terrain/tropicFlora/tropicSpecies'
import { validateShaderMesh } from '../lib/shaderScope'

const LEVELS = ['near', 'middle', 'far'] as const
/** What a mesh marks as bark, for each of its vertices below `height`. */
function footMarks(geo: T.BufferGeometry, height: number, bark: (i: number) => boolean) {
  const at = geo.getAttribute('position')
  let foot = 0, marked = 0
  for (let i = 0; i < at.count; i++) if (at.getY(i) < height) { foot++; if (bark(i)) marked++ }
  return { foot, marked }
}

/** The share of a mesh's surface that is lit at night. */
function litShare(geo: T.BufferGeometry, lit: (i: number) => boolean) {
  const at = geo.getAttribute('position'), index = geo.index!.array
  const [a, b, c] = [new T.Vector3(), new T.Vector3(), new T.Vector3()]
  let all = 0, on = 0
  for (let i = 0; i < index.length; i += 3) {
    const corners = [index[i], index[i + 1], index[i + 2]]
    a.fromBufferAttribute(at, corners[0])
    b.fromBufferAttribute(at, corners[1]).sub(a)
    c.fromBufferAttribute(at, corners[2]).sub(a)
    const area = b.cross(c).length()
    all += area
    on += area * corners.filter(lit).length / 3
  }
  return on / all
}

describe('bark that takes the colour of its ground (#1117)', () => {
  it('marks the whole foot of a tree as bark at every distance, so no trunk keeps its own colour in the ground', () => {
    for (const tier of [0, 1, 2] as const) {
      const feet: [string, T.BufferGeometry, string, (v: number[]) => boolean][] = [
        ['Spire', growMire('spire', tier, 802), 'tissue', (v) => v[2] <= -0.5],
        ['Crown', growMire('crown', tier, 802), 'tissue', (v) => v[2] <= -0.5],
        ['Lantern', growMire('lantern', tier, 802), 'tissue', (v) => v[2] <= -0.5],
        ['Star Bloom', bloomGeometry((['hero', 'mid', 'far'] as const)[tier]), 'vein', (v) => v[2] === -1],
        ['Sunvault', growDesert('Sunvault', tier, 802), 'sap', (v) => v[3] === -1],
        ['Sunscroll', growTropic(0, tier), 'botanics', (v) => v[0] === 0],
        ['Cathedral Fig', growTropic(1, tier), 'botanics', (v) => v[0] === 0],
      ]
      for (const [name, geo, key, isBark] of feet) {
        const a = geo.getAttribute(key)
        const { foot, marked } = footMarks(geo, 0.25, (i) => isBark(Array.from({ length: a.itemSize }, (_, j) => a.getComponent(i, j))))
        expect(foot, `${name} ${LEVELS[tier]}`).toBeGreaterThan(0)
        expect(marked, `${name} ${LEVELS[tier]}`).toBe(foot)
        geo.dispose()
      }
    }
  })

  it('builds a valid Tropic shader on desktop and phone', () => {
    const texel = new T.DataTexture(new Uint8Array([0, 0, 128, 255]), 1, 1)
    for (const phone of [false, true]) {
      const geo = growTropic(0, 2), material = createTropicLandMaterial(texel, phone)
      const mesh = new T.InstancedMesh(geo, material, 1)
      mesh.setMatrixAt(0, new T.Matrix4())
      mesh.setColorAt(0, new T.Color(1, 1, 1))
      expect(validateShaderMesh(mesh), phone ? 'phone' : 'desktop').toEqual([])
      material.dispose()
      geo.dispose()
    }
  })

  // The owner, 24 December 2026: "There should be small glowing sections. The whole surface of every
  // single piece of vegetation shouldn't be omissive." And for the Mire: "Take 3. Hearts and broken veins".
  it('lights only small parts of a Desert or Mire plant at night, and some part of it at every distance', () => {
    for (const tier of [0, 1, 2] as const) {
      // A Desert leaf's veins are lit by what its mark has above 2; a Mire petal's by what it has below 0. The Mire's
      // lantern is a lamp and is left out: its bulbs are half of it.
      const plants: [string, T.BufferGeometry, string, (mark: number) => boolean][] = [
        ...(['Sunvault', 'Ember Harp', 'Dawnwheel', 'Windbells'] as const).map((name): typeof plants[number] =>
          [name, growDesert(name, tier, 802), 'sap', (w) => (w > 0.1 && w <= 1) || w > 2.1]),
        ...(['spire', 'crown', 'lotus', 'pad'] as const).map((name): typeof plants[number] =>
          [name, growMire(name, tier, 802), 'glow', (w) => Math.abs(w) > 0.1]),
        ['Star Bloom', bloomGeometry((['hero', 'mid', 'far'] as const)[tier]), 'night', (w) => Math.abs(w) > 0.1],
      ]
      for (const [name, geo, key, isLit] of plants) {
        const mark = geo.getAttribute(key)
        const lit = litShare(geo, (i) => isLit(mark.getComponent(i, mark.itemSize - 1)))
        expect(lit, `${name} ${LEVELS[tier]}`).toBeGreaterThan(0)
        expect(lit, `${name} ${LEVELS[tier]}`).toBeLessThanOrEqual(0.33)
        geo.dispose()
      }
    }
  })
})
