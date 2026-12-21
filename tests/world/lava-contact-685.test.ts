// The lava contact trial (#685). Bugs caught: ground beside a pool or river above the lava sea
// left black against the lava's ember (the owner's Fire seam: the shore glow was keyed to the sea);
// the ground's ember at the wet line not matching the lava's; the sea and a local body both lighting
// one shore (a double count); glow spreading sideways along a level plateau, onto the floor under the
// lava or down a valley below a perched river; a step where a pool's mapped disc ends; the trial on
// by default; the level coming from a body hidden under another; a bank field keeping levels
// written before the trial changed; and the banked ground failing to build with the contact in it.
// Whether the contact shows is judged from matched frames, not here.
import { describe, expect, it } from 'vitest'
import { CONTACT_BELOW_REACH, CONTACT_LATERAL, CONTACT_UNDER, contactAway, contactGlow, contactWeight, lavaContactLocal, shoreProfile } from '../../src/world/terrain/lavaContact'
import { bankAt, BANK_NEAR_CELL, LavaBankField, type BankHit } from '../../src/world/terrain/lavaBanks'
import * as T from 'three/webgpu'
import { params } from '../../shared/params'
import { createTerrainMaterial } from '../../src/world/terrain/material'
import { buildStages, shaderScopeErrors } from '../lib/shaderScope'
import { LAVA_SHORE_CHILL } from '../../src/fx/material'

describe('lava contact trial (#685)', () => {
  it('is off by default', () => {
    expect(lavaContactLocal.def.default).toBe(false)
  })

  it('puts the lava edge ember on the wet line of a pool far above the sea', () => {
    // The base ember only: the cracks, the pulse and the bank's scorch and light come after.
    const ember = LAVA_SHORE_CHILL.contactEmber[0]
    expect(shoreProfile(0)).toBeCloseTo(ember, 3)
    // A pool 18 m above the sea: the sea gives nothing, the local level gives the seam's ember.
    expect(contactGlow(18, 0, contactWeight(0, 0))).toBeCloseTo(ember, 3)
    expect(contactGlow(18, 0, 0)).toBe(0) // the trial off: as shipped
  })

  it('takes the larger of the sea and the local body, never their sum', () => {
    for (const cracks of [0, 1]) {
      expect(contactGlow(0, 0, 1, cracks)).toBeCloseTo(shoreProfile(0, cracks), 9)
      expect(contactGlow(0.5, 2, 1, cracks)).toBeCloseTo(shoreProfile(0.5, cracks), 9)
    }
  })

  it('fades out sideways past the mapped edge, smoothly from inside it', () => {
    expect(contactWeight(0, 0)).toBe(1)
    expect(contactWeight(1e-3, 0)).toBeGreaterThan(0.999)
    expect(contactWeight(CONTACT_LATERAL, 0)).toBe(0)
    let last = 1
    for (let a = 0; a <= CONTACT_LATERAL; a += 0.25) { const w = contactWeight(a, 0.5); expect(w).toBeLessThanOrEqual(last + 1e-9); last = w }
    // Ground high above the level (a hilltop beside the lava) has no glow.
    expect(contactGlow(40, 3, 1, 1)).toBe(0)
  })

  it('counts height over the level as distance, as the shader does', () => {
    expect(contactAway(3, 4)).toBeCloseTo(Math.hypot(3, 2.4), 9)
    expect(contactAway(3, -2)).toBe(3)
    // Dry ground inside a pool's mapped disc, well above its level, is away from the lava.
    expect(contactWeight(contactAway(0, 7), 7)).toBe(0)
    expect(contactWeight(contactAway(0, 2), 2)).toBeLessThan(contactWeight(contactAway(0, 0.5), 0.5))
  })

  it('leaves the floor under the lava and a valley below a perched river unlit', () => {
    expect(contactWeight(0, -CONTACT_UNDER)).toBe(0)
    expect(contactWeight(2, -CONTACT_UNDER)).toBeGreaterThan(0)
    expect(contactWeight(2, -CONTACT_BELOW_REACH)).toBe(0)
  })

  it('leaves no step where a pool disc ends', () => {
    for (const h of [-1, -0.3, -0.1, 0, 0.5]) expect(Math.abs(contactWeight(1e-4, h) - contactWeight(0, h))).toBeLessThan(1e-3)
  })

  it('keeps bankAt\'s nearest edge and reports the visible body\'s level inside lava', () => {
    const sources = { worldSize: 0, discs: [{ x: 0, z: 0, radius: 10, surface: 5 }], strips: [{ points: [{ x: 100, y: 3, z: -20 }, { x: 100, y: 3, z: 20 }], half: 4 }] }
    const hit: BankHit = { distance: 0, dirX: 0, dirZ: 0, surface: 0 }
    bankAt(sources, 4, 0, 28, hit)
    expect(hit.distance).toBe(0); expect(hit.inside).toBeCloseTo(6); expect(hit.insideSurface).toBe(5)
    bankAt(sources, 101, 0, 28, hit)
    expect(hit.inside).toBeCloseTo(3); expect(hit.insideSurface).toBeCloseTo(3)
    bankAt(sources, 13, 0, 28, hit)
    expect(hit.inside).toBe(0); expect(hit.distance).toBeCloseTo(3); expect(hit.surface).toBe(5)
  })

  it('takes the level from the visible body where bodies overlap, in either order', () => {
    // A channel mouth: a river (surface 8) running into a pool below it (surface 5).
    const pool = { x: 0, z: 0, radius: 10, surface: 5 }
    const river = { points: [{ x: 2, y: 8, z: -30 }, { x: 2, y: 8, z: 30 }], half: 3 }
    const hit: BankHit = { distance: 0, dirX: 0, dirZ: 0, surface: 0 }
    for (const sources of [
      { worldSize: 0, discs: [pool], strips: [river] },
      { worldSize: 0, discs: [{ ...pool }], strips: [{ ...river, points: [...river.points].reverse() }] },
    ]) {
      bankAt(sources, 2.5, 0, 28, hit)
      expect(hit.insideSurface).toBe(8)
      expect(hit.inside).toBeCloseTo(2.5)
    }
    // The river below the pool: the pool is seen.
    bankAt({ worldSize: 0, discs: [pool], strips: [{ ...river, points: river.points.map(p => ({ ...p, y: 3 })) }] }, 2.5, 0, 28, hit)
    expect(hit.insideSurface).toBe(5)
    // Two pools at different levels, overlapping, in both orders: the higher one is seen.
    const low = { x: 0, z: 0, radius: 6, surface: 2 }, high = { x: 3, z: 0, radius: 4, surface: 6 }
    for (const discs of [[low, high], [high, low]]) {
      bankAt({ worldSize: 0, discs, strips: [] }, 2, 0, 28, hit)
      expect(hit.insideSurface).toBe(6)
      expect(hit.inside).toBeCloseTo(3)
    }
  })

  it('rewrites each field\'s levels when the trial changes, whichever field is updated first', () => {
    // A river (surface 8) over a pool (surface 5): off, the texel holds the first body found (the
    // pool); on, the visible one (the river).
    const sources = { worldSize: 0, discs: [{ x: 0, z: 0, radius: 10, surface: 5 }], strips: [{ points: [{ x: 2, y: 8, z: -30 }, { x: 2, y: 8, z: 30 }], half: 3 }] }
    const a = new LavaBankField(), b = new LavaBankField()
    // The near layer's level at (2.25, 0.25), read from the field's texture: texel (cell x, cell z)
    // wrapped by the texture's size, four half floats each, the level last.
    const level = (f: LavaBankField) => {
      const size = f.texture.image.width, cell = (v: number) => Math.floor(v / BANK_NEAR_CELL) & (size - 1)
      const data = f.texture.image.data as Uint16Array
      return T.DataUtils.fromHalfFloat(data[(cell(0.25) * size + cell(2.25)) * 4 + 3])
    }
    try {
      a.setSources(sources); b.setSources(sources)
      params.set(lavaContactLocal.def.id, false)
      a.update(0, 0, 1); b.update(0, 0, 1)
      expect([level(a), level(b)]).toEqual([5, 5])
      params.set(lavaContactLocal.def.id, true)
      a.update(0, 0, 1)
      expect(level(a)).toBe(8)
      b.update(0, 0, 1)
      expect(level(b)).toBe(8)
      params.set(lavaContactLocal.def.id, false)
      b.update(0, 0, 1); a.update(0, 0, 1)
      expect([level(a), level(b)]).toEqual([5, 5])
    } finally {
      params.set(lavaContactLocal.def.id, false)
      a.dispose(); b.dispose()
    }
  })

  it('builds the banked ground of a volcanic world, and again after a switch to a world without lava', () => {
    // Banks have sources only on volcanic worlds, which always have a crater lake (lavaPass), so the
    // ground's lava flags are on wherever the contact can act: setLook(look, lavaSea, lavaLake).
    const look = createTerrainMaterial()
    const g = new T.PlaneGeometry(10, 10)
    const n = g.attributes.position.count
    for (const name of ['road', 'cavity', 'volcanic']) g.setAttribute(name, new T.BufferAttribute(new Float32Array(n), 1))
    const mesh = new T.Mesh(g, look.material)
    try {
      const builds = (what: string) => {
        for (const [Builder, lang] of [[T.WGSLNodeBuilder, 'wgsl'], [T.GLSLNodeBuilder, 'glsl']] as const) {
          const stages = buildStages(mesh, Builder)
          expect(shaderScopeErrors(stages.vertex, stages.fragment, lang), `${what} ${lang}`).toEqual([])
        }
      }
      look.setLook(0, false, true, 99999) // volcanic look, water sea, crater lake
      look.setLavaBanks()
      builds('banked volcanic ground')
      // The banks stay latched once added, but non-lava worlds omit bankMap (#796) and build cleanly without the contact.
      look.setLook(3, false, false, 99999)
      builds('banked ground without lava')
    } finally {
      g.dispose(); look.dispose()
    }
  })
})
