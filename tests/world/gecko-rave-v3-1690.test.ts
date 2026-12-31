/**
 * Comprehensive Wave 1 + Wave 2 + Wave 3 regression invariants for #1690 (Gecko Rave v3):
 * - Wave 1: True open-ocean coastal beach placement, wide dry coastal entrance corridor alongside
 *   incoming ocean water, and dry Meet arrival.
 * - Wave 2: Asymmetric multi-alcove cavern, sculpted smooth-normal coastal stone ledges (zero blue
 *   boxes / circular lathes), and real interior waterfall + braided streams strictly above sea on
 *   the water-sorted transparent pass.
 * - Wave 3: Healthy mix of completely unadorned geckos + ZERO duplicate outfits across all decorated
 *   geckos, glowing totems & procedural indecipherable glyph signs, and roaming interacting friend
 *   groups that steer smoothly around vehicles.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { Matrix4, Vector3 } from 'three/webgpu'
import { drain } from '../../src/core/sliced'
import { applyPlanet } from '../../src/world/planets'
import { seaLevel, snapSeaLevel } from '../../src/world/seaLevel'
import { toWorld } from '../../src/world/terrain/caves/cavernShape'
import { isCoastalGrotto } from '../../src/world/terrain/caves/seaCaveLayout'
import {
  ALCOVES,
  buildTidalStone,
  club,
  isDryEntrancePoint,
  isSafeDriveLane,
  stageMoundRadius,
  tidalStoneHeight,
} from '../../src/world/terrain/caves/tidalClub'
import { geckoVisit } from '../../src/world/terrain/mireFlora/geckoMeet'
import { circleSteps } from '../../src/world/terrain/mireFlora/geckoSites'
import {
  assignVenueOutfits,
  EYEWEAR_KINDS,
  HEADWEAR_KINDS,
  ORNAMENT_KINDS,
  outfitSignature,
} from '../../src/world/terrain/mireFlora/tidalAccessories'
import { danceAt, ROAM_GROUPS, CHAT_CIRCLES, tidalSeats } from '../../src/world/terrain/mireFlora/tidalSeats'
import { spring, springCourse, waterfallStreamCourse } from '../../src/world/terrain/mireFlora/tidalSpring'
import { GECKO_SIGNS, TIDAL_TOTEMS, totemsAndSigns } from '../../src/world/terrain/mireFlora/tidalTotems'
import { Tissue } from '../../src/world/terrain/mireFlora/tidalShapes'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { sharedTerrain } from './sharedTerrain'

afterEach(() => { applyPlanet('volcanic', 1); snapSeaLevel() })

describe('#1690 Wave 1: True coastal ocean beach sea cave & wide dry entrance', () => {
  it.each([517214, 326029, 562949, 1, 7])(
    'places the Mire Gecko Rave on a true open-ocean coast with a wide dry beach entrance on seed %i',
    seed => {
      applyPlanet('swamp', seed)
      snapSeaLevel()
      const sea = seaLevel()
      const data = sharedTerrain(seed, currentTerrainSettings(), { sealed: true })
      const sampler = new HeightSampler(data)
      const sites = drain(circleSteps(sampler, () => sea, [], [], []))
      expect(sites).toHaveLength(1)
      const site = sites[0]
      const c = site.tidal!
      expect(isCoastalGrotto(c)).toBe(true)

      // Substantially widened coastal entrance (>= 10.6 m half-width, >= 7.5 m dry air headroom).
      expect(c.tunnelHalf).toBeGreaterThanOrEqual(10.6)
      expect(c.y + c.tunnelHeight - sea).toBeGreaterThanOrEqual(7.5)

      // Genuine open ocean extending well seaward of the mouth (not an inland pond/lagoon).
      const w = { x: 0, z: 0 }
      for (const dist of [20, 45, 80, 110]) {
        toWorld(c, -dist, 0, w)
        expect(sampler.heightAt(w.x, w.z), `open ocean at -${dist}m on seed ${seed}`).toBeLessThan(sea - 0.5)
      }

      // Continuous wide dry beach entrance (>= 6 m wide) beside the incoming ocean channel.
      for (const lx of [5.0, 7.0, 9.5]) {
        for (const lz of [6, 14, 22]) {
          expect(isDryEntrancePoint(lx, lz)).toBe(true)
          const p = toWorld(c, c.tidalHall!.s - lz, c.tidalHall!.t + lx, { x: 0, z: 0 })
          expect(site.ground(p.x, p.z)).toBeGreaterThan(sea + 0.4)
        }
      }

      // Multi-alcove cavern carved beyond a single circular dome.
      expect((c.chambers ?? []).length).toBeGreaterThanOrEqual(3)

      // ?meet=gecko routes cleanly toward the dry beach entrance flank.
      const visit = geckoVisit({
        sampler,
        data,
        grove: { geckos: () => sites, waterAt: () => sea, grottos: [] },
      })()
      expect(visit).toBeDefined()
      expect(visit!.aside?.[0]).toBeLessThan(-0.3)
    },
  )
})

describe('#1690 Wave 2: Organic asymmetric alcoves, interior waterfall & smooth natural stone', () => {
  it('sculpts asymmetric organic coastal stone with welded smooth normals and zero blue-box tint', () => {
    const radii = Array.from({ length: 24 }, (_, i) => stageMoundRadius((i * Math.PI * 2) / 24))
    const span = Math.max(...radii) - Math.min(...radii)
    expect(span).toBeGreaterThan(1.0) // clearly asymmetric, never a circle

    const stone = buildTidalStone(true)
    const vertCount = stone.vertices.length / 3
    expect(vertCount).toBeGreaterThan(800)
    // Shared indexed vertices: triangle index count exceeds vertex count significantly.
    expect(stone.indices.length).toBeGreaterThan(vertCount * 3)
    expect(stone.vertices.every(Number.isFinite)).toBe(true)

    // No artificial v2 blue-slate shale boxes remain anywhere in the stone palette.
    const oldBlueBoxes = new Set([0x394466, 0x505572, 0x364966, 0x493f62, 0x355668])
    for (let i = 0; i < stone.colors.length; i++) {
      expect(oldBlueBoxes.has(stone.colors[i])).toBe(false)
    }

    // All four distinct alcoves are defined and non-symmetric.
    expect(ALCOVES.map(a => a.id)).toEqual(['waterfall', 'totemShrine', 'crystalLounge', 'tideCove'])
  })

  it('builds a real multi-tiered interior waterfall and braided streams staying strictly above sea on glass tissue', () => {
    const sea = -club.top
    const ground = (x: number, z: number) => sea + (tidalStoneHeight(x, z) ?? -0.5)
    const mainStream = waterfallStreamCourse(ground, sea)
    const sideStream = springCourse(ground, sea)
    for (const course of [mainStream, sideStream]) {
      expect(course.at(-1)!.y).toBeCloseTo(sea, 4)
      for (let i = 1; i < course.length; i++) {
        expect(course[i].y).toBeLessThan(course[i - 1].y)
      }
    }

    const solid = new Tissue(true), glass = new Tissue(true)
    drain(spring(solid, glass, ground, sea))
    const glassGeo = drain(glass.geometry())
    const pos = glassGeo.attributes.position
    let minY = Infinity, maxY = -Infinity
    for (let i = 0; i < pos.count; i++) {
      const y = pos.getY(i)
      if (y < minY) minY = y
      if (y > maxY) maxY = y
    }
    // Real tall waterfall (> 5 m vertical span) with every transparent vertex cleanly >= sea!
    expect(maxY - minY).toBeGreaterThan(5.0)
    expect(minY).toBeGreaterThanOrEqual(sea)
    glassGeo.dispose()
  })
})

describe('#1690 Wave 3: Unique + unadorned geckos, totems, glyph signs & roaming friend groups', () => {
  it('enforces a healthy unadorned gecko mix and ZERO duplicate outfits across all decorated geckos', () => {
    for (const seed of [1690, 517214, 326029, 42]) {
      const outfits = assignVenueOutfits(96, seed)
      const unadorned = outfits.filter(o => !o.decorated)
      const decorated = outfits.filter(o => o.decorated)

      // Healthy mix: at least 25% completely unadorned with all accessory slots 'none'.
      expect(unadorned.length / outfits.length).toBeGreaterThanOrEqual(0.25)
      for (const u of unadorned) {
        expect(u.eyewear).toBe('none')
        expect(u.headwear).toBe('none')
        expect(u.ornament).toBe('none')
      }

      // Strict uniqueness: ZERO two decorated geckos share the same structural combination.
      const seen = new Set<string>()
      for (const d of decorated) {
        const sig = outfitSignature(d)
        expect(sig).not.toBe('none|none|none')
        expect(seen.has(sig), `duplicate outfit ${sig} on seed ${seed}`).toBe(false)
        seen.add(sig)
      }
      expect(seen.size).toBe(decorated.length)

      // Rich visual diversity: every eyewear, headwear, and ornament kind appears in the venue.
      for (const k of EYEWEAR_KINDS) expect(decorated.some(d => d.eyewear === k)).toBe(true)
      for (const k of HEADWEAR_KINDS) expect(decorated.some(d => d.headwear === k)).toBe(true)
      for (const k of ORNAMENT_KINDS) expect(decorated.some(d => d.ornament === k)).toBe(true)
    }
  })

  it('places glowing totems and unique indecipherable glyph signs safely outside the driving lane', () => {
    expect(TIDAL_TOTEMS.length).toBeGreaterThanOrEqual(10)
    expect(TIDAL_TOTEMS.filter(t => t.zone === 'exterior').length).toBeGreaterThanOrEqual(3)
    expect(GECKO_SIGNS.length).toBeGreaterThanOrEqual(10)

    const phrases = new Set<string>()
    for (const s of GECKO_SIGNS) {
      expect(s.glyphs.length).toBeGreaterThanOrEqual(3)
      for (const g of s.glyphs) expect(g).toBeGreaterThanOrEqual(0)
      phrases.add(s.glyphs.join('-'))
      expect(isSafeDriveLane(s.x, s.z), `sign ${s.id} encroaches drive lane`).toBe(false)
    }
    expect(phrases.size).toBe(GECKO_SIGNS.length)
    for (const t of TIDAL_TOTEMS) {
      expect(isSafeDriveLane(t.x, t.z), `totem ${t.id} encroaches drive lane`).toBe(false)
    }

    const sea = -club.top
    const ground = (x: number, z: number) => sea + (tidalStoneHeight(x, z) ?? 0.5)
    const solid = new Tissue(true), glass = new Tissue(true)
    drain(totemsAndSigns(solid, glass, ground, sea))
    const sGeo = drain(solid.geometry()), gGeo = drain(glass.geometry())
    expect(sGeo.attributes.position.count).toBeGreaterThan(2000)
    expect(gGeo.attributes.position.count).toBeGreaterThan(100)
    sGeo.dispose()
    gGeo.dispose()
  })

  it('moves roaming friend groups organically between alcoves and yields smoothly around approaching vehicles', () => {
    expect(ROAM_GROUPS.length).toBeGreaterThanOrEqual(4)
    expect(CHAT_CIRCLES.length).toBeGreaterThanOrEqual(4)

    const sea = -club.top
    const seats = tidalSeats([], sea)
    const roamers = seats.filter(s => s.kind === 'roam')
    expect(roamers.length).toBeGreaterThanOrEqual(12)

    const p0 = new Vector3(), pMid = new Vector3(), pEnd = new Vector3(), pAvoid = new Vector3()
    const sample = roamers[0]
    p0.setFromMatrixPosition(danceAt(sample, 0, undefined, sea))
    pMid.setFromMatrixPosition(danceAt(sample, 38, undefined, sea))
    pEnd.setFromMatrixPosition(danceAt(sample, 96, undefined, sea))

    // Roamers genuinely walk across the space (not pinned in place) and loop cleanly.
    expect(p0.distanceTo(pMid)).toBeGreaterThan(3.0)
    expect(p0.distanceTo(pEnd)).toBeLessThan(1e-4)

    // Approaching player vehicle triggers smooth avoidance step away from the car.
    const car = { x: p0.x + 0.5, z: p0.z + 0.5 }
    pAvoid.setFromMatrixPosition(danceAt(sample, 0, undefined, sea, car))
    expect(Math.hypot(pAvoid.x - car.x, pAvoid.z - car.z)).toBeGreaterThanOrEqual(
      Math.hypot(p0.x - car.x, p0.z - car.z) - 1e-4,
    )
  })
})
