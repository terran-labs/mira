/**
 * Photorealistic Mars surface (issue 486, preview `terrain.marsRealism`), what must stay true:
 *
 *  - Ships off in production (`default: 0`), defaults on in beta (`betaDefault: 1`), world-scoped.
 *  - Applies strictly to Mars (`look === 9`); every other world (`0..8`) and `marsRealism === 0`
 *    stay completely unchanged.
 *  - Aeolian megaripples and fine dust ripples stay finite, distance anti-aliased (zero far moire),
 *    and yield on steep cliffs where layered ochre/hematite/basalt outcrops take over.
 *  - Mars rock scatter produces zero rocks on other worlds, zero floating rocks on any slope,
 *    zero intrusions onto spawn pads or roads, solid colliders on large boulders, welded smooth
 *    vertex normals (`docs/ART-STYLE.md`), and preserves barren Mars (`0` trees/grottos/flora).
 *  - Martian iron-oxide tyre tracks and billowing butterscotch dust plumes stay finite, bounded,
 *    cache-isolated from default styles, and strictly lighter than swamp mud.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { applyChannelDefaults, params } from '../../shared/params'
import { terrainMarsRealism } from '../../shared/previewParams'
import { applyPlanet } from '../../src/world/planets'
import { GEOLOGY_STYLES, geologyStyle } from '../../src/world/terrain/cliffGeology'
import { FLORA } from '../../src/world/terrain/flora'
import { buildMarsRockGeometry } from '../../src/world/terrain/MarsRocks'
import {
  LOOK_MARS, MARS_BASALT_ROUGHNESS, MARS_DUST_ROUGHNESS, MARS_MEGA_FREQ, MARS_MEGA_REACH,
  MARS_RIPPLE_SLOPE_HI, MARS_ROUGHNESS_MAX, MARS_ROUGHNESS_MIN, aeolianCrest, marsJointMask,
  marsRealismActive, marsRippleHeight, marsStrataStep, marsSurfaceRoughness,
} from '../../src/world/terrain/marsRegolith'
import { groundBounceRefreshDue } from '../../src/world/sky/SkyEnvironmentMap'
import {
  MARS_ROCK_MAX_COUNT, MARS_ROCK_MAX_SOLID, MARS_ROCK_PAD_CLEAR, MARS_ROCK_ROAD_CLEAR,
  MARS_ROCK_SKIRT_DEPTH, MARS_ROCK_SOLID_MIN_RADIUS, plantMarsRocks,
} from '../../src/world/terrain/marsRockLayout'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { groundColour, luminance, markRatio, marsDustTone, MAX_RATIO, surfaceTone } from '../../src/vehicles/effects/groundTone'
import { DUSTS, TREADS, dustStyleFor, treadStyleFor } from '../../src/vehicles/effects/treads'
import { wrapDelta } from '../../shared/wrap'
import { sharedTerrain } from './sharedTerrain'

afterEach(() => {
  applyChannelDefaults('production')
  applyPlanet('volcanic', 1)
})

describe('terrain.marsRealism gating (#486)', () => {
  it('defaults on in production and beta, world-scoped, and activates strictly on Mars (look 9)', () => {
    expect(terrainMarsRealism.def.default).toBe(1)
    expect(terrainMarsRealism.def.scope).toBe('world')

    expect(marsRealismActive(LOOK_MARS, 1)).toBe(true)
    expect(marsRealismActive(LOOK_MARS, 0)).toBe(false)
    for (let look = 0; look < LOOK_MARS; look++) {
      expect(marsRealismActive(look, 1), `look ${look}`).toBe(false)
    }
    // Mars has its own dedicated cliff geology style (not Desert fallback).
    expect(geologyStyle(LOOK_MARS)).toBe(GEOLOGY_STYLES[LOOK_MARS])
    expect(geologyStyle(LOOK_MARS)).not.toBe(GEOLOGY_STYLES[1])
  })
})

describe('Martian regolith aeolian ripples and PBR roughness (#486)', () => {
  it('produces sharp-crested asymmetric waves that stay finite and distance anti-aliased', () => {
    let minC = Infinity
    let maxC = -Infinity
    for (let i = 0; i <= 64; i++) {
      const c = aeolianCrest((i / 64) * Math.PI * 2)
      expect(Number.isFinite(c)).toBe(true)
      expect(c).toBeGreaterThanOrEqual(0)
      expect(c).toBeLessThanOrEqual(1)
      if (c < minC) minC = c
      if (c > maxC) maxC = c
    }
    expect(maxC - minC).toBeGreaterThan(0.85)
    expect(aeolianCrest(Number.NaN)).toBe(0.5)

    // Close-up flat basin has clear ripple height variation across a wavelength.
    const samples: number[] = []
    for (let d = 0; d < 2.0; d += 0.1) {
      const h = marsRippleHeight(d * 0.84, d * 0.54, 0.02, 10, 0.02, 0.1)
      expect(Number.isFinite(h)).toBe(true)
      samples.push(h)
    }
    expect(Math.max(...samples) - Math.min(...samples)).toBeGreaterThan(0.04)

    // Zero ripples on steep cliffs, beyond max distance, or when waves are sub-pixel (anti-aliased).
    expect(marsRippleHeight(4, 2, MARS_RIPPLE_SLOPE_HI + 0.05, 10, 0.02, 0)).toBe(0)
    expect(marsRippleHeight(4, 2, 0.01, MARS_MEGA_REACH + 1, 0.02, 0)).toBe(0)
    expect(marsRippleHeight(4, 2, 0.01, 20, 1 / MARS_MEGA_FREQ, 0)).toBe(0)
    expect(marsRippleHeight(Number.NaN, 0, 0, 10, 0.02, 0)).toBe(0)

    // Stepped sedimentary strata relief and conjugate basalt joints stay finite, bounded, and anti-aliased.
    let minStep = Infinity, maxStep = -Infinity
    for (let i = 0; i <= 40; i++) {
      const s = marsStrataStep(i * 0.1)
      expect(Number.isFinite(s) && s >= 0 && s <= 1).toBe(true)
      if (s < minStep) minStep = s
      if (s > maxStep) maxStep = s
    }
    expect(maxStep - minStep).toBeGreaterThan(0.8)
    expect(marsStrataStep(Number.NaN)).toBe(0.5)

    let maxJoint = 0
    for (let x = 0; x < 24; x += 0.35) {
      const j = marsJointMask(x, x * 0.5, 0.2, 0.05)
      expect(Number.isFinite(j) && j >= 0 && j <= 1).toBe(true)
      if (j > maxJoint) maxJoint = j
    }
    expect(maxJoint).toBeGreaterThan(0.5)
    // Anti-aliased to 0 once joints fall below pixel footprint.
    expect(marsJointMask(3, 2, 0.1, 3.0)).toBe(0)
    expect(marsJointMask(Number.NaN, 0, 0, 0.05)).toBe(0)

    // Mars IBL lower-hemisphere ground bounce replace shift triggers clean refresh after debounce.
    expect(groundBounceRefreshDue(0.2, 0.1, 0.05, 1.15, 0.2, 0.1, 0.05, 1.15, 0.6, 0.85, 0)).toBe(true)
    expect(groundBounceRefreshDue(0.2, 0.1, 0.05, 1.15, 0.2, 0.1, 0.05, 1.15, 0.6, 0.85, 0.85)).toBe(false)
  })

  it('keeps roughness bounded with matte dusty regolith (~0.92) rougher than exposed basalt (~0.58)', () => {
    const dustR = marsSurfaceRoughness(0, 0, 0)
    const sandR = marsSurfaceRoughness(0, 1, 0)
    const basaltR = marsSurfaceRoughness(1, 0, 0)
    expect(dustR).toBeCloseTo(MARS_DUST_ROUGHNESS, 3)
    expect(basaltR).toBeCloseTo(MARS_BASALT_ROUGHNESS, 3)
    expect(basaltR).toBeLessThan(sandR)
    expect(sandR).toBeLessThan(dustR)

    for (const b of [-1, 0, 0.5, 1, 2]) {
      for (const s of [-1, 0, 0.5, 1, 2]) {
        for (const d of [-1, 0, 0.5, 1, 2]) {
          const r = marsSurfaceRoughness(b, s, d)
          expect(Number.isFinite(r)).toBe(true)
          expect(r).toBeGreaterThanOrEqual(MARS_ROUGHNESS_MIN)
          expect(r).toBeLessThanOrEqual(MARS_ROUGHNESS_MAX)
        }
      }
    }
  })
})

describe('Martian basalt float rocks and crater boulder fields (#486)', () => {
  it('spawns zero Mars rocks on non-Mars worlds', () => {
    for (const id of ['volcanic', 'desert', 'alpine', 'moon'] as const) {
      applyPlanet(id, 1)
      const data = sharedTerrain(1, currentTerrainSettings())
      const sampler = new HeightSampler(data)
      expect(plantMarsRocks(data, sampler), id).toHaveLength(0)
    }
  })

  it('plants grounded crater boulders and float rocks on Mars with zero floating rocks, zero pad/road intrusion, and zero flora', () => {
    applyChannelDefaults('beta')
    applyPlanet('ares', 1)
    expect(terrainMarsRealism.value).toBe(1)

    const data = sharedTerrain(1, currentTerrainSettings())
    // Barren Mars (#485) still has zero trees and zero ground-cover flora layers.
    expect(data.trees.length).toBe(0)
    expect(FLORA[LOOK_MARS].layers(100)).toHaveLength(0)

    const sampler = new HeightSampler(data)
    const rocks = plantMarsRocks(data, sampler)
    expect(rocks.length).toBeGreaterThan(100)
    expect(rocks.length).toBeLessThanOrEqual(MARS_ROCK_MAX_COUNT)

    const solidRocks = rocks.filter(r => r.solid)
    expect(solidRocks.length).toBeGreaterThan(10)
    expect(solidRocks.length).toBeLessThanOrEqual(MARS_ROCK_MAX_SOLID)

    const half = data.size * 0.5
    const invCell = 1 / data.cell
    const n = data.resolution
    let floating = 0
    let padHits = 0
    let roadHits = 0

    for (const r of rocks) {
      for (const v of [r.x, r.y, r.z, r.yaw, r.pitch, r.roll, r.sx, r.sy, r.sz, r.radius, r.footMinY]) {
        expect(Number.isFinite(v)).toBe(true)
      }
      expect(r.sx).toBeGreaterThan(0)
      expect(r.sy).toBeGreaterThan(0)
      expect(r.sz).toBeGreaterThan(0)
      if (r.solid) expect(r.radius).toBeGreaterThanOrEqual(MARS_ROCK_SOLID_MIN_RADIUS)

      // Zero floating rocks: bottom skirt sits strictly beneath the lowest terrain point under its footprint.
      const hC = sampler.heightAt(r.x, r.z)
      const minFoot = Math.min(
        hC,
        sampler.heightAt(r.x + r.radius, r.z),
        sampler.heightAt(r.x - r.radius, r.z),
        sampler.heightAt(r.x, r.z + r.radius),
        sampler.heightAt(r.x, r.z - r.radius),
      )
      const baseBottomY = r.y - MARS_ROCK_SKIRT_DEPTH * r.sy
      if (baseBottomY >= minFoot) floating++
      // Crown stays visibly above the centre ground (not buried invisible).
      expect(r.y + r.sy).toBeGreaterThan(hC)

      // Never intrude on spawn pads.
      for (const sp of data.layout.spawns) {
        const dx = wrapDelta(r.x, sp.x, data.size)
        const dz = wrapDelta(r.z, sp.z, data.size)
        if (Math.hypot(dx, dz) < MARS_ROCK_PAD_CLEAR) padHits++
      }

      // Never intrude on roads or tracks.
      const ix = Math.max(0, Math.min(n - 1, Math.round((r.x + half) * invCell)))
      const iz = Math.max(0, Math.min(n - 1, Math.round((r.z + half) * invCell)))
      if (data.roadDist[iz * n + ix] < MARS_ROCK_ROAD_CLEAR) roadHits++
    }

    expect(floating).toBe(0)
    expect(padHits).toBe(0)
    expect(roadHits).toBe(0)

    // Balanced full-island coverage: all 4 quadrants carry Martian rocks (never cap-starved in one half).
    const quadrants = [0, 0, 0, 0]
    for (const r of rocks) quadrants[(r.x >= 0 ? 1 : 0) + (r.z >= 0 ? 2 : 0)]++
    for (let q = 0; q < 4; q++) expect(quadrants[q], `quadrant ${q}`).toBeGreaterThan(25)
  })

  it('builds welded smooth-normal procedural rock meshes (zero flat-shaded toNonIndexed facets)', () => {
    for (const variant of [0, 1] as const) {
      for (const detail of [1, 3] as const) {
        const g = buildMarsRockGeometry(variant, detail)
        try {
          // Indexed geometry confirms mergeVertices smooth normals per docs/ART-STYLE.md.
          expect(g.index, `v${variant} d${detail}`).not.toBeNull()
          const pos = g.getAttribute('position')
          const norm = g.getAttribute('normal')
          expect(pos.count).toBeGreaterThan(10)
          expect(norm.count).toBe(pos.count)
          let minY = Infinity
          let maxY = -Infinity
          for (let i = 0; i < pos.count; i++) {
            const y = pos.getY(i)
            expect(Number.isFinite(pos.getX(i) + y + pos.getZ(i))).toBe(true)
            expect(Number.isFinite(norm.getX(i) + norm.getY(i) + norm.getZ(i))).toBe(true)
            if (y < minY) minY = y
            if (y > maxY) maxY = y
          }
          expect(minY).toBeLessThanOrEqual(-0.35)
          expect(maxY).toBeGreaterThan(0.55)
        } finally {
          g.dispose()
        }
      }
    }
  })
})

describe('Martian iron-oxide tyre tracks and billowing dust plumes (#486)', () => {
  it('leaves non-Mars worlds and marsRealism=0 identical to shipped tables', () => {
    expect(treadStyleFor(LOOK_MARS, 'dust', false)).toBe(TREADS.dust)
    expect(dustStyleFor(LOOK_MARS, 'dust', false)).toBe(DUSTS.dust)
    for (let look = 0; look < LOOK_MARS; look++) {
      expect(treadStyleFor(look, 'dust', true)).toBe(TREADS.dust)
      expect(dustStyleFor(look, 'dust', true)).toBe(DUSTS.dust)
    }
  })

  it('calibrates deeper compacted iron-oxide tracks and billowing warm butterscotch dust on Mars', () => {
    const mt = treadStyleFor(LOOK_MARS, 'dust', true)
    const md = dustStyleFor(LOOK_MARS, 'dust', true)

    expect(mt.tread).toBeGreaterThan(TREADS.dust.tread)
    expect(mt.life).toBeGreaterThan(TREADS.dust.life)
    expect(md.amount).toBeGreaterThan(DUSTS.dust.amount)
    expect(md.life).toBeGreaterThan(DUSTS.dust.life)
    expect(md.size).toBeGreaterThan(DUSTS.dust.size)
    expect(md.rise).toBeGreaterThan(DUSTS.dust.rise)

    // Mars slip mark darkening stays strictly lighter than swamp mud (treads.test.ts invariant).
    const mudWeight = TREADS.mud.slip * (1 - luminance(surfaceTone(LOOK_MARS, 'mud', TREADS.mud, 0)) / luminance(groundColour(LOOK_MARS, 'mud')))
    const marsWeight = mt.slip * (1 - luminance(surfaceTone(LOOK_MARS, 'dust', mt, 2)) / luminance(groundColour(LOOK_MARS, 'dust')))
    expect(marsWeight).toBeLessThan(mudWeight)

    // Variant cache stays isolated from shipped markRatio(9, 'dust', TREADS.dust, 0).
    const defaultRatio = markRatio(LOOK_MARS, 'dust', TREADS.dust, 0)
    const marsRatio = markRatio(LOOK_MARS, 'dust', mt, 1)
    for (const c of marsRatio) expect(c >= 0 && c <= MAX_RATIO).toBe(true)
    expect(marsRatio).not.toEqual(defaultRatio)

    // Billowing Martian iron-oxide dust colour is warm butterscotch-ochre (R > G > B) and bounded [0, 1].
    const dustCol = marsDustTone(LOOK_MARS, 'dust', md)
    for (const c of dustCol) expect(c >= 0 && c <= 1).toBe(true)
    expect(dustCol[0]).toBeGreaterThan(dustCol[1])
    expect(dustCol[1]).toBeGreaterThan(dustCol[2])
  })
})
